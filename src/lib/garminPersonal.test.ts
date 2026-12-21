import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import express from 'express';
import {
  clearBearerTokenCache,
  derivePrsFromRawActivities,
  exchangePersonalApiKey,
  extractPersonalVo2MaxHistory,
  parseJwtExpiryMs,
  splitDateRange,
  syncGarminPersonalData,
} from './garminPersonalClient';
import { extractFitFromArchive } from './garminPersonalFit';
import { createGarminPersonalRouter } from './garminPersonalRouter';

function makeFakeJwt(expSec: number): string {
  const hdr = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const pay = Buffer.from(JSON.stringify({ sub: 'user-1', exp: expSec })).toString('base64url');
  return `${hdr}.${pay}.sig`;
}

function makeSimpleZip(fileName: string, content: Uint8Array, deflate = true): Uint8Array {
  const nameBuf = Buffer.from(fileName, 'utf8');
  const comp = deflate ? zlib.deflateRawSync(content) : Buffer.from(content);
  const method = deflate ? 8 : 0;

  const lfh = Buffer.alloc(30 + nameBuf.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt16LE(method, 8);
  lfh.writeUInt32LE(comp.length, 18);
  lfh.writeUInt32LE(content.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26);
  nameBuf.copy(lfh, 30);

  const cdh = Buffer.alloc(46 + nameBuf.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(method, 10);
  cdh.writeUInt32LE(comp.length, 20);
  cdh.writeUInt32LE(content.length, 24);
  cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt32LE(0, 42);
  nameBuf.copy(cdh, 46);

  const cdOffset = lfh.length + comp.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return new Uint8Array(Buffer.concat([lfh, comp, cdh, eocd]));
}

test('splitDateRange chunks 365 days into <=28-day newest-first windows without gaps', () => {
  const wins = splitDateRange('2025-12-21', '2026-12-20', 28);
  assert.equal(wins[0].end, '2026-12-20');
  assert.equal(wins[wins.length - 1].start, '2025-12-21');
  assert.ok(wins.length >= 13 && wins.length <= 14);
});

test('extractFitFromArchive extracts .FIT from deflated ZIP, stored ZIP, and raw bytes', () => {
  const fakeFit = new Uint8Array([0x0e, 0x10, 0xd9, 0x07, 0, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54, 0x91, 0x33, 0, 0]);
  assert.deepEqual(extractFitFromArchive(fakeFit), fakeFit);
  assert.deepEqual(extractFitFromArchive(makeSimpleZip('12345_ACTIVITY.fit', fakeFit, true)), fakeFit);
  assert.deepEqual(extractFitFromArchive(makeSimpleZip('12345_ACTIVITY.fit', fakeFit, false)), fakeFit);
});

test('exchangePersonalApiKey parses plain-text JWT, caches 24h, and derives running PRs + VO2max', async () => {
  clearBearerTokenCache();
  const futureExp = Math.floor(Date.now() / 1000) + 86400;
  const jwt = makeFakeJwt(futureExp);
  assert.equal(parseJwtExpiryMs(jwt), futureExp * 1000);

  let tokenHits = 0;
  const mockFetch = (async (input: string | URL | Request) => {
    const u = typeof input === 'string' ? input : input.toString();
    if (u.endsWith('/token')) {
      tokenHits += 1;
      return new Response(jwt, { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    if (u.includes('/activitylist-service/activities/search/activities')) {
      const start = Number(new URL(u).searchParams.get('start') ?? 0);
      if (start > 0) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(
        JSON.stringify([
          {
            activityId: 9001,
            activityName: 'Smyrna 5K Race',
            activityType: { typeKey: 'running' },
            startTimeLocal: '2026-12-19 10:00:00',
            distance: 5000,
            duration: 1144.75,
            averageHR: 190,
            maxHR: 201,
            activityTrainingLoad: 185,
            fastestSplit_1000: 197.7,
            fastestSplit_1609: 318.9,
            fastestSplit_5000: 1144.75,
          },
        ]),
        { status: 200 }
      );
    }
    if (u.includes('/metrics-service/metrics/maxmet/daily/')) {
      return new Response(
        JSON.stringify([
          { calendarDate: '2026-12-19', generic: { sport: 'RUNNING', vo2MaxValue: 55, vo2MaxPreciseValue: 54.6 }, cycling: { vo2MaxPreciseValue: 62.0 } },
        ]),
        { status: 200 }
      );
    }
    if (u.includes('/hrv-service/hrv/daily/')) {
      return new Response(
        JSON.stringify({ hrvSummaries: [{ calendarDate: '2026-12-20', lastNightAvg: 64, weeklyAvg: 61, status: 'BALANCED', baseline: { balancedLow: 48, balancedUpper: 74 } }] }),
        { status: 200 }
      );
    }
    if (u.includes('/sleep-service/sleep/dailySleepSummariesByDate')) {
      return new Response(
        JSON.stringify([{ calendarDate: '2026-12-20', sleepTimeSeconds: 28800, deepSleepSeconds: 5400, lightSleepSeconds: 16200, remSleepSeconds: 7200, sleepScores: { overall: { value: 84 } } }]),
        { status: 200 }
      );
    }
    if (u.includes('/biometric-service/heartRateZones/v2')) {
      return new Response(
        JSON.stringify([{ sport: 'RUNNING', zone1Floor: 104, zone2Floor: 125, zone3Floor: 146, zone4Floor: 166, zone5Floor: 187, maxHeartRateUsed: 208 }]),
        { status: 200 }
      );
    }
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;

  const t1 = await exchangePersonalApiKey('GCDC_test_key_123456', { tokenUrl: 'https://mock.garmin/token', fetchImpl: mockFetch });
  const t2 = await exchangePersonalApiKey('GCDC_test_key_123456', { tokenUrl: 'https://mock.garmin/token', fetchImpl: mockFetch });
  assert.equal(t1.accessToken, jwt);
  assert.equal(t2.accessToken, jwt);
  assert.equal(tokenHits, 1);

  const synced = await syncGarminPersonalData('GCDC_test_key_123456', {
    baseUrl: 'https://mock.garmin',
    tokenUrl: 'https://mock.garmin/token',
    fetchImpl: mockFetch,
    todayStr: '2026-12-20',
    daysBack: 28,
    fetchStrengthFits: false,
  });

  assert.equal(synced.activities.length, 1);
  assert.equal(synced.activities[0].source, 'garmin_direct');
  assert.equal(synced.health?.vo2max, 54.6); // Running only, never cycling 62.0
  assert.equal(synced.health?.hrv_last_night, 64);
  assert.equal(synced.health?.sleep_score, 84);
  assert.equal(synced.prs.length, 3); // 1K, 1 Mile, 5K derived automatically
  assert.equal(synced.health?.hr_zones?.length, 5);

  const vo2Hist = extractPersonalVo2MaxHistory([{ calendarDate: '2026-12-19', generic: { sport: 'RUNNING', vo2MaxPreciseValue: 54.6 } }]);
  assert.equal(vo2Hist[0].precise, 54.6);
  const prs = derivePrsFromRawActivities([{ activityType: { typeKey: 'running' }, startTimeLocal: '2026-12-19', distance: 5000, duration: 1140 }]);
  assert.equal(prs[0].label, '5K');
});

test('garminPersonalRouter: sealed HttpOnly cookie persists key across simulated server restart', async () => {
  clearBearerTokenCache();
  const jwt = makeFakeJwt(Math.floor(Date.now() / 1000) + 86400);
  const mockFetch = (async (input: string | URL | Request) => {
    const u = typeof input === 'string' ? input : input.toString();
    if (u.endsWith('/token')) return new Response(jwt, { status: 200 });
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;

  const boot = async () => {
    const app = express();
    app.use(express.json());
    const { router } = createGarminPersonalRouter({
      baseUrl: 'https://mock.garmin',
      tokenUrl: 'https://mock.garmin/token',
      encryptionSecret: 'shared-test-secret',
      originOptions: { allowedOrigins: [], allowLocalhost: true },
      fetchImpl: mockFetch,
      logger: { log: () => {}, warn: () => {} },
    });
    app.use(router);
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    return { server, origin };
  };

  const s1 = await boot();
  let cookiePair = '';
  try {
    const cRes = await fetch(`${s1.origin}/api/garmin/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: s1.origin },
      body: JSON.stringify({ api_key: 'GCDC_restart_persistence_key' }),
    });
    assert.equal(cRes.status, 200);
    cookiePair = (cRes.headers.get('set-cookie') ?? '').split(';')[0];
    assert.match(cookiePair, /^racekit_garmin_key_sealed=/);
  } finally {
    await new Promise<void>((r) => s1.server.close(() => r()));
  }

  // Fresh router #2 (simulated Render restart) recognizes the sealed cookie immediately
  const s2 = await boot();
  try {
    const st = (await fetch(`${s2.origin}/api/garmin/status`, {
      headers: { Cookie: cookiePair },
    }).then((r) => r.json())) as { connected: boolean; source: string };
    assert.equal(st.connected, true);
    assert.equal(st.source, 'garmin_direct');
  } finally {
    await new Promise<void>((r) => s2.server.close(() => r()));
  }
});
