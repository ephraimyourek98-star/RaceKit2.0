import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import express from 'express';
import {
  clearBearerTokenCache,
  derivePrsFromRawActivities,
  exchangePersonalApiKey,
  fetchGarminPersonalActivityDetail,
  extractBodyBatteryByDay,
  extractPersonalVo2MaxHistory,
  parseJwtExpiryMs,
  splitDateRange,
  syncGarminPersonalData,
} from './garminPersonalClient';
import { extractFitFromArchive } from './garminPersonalFit';
import { createGarminPersonalRouter, mergeHybridSupplement } from './garminPersonalRouter';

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

test('exchangePersonalApiKey parses plain-text JWT, caches 24h, derives predictor-compatible PRs/VO2max/intensity/BB, and ignores 403 on optional endpoints', async () => {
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
            aerobicTrainingEffect: 4.3,
            anaerobicTrainingEffect: 2.6,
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
        JSON.stringify([{ calendarDate: '2026-12-20', sleepTimeSeconds: 28800, deepSleepSeconds: 5400, lightSleepSeconds: 16200, remSleepSeconds: 7200, averageRespirationValue: 13.5, sleepScores: { overall: { value: 84 } } }]),
        { status: 200 }
      );
    }
    if (u.includes('/usersummary-service/v2/dailysummaries')) {
      return new Response(
        JSON.stringify([
          { calendarDate: '2026-12-20', totalSteps: 9120, dailyStepGoal: 8000, moderateIntensityMinutes: 30, vigorousIntensityMinutes: 45, intensityMinutesGoal: 150 },
        ]),
        { status: 200 }
      );
    }
    if (u.includes('/wellness-service/wellness/bodyBattery/reports/daily')) {
      return new Response(
        JSON.stringify([
          { date: '2026-12-20', charged: 42, drained: 28, bodyBatteryValuesArray: [[1000, 40], [2000, 88], [3000, 74]] },
        ]),
        { status: 200 }
      );
    }
    if (u.includes('/biometric-service/heartRateZones/v2')) {
      return new Response(
        JSON.stringify([{ sport: 'RUNNING', zone1Floor: 104, zone2Floor: 125, zone3Floor: 146, zone4Floor: 166, zone5Floor: 187, maxHeartRateUsed: 208 }]),
        { status: 200 }
      );
    }
    // Simulate Garmin Personal API returning 403 on optional endpoints outside key scope
    if (u.includes('trainingreadiness') || u.includes('gear-service') || u.includes('racepredictions')) {
      return new Response('Forbidden', { status: 403 });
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
  assert.equal(synced.activities[0].aerobic_te, 4.3);
  assert.equal(synced.activities[0].anaerobic_te, 2.6);
  assert.equal(synced.health?.vo2max, 54.6); // Running only, never cycling 62.0
  assert.equal((synced.health as unknown as { vo2max_display?: number }).vo2max_display, 55);
  assert.equal((synced.health as unknown as { vo2max_precise?: number }).vo2max_precise, 54.6);
  assert.equal(synced.health?.hrv_last_night, 64);
  assert.equal(synced.health?.sleep_score, 84);
  assert.equal(synced.health?.body_battery, 74); // From bodyBatteryValuesArray latest reading
  assert.equal(synced.health?.bb_highest, 88);
  assert.equal(synced.health?.intensity_weekly_total, 120); // 30 mod + 2*45 vig
  assert.equal(synced.health?.intensity_week_goal, 150);
  assert.equal(synced.health?.respiration_avg_sleep, 13.5);
  assert.equal(synced.prs.length, 3);
  assert.equal(synced.prs[0].source, 'garmlink_pr'); // Must match PredictionEngine + App PR filter
  assert.equal(synced.health?.hr_zones?.length, 5);
  assert.equal(synced.warnings.length, 0); // Optional 403s must never add noisy warnings

  const bbMap = extractBodyBatteryByDay([{ date: '2026-12-20', bodyBatteryValuesArray: [[1, 35], [2, 92], [3, 61]] }]);
  assert.equal(bbMap.get('2026-12-20')?.bb_highest, 92);
  assert.equal(bbMap.get('2026-12-20')?.body_battery, 61);

  const vo2Hist = extractPersonalVo2MaxHistory([{ calendarDate: '2026-12-19', generic: { sport: 'RUNNING', vo2MaxPreciseValue: 54.6 } }]);
  assert.equal(vo2Hist[0].precise, 54.6);
  const prs = derivePrsFromRawActivities(
    [
      { activityType: { typeKey: 'running' }, startTimeLocal: '2026-01-01', distance: 5000, duration: 1000 }, // >180d old ignored
      { activityType: { typeKey: 'running' }, startTimeLocal: '2026-12-19', distance: 5000, duration: 1140 },
    ],
    '2026-12-20'
  );
  assert.equal(prs.length, 1);
  assert.equal(prs[0].label, '5K');
  assert.equal(prs[0].time_s, 1140);
  assert.equal(prs[0].source, 'garmlink_pr');
});

test('mergeHybridSupplement enriches missing Garmin Direct metrics, prioritizes accepted Garmlink PRs, and merges VO2max history', () => {
  const direct = {
    activities: [],
    prs: [
      { id: 'gm-pr-5k', distance_m: 5000, time_s: 1110, label: '5K', date: '2026-11-21', source: 'garmlink_pr' as const },
    ],
    gear: [],
    health: {
      date: '2026-12-20',
      vo2max: 54.6,
      hrv_last_night: 64,
      hrv_weekly_avg: 61,
      hrv_status: 'BALANCED' as const,
      hrv_baseline_low: 48,
      hrv_baseline_high: 74,
      sleep_score: 84,
      sleep_hours: 8.0,
      body_battery: 74,
      resting_hr: 55,
      stress_avg: 24,
      load_anaerobic: null,
      load_aerobic_low: null,
      load_aerobic_high: null,
      consecutive_run_days: 3,
      source: 'garmin_direct' as const,
      synced_at: '2026-12-20T12:00:00Z',
    },
    health_history: [],
    strength_activities: [],
    strength_history: [],
    vo2max_history: [{ value: 55, precise: 54.6, date: '2026-12-19', source: 'max_metrics' as const }],
    hr_zone_floors: null,
    days_synced: 365,
    endpoints_called: ['/activitylist-service/activities/search/activities'],
    warnings: [],
    synced_at: '2026-12-20T12:00:00Z',
  };

  const merged = mergeHybridSupplement(direct, {
    health_patch: {
      lthr_bpm: 185,
      running_ftp_w: 256,
      training_status_phrase: 'PRODUCTIVE_3',
      load_aerobic_low: 357,
      load_aerobic_low_min: 681,
      readiness: {
        date: '2026-12-20',
        score: 72,
        level: 'MODERATE',
        feedback: 'GOOD',
        recovery_hours: 14,
        factors: {
          sleep_score_pct: 84,
          recovery_pct: 70,
          hrv_pct: 90,
          sleep_history_pct: 75,
          stress_history_pct: 80,
          acwr_pct: 85,
        },
      },
      garmin_race_predictions: { time_5k_s: 1113, time_10k_s: 2410, time_half_s: 5480, time_marathon_s: 12000 },
    },
    vo2max_history: [{ value: 52, precise: 51.7, date: '2026-11-22', source: 'max_metrics' as const }],
    gear: [
      {
        gear_id: 'shoe-1',
        name: 'Trainers',
        brand: 'Nike',
        model: 'Pegasus',
        type: 'Shoes',
        category: 'Running Shoes',
        distance_m: 414700,
        distance_miles: 257.7,
        max_distance_miles: 400,
        percent_worn: 64,
        status: 'Active',
        date_added: '2026-09-07',
      },
    ],
    prs: [
      { id: 'gm-pr-1-mile', distance_m: 1609.344, time_s: 318.88, label: '1 Mile', date: '2026-11-19', source: 'garmlink_pr' },
      { id: 'gm-pr-5k', distance_m: 5000, time_s: 1144.75, label: '5K', date: '2026-11-21', source: 'garmlink_pr' },
    ],
    tools_called: ['garmlink_readiness_get', 'garmlink_gear_list', 'garmlink_personal_records_get'],
  });

  assert.equal(merged.health?.hrv_last_night, 64); // Direct value preserved
  assert.equal(merged.health?.lthr_bpm, 185);
  assert.equal(merged.health?.readiness?.score, 72);
  assert.equal(merged.health?.training_status_phrase, 'PRODUCTIVE_3');
  assert.equal(merged.health?.load_aerobic_low, 357);
  assert.equal(merged.health?.garmin_race_predictions?.time_5k_s, 1113);
  assert.equal(merged.gear.length, 1);
  assert.equal(merged.prs.length, 2);
  // Official accepted Garmlink 5K PR (1144.75s) takes priority over noisy derived split (1110s)
  assert.equal(merged.prs.find((p) => p.label === '5K')?.time_s, 1144.75);
  assert.equal(merged.vo2max_history.length, 2);
});

test('garminPersonalRouter: sealed cookie persists across restart, secret rotation, and endpoint-level 403s; envApiKey works without passcode', async () => {
  clearBearerTokenCache();
  const jwt = makeFakeJwt(Math.floor(Date.now() / 1000) + 86400);
  const mockFetch = (async (input: string | URL | Request) => {
    const u = typeof input === 'string' ? input : input.toString();
    if (u.endsWith('/token')) return new Response(jwt, { status: 200 });
    // Simulate a non-optional data endpoint returning 403 — must NOT wipe the saved API key cookie!
    if (u.includes('/fitnessage-service/')) return new Response('Forbidden', { status: 403 });
    return new Response(JSON.stringify([]), { status: 200 });
  }) as typeof fetch;

  const boot = async (opts: { secret?: string; fallbacks?: string[]; envApiKey?: string; isOwner?: () => boolean }) => {
    const app = express();
    app.use(express.json());
    const { router } = createGarminPersonalRouter({
      baseUrl: 'https://mock.garmin',
      tokenUrl: 'https://mock.garmin/token',
      encryptionSecret: opts.secret,
      fallbackSecrets: opts.fallbacks,
      envApiKey: opts.envApiKey,
      isOwner: opts.isOwner,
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

  // 1. Connect on server #1 with old secret
  const s1 = await boot({ secret: 'old-deploy-secret' });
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

  // 2. Fresh server #2 with a NEW primary secret + old secret in key ring (simulated deploy + env change)
  const s2 = await boot({ secret: 'new-deploy-secret', fallbacks: ['old-deploy-secret'] });
  try {
    const stRes = await fetch(`${s2.origin}/api/garmin/status`, {
      headers: { Cookie: cookiePair },
    });
    const st = (await stRes.json()) as { connected: boolean; source: string; key_source: string };
    assert.equal(st.connected, true);
    assert.equal(st.source, 'garmin_direct');
    assert.equal(st.key_source, 'cookie');
    // Verify cookie was re-sealed with the new primary secret
    const resealed = stRes.headers.get('set-cookie') ?? '';
    assert.match(resealed, /racekit_garmin_key_sealed=/);

    // Sync hits a 403 on fitnessage-service — sync MUST still succeed (HTTP 200) and NOT clear cookie!
    const syncRes = await fetch(`${s2.origin}/api/garmin/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair, Origin: s2.origin },
      body: JSON.stringify({}),
    });
    assert.equal(syncRes.status, 200);
    const setCookieHeader = syncRes.headers.get('set-cookie') ?? '';
    assert.ok(!setCookieHeader.includes('Max-Age=0'), 'Endpoint-level 403 must never wipe saved API key cookie');
  } finally {
    await new Promise<void>((r) => s2.server.close(() => r()));
  }

  // 3. Server #3 with GARMIN_PERSONAL_API_KEY env var works even with NO cookie and isOwner() === false
  const s3 = await boot({
    secret: 'env-secret',
    envApiKey: 'GCDC_render_env_permanent_key',
    isOwner: () => false,
  });
  try {
    const st = (await fetch(`${s3.origin}/api/garmin/status`).then((r) => r.json())) as {
      connected: boolean;
      key_source: string;
      env_configured: boolean;
    };
    assert.equal(st.connected, true);
    assert.equal(st.key_source, 'env');
    assert.equal(st.env_configured, true);
  } finally {
    await new Promise<void>((r) => s3.server.close(() => r()));
  }
});

test('fetchGarminPersonalActivityDetail falls back to Garmin JSON splits/typedsplits/details/hrTimeInZones when FIT is unavailable', async () => {
  clearBearerTokenCache();
  const jwt = makeFakeJwt(Math.floor(Date.now() / 1000) + 86400);

  const mockFetch = (async (input: string | URL | Request) => {
    const u = typeof input === 'string' ? input : input.toString();
    if (u.endsWith('/token')) {
      return new Response(jwt, { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    if (u.includes('/download-service/files/activity/')) {
      return new Response('Forbidden', { status: 403 });
    }
    if (u.endsWith('/activity-service/activity/77777')) {
      return new Response(
        JSON.stringify({ activityId: 77777, activityName: 'Smyrna Track Intervals', summaryDTO: { distance: 2000, duration: 480 } }),
        { status: 200 }
      );
    }
    if (u.endsWith('/activity-service/activity/77777/splits')) {
      return new Response(
        JSON.stringify({
          lapDTOs: [
            { lapIndex: 1, distance: 400, duration: 75, averageSpeed: 5.33, averageHR: 175, maxHR: 185, intensityType: 'ACTIVE' },
            { lapIndex: 2, distance: 100, duration: 60, averageSpeed: 1.66, averageHR: 140, maxHR: 160, intensityType: 'REST' },
            { lapIndex: 3, distance: 400, duration: 74, averageSpeed: 5.4, averageHR: 180, maxHR: 190, intensityType: 'ACTIVE' },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.endsWith('/activity-service/activity/77777/typedsplits')) {
      return new Response(
        JSON.stringify({
          splits: [
            { type: 'INTERVAL_ACTIVE', distance: 400, duration: 75 },
            { type: 'INTERVAL_REST', distance: 100, duration: 60 },
            { type: 'INTERVAL_ACTIVE', distance: 400, duration: 74 },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes('/activity-service/activity/77777/details')) {
      return new Response(
        JSON.stringify({
          geoPolylineDTO: {
            polyline: [
              { lat: 39.2991, lon: -75.6041 },
              { lat: 39.2998, lon: -75.6035 },
              { lat: 39.3005, lon: -75.6041 },
            ],
          },
          metricDescriptors: [
            { metricsIndex: 0, key: 'directHeartRate' },
            { metricsIndex: 1, key: 'directSpeed' },
            { metricsIndex: 2, key: 'directElevation' },
          ],
          activityDetailMetrics: [
            { metrics: [165, 5.2, 12] },
            { metrics: [182, 5.4, 13] },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.endsWith('/activity-service/activity/77777/hrTimeInZones')) {
      return new Response(
        JSON.stringify([
          { zoneNumber: 4, zoneLowBoundary: 173, secsInZone: 140 },
          { zoneNumber: 5, zoneLowBoundary: 186, secsInZone: 60 },
        ]),
        { status: 200 }
      );
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;

  const detail = await fetchGarminPersonalActivityDetail('test-key', 'garmin-77777', null, {
    fetchImpl: mockFetch,
  });

  assert.equal(detail.splits.length, 3);
  assert.equal(detail.routeTrack?.length, 3);
  assert.equal(detail.timeseries.length, 2);
  assert.equal(detail.hr_zones.length, 2);
  assert.ok(detail.intervals, 'expected work interval summary from typedsplits');
  assert.equal(detail.intervals.work_count, 2);
});
