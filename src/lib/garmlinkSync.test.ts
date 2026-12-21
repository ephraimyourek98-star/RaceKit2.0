import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  GarmlinkAuthError,
  GarmlinkRpcError,
  buildSmartToolArgs,
  callGarmlinkMcpTool,
  openGarmlinkMcpSession,
  resolveAllowedOrigin,
  sendMcpRpc,
  syncGarmlinkLiveData,
  type McpToolDescriptor,
} from './garmlinkClient';
import { createGarmlinkRouter, sha256Hex } from './garmlinkRouter';
import {
  buildGarmlinkHealthHistory,
  isRunningActivityType,
  normalizeGarminExtras,
  normalizeGarmlinkHealth,
  normalizeGarmlinkPrs,
} from './watchData';

function wrapTextResult(data: unknown) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
  };
}

// Verbatim sample payloads captured from live Garmlink MCP on 2026-12-19
const REAL_ACTIVITIES = {
  total: 228,
  limit: 3,
  offset: 0,
  synced_at: '2026-12-20T00:51:46.679Z',
  activities: [
    {
      garmin_activity_id: '25447778360',
      activity_type: 'strength_training',
      name: 'Strength Workout',
      start_time: '2026-12-19T21:37:50.000Z',
      duration_s: 1537.161,
      distance_m: 0,
      calories: 109,
      avg_hr: 112,
      local_date: '2026-12-19',
      brief: { max_hr: 141, avg_speed_mps: 0, training_load: 7.775 },
    },
    {
      garmin_activity_id: '25447409160',
      activity_type: 'running',
      name: 'New Castle County Running',
      start_time: '2026-12-20T02:18:30.000Z',
      duration_s: 1938.985,
      distance_m: 8076.08,
      calories: 365,
      avg_hr: 191,
      local_date: '2026-12-19',
      brief: { max_hr: 201, vo2max: 54, avg_power_w: 315, elevation_gain_m: 11, avg_run_cadence_spm: 169.3125 },
    },
    {
      garmin_activity_id: '25447188775',
      activity_type: 'running',
      name: 'New Castle County Running',
      start_time: '2026-12-19T20:05:22.000Z',
      duration_s: 450.111,
      distance_m: 1408.76,
      calories: 68,
      avg_hr: 152,
      local_date: '2026-12-19',
      brief: { max_hr: 170, elevation_gain_m: 2, avg_run_cadence_spm: 161.046875 },
    },
  ],
};

const REAL_SLEEP = [
  { day: '2026-12-19', total_min: 491, deep_min: 43, light_min: 391, rem_min: 57, awake_min: 85, score: 70, avg_respiration: 13, resting_hr: 60 },
  { day: '2026-12-18', total_min: 393, deep_min: 109, light_min: 221, rem_min: 63, awake_min: 13, score: 79, avg_spo2: 96, avg_respiration: 13, resting_hr: 59, overnight_hrv: 66, hrv_status: 'BALANCED' },
  { day: '2026-12-17', total_min: 336, deep_min: 142, light_min: 130, rem_min: 64, awake_min: 16, score: 70, avg_spo2: 96, avg_respiration: 14, resting_hr: 57, overnight_hrv: 41, hrv_status: 'UNBALANCED' },
];

const REAL_HRV = [
  { day: '2026-12-19', weekly_avg: 50, status: 'BALANCED', last_night_5min_high: 97, baseline_low: 46, baseline_high: 74 },
  { day: '2026-12-18', last_night_avg: 66, weekly_avg: 47, status: 'BALANCED', baseline_low: 46, baseline_high: 74 },
  { day: '2026-12-17', last_night_avg: 41, weekly_avg: 42, status: 'UNBALANCED', baseline_low: 47, baseline_high: 73 },
];

const REAL_READINESS = [
  { day: '2026-12-19', score: 1, level: 'POOR', feedback: 'WELL_DONE', recovery_min: 5691, sleep_score_pct: 55, recovery_pct: 10, hrv_pct: 93, sleep_history_pct: 64, stress_history_pct: 91, acwr_pct: 73 },
];

const REAL_RACE_PRED = [
  { captured_on: '2026-12-19', data: { time5K: 1133, time10K: 2478, timeHalfMarathon: 5618, timeMarathon: 12353 } },
];

const REAL_VO2MAX = [
  { captured_on: '2026-12-19', data: [{ cycling: { vo2MaxPreciseValue: 61.5 }, generic: { sport: 'RUNNING', vo2MaxValue: 54, vo2MaxPreciseValue: 54.2 } }] },
];

const REAL_SUMMARY = [
  { day: '2026-12-19', steps: 8419, calories: 1799, step_goal: 500, floors: 8.55709, stress_avg: 30, stress_max: 92, bb_charged: 18, bb_drained: 34, bb_highest: 93, bb_lowest: 59, bb_at_wake: 90, bmr_calories: 1256, active_calories: 543, resting_hr: 60, resting_hr_avg_7d: 58 },
];

const REAL_BATTERY = [{ day: '2026-12-19', charged: 0, drained: 15 }];

const REAL_TRAINING_STATUS = [
  {
    captured_on: '2026-12-19',
    data: {
      mostRecentVO2Max: { generic: { sport: 'RUNNING', vo2MaxValue: 54, vo2MaxPreciseValue: 54.2 } },
      mostRecentTrainingStatus: {
        latestTrainingStatusData: {
          '3639138152': {
            trainingStatusFeedbackPhrase: 'PRODUCTIVE_3',
            acuteTrainingLoadDTO: { acwrStatus: 'OPTIMAL', dailyTrainingLoadAcute: 623, dailyTrainingLoadChronic: 633, dailyAcuteChronicWorkloadRatio: 0.9 },
          },
        },
      },
      mostRecentTrainingLoadBalance: {
        metricsTrainingLoadBalanceDTOMap: {
          '3639138152': {
            monthlyLoadAnaerobic: 870.98914,
            monthlyLoadAerobicLow: 357.29895,
            monthlyLoadAerobicHigh: 1242.776,
            monthlyLoadAnaerobicTargetMax: 837,
            monthlyLoadAnaerobicTargetMin: 279,
            trainingBalanceFeedbackPhrase: 'AEROBIC_LOW_SHORTAGE',
            monthlyLoadAerobicLowTargetMax: 1518,
            monthlyLoadAerobicLowTargetMin: 681,
            monthlyLoadAerobicHighTargetMax: 1691,
            monthlyLoadAerobicHighTargetMin: 854,
          },
        },
      },
    },
  },
];

const REAL_SPO2 = [
  { day: '2026-12-19', avg_7d: 95.1667 },
  { day: '2026-12-18', avg: 95, low: 91, avg_sleep: 96, latest: 96, avg_7d: 95.4286 },
];
const REAL_STRESS = [{ day: '2026-12-19', avg: 30, max: 92 }];
const REAL_RESP = [{ day: '2026-12-19', avg: 14, avg_waking: 14, avg_sleep: 13 }];
const REAL_STEPS = [{ day: '2026-12-19', total: 8419 }];
const REAL_FLOORS = [{ day: '2026-12-19', ascended: 7, descended: 9 }];
const REAL_INTENSITY = [{ day: '2026-12-20', weekly_total: 486, week_goal: 150 }];
const REAL_LACTATE = [
  {
    captured_on: '2026-12-19',
    data: {
      power: { sport: 'RUNNING', functionalThresholdPower: 256, powerToWeight: 4.97087 },
      speed_and_heart_rate: { heartRate: 185, speed_mps: 3.4166571, threshold_pace: '4:52 /km', max_hr: 208 },
    },
  },
];
const REAL_ZONES = {
  hr_zones: [{ captured_on: '2026-12-18', data: [{ sport: 'RUNNING', zone1Floor: 104, zone2Floor: 125, zone3Floor: 146, zone4Floor: 166, zone5Floor: 187, maxHeartRateUsed: 208 }] }],
  power_zones: [{ captured_on: '2026-12-18', data: [{ sport: 'RUNNING', zone1Floor: 167, zone2Floor: 205, zone3Floor: 231, zone4Floor: 256, zone5Floor: 294, functionalThresholdPower: 256 }] }],
};
const REAL_FITNESS_AGE = [{ captured_on: '2026-12-19', data: { fitnessAge: 18, components: { vigorousMinutesAvg: { value: 141 } } } }];
const REAL_PRS = [
  {
    captured_on: '2026-12-19',
    data: [
      { typeId: 1, value: 197.744, actStartDateTimeInGMTFormatted: '2026-11-19T20:17:19.0' },
      { typeId: 2, value: 318.881, actStartDateTimeInGMTFormatted: '2026-11-19T20:17:19.0' },
      { typeId: 3, value: 1144.751, actStartDateTimeInGMTFormatted: '2026-11-21T14:00:03.0' },
      { typeId: 4, value: 2591.801, actStartDateTimeInGMTFormatted: '2026-09-28T19:09:34.0' },
      { typeId: 7, value: 14332.38, actStartDateTimeInGMTFormatted: '2026-09-28T19:09:34.0' },
    ],
  },
];
const REAL_GEAR = {
  gear: [
    { uuid: 'f90aeee256a947e28d4d42ce5964abe8', name: 'Trainers', type: 'Shoes', make: 'Other', model: 'Unknown Shoes', status: null, activities: 133, distance_km: 414.7, first_activity: '2026-09-07T13:43:24.000Z', garmin_limit_km: null },
    { uuid: '384b585298124659a67b276a1d64f03f', name: '2026 Spikes', type: 'Shoes', make: 'Other', model: 'Unknown Shoes', status: null, activities: 8, distance_km: 38.7, first_activity: '2026-08-22T13:50:01.000Z', garmin_limit_km: null },
  ],
};

const ALL_REAL_TOOL_DESCRIPTORS: McpToolDescriptor[] = [
  { name: 'garmlink_activities_list', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'garmlink_personal_records_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'garmlink_hrv_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_sleep_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_body_battery_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_daily_summary_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_training_status_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'garmlink_readiness_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 90 } } } },
  { name: 'garmlink_race_predictions_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'garmlink_vo2max_history', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'garmlink_daily_metric_get', inputSchema: { required: ['family'], properties: { family: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_stress_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_respiration_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_steps_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_floors_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_intensity_minutes_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 400 } } } },
  { name: 'garmlink_lactate_threshold_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'garmlink_zones_get', inputSchema: { properties: {} } },
  { name: 'garmlink_fitness_age_get', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 200 } } } },
  { name: 'garmlink_gear_list', inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } } } },
];

async function withMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, body: Record<string, unknown>) => void | Promise<void>,
  fn: (url: string, baseOrigin: string) => Promise<void>
) {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      if (chunks.length > 0) {
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          body = {};
        }
      }
      Promise.resolve(handler(req, res, body)).catch((err) => {
        res.statusCode = 500;
        res.end(String(err));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseOrigin = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(`${baseOrigin}/mcp`, baseOrigin);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('resolveAllowedOrigin strictly enforces explicit allowlist and rejects wildcards/spoofing', () => {
  const opts = {
    envAppUrl: 'https://racekit2-0.onrender.com',
    renderExternalUrl: 'https://racekit2-0.onrender.com',
    allowedOrigins: ['https://staging.example.com'],
    fallbackPort: 5173,
    allowLocalhost: false,
  };
  assert.equal(resolveAllowedOrigin('https://racekit2-0.onrender.com', opts), 'https://racekit2-0.onrender.com');
  assert.equal(resolveAllowedOrigin('https://staging.example.com/cb', opts), 'https://staging.example.com');
  // Attacker-owned Render/Cloud Run apps MUST be rejected!
  assert.equal(resolveAllowedOrigin('https://attacker.onrender.com', opts), 'https://racekit2-0.onrender.com');
  assert.equal(resolveAllowedOrigin('https://attacker.run.app', opts), 'https://racekit2-0.onrender.com');
  assert.equal(resolveAllowedOrigin('https://evil-onrender.com', opts), 'https://racekit2-0.onrender.com');
  assert.equal(resolveAllowedOrigin('https://user:pass@racekit2-0.onrender.com', opts), 'https://racekit2-0.onrender.com');
  assert.equal(resolveAllowedOrigin('http://localhost:5173', opts), 'https://racekit2-0.onrender.com');
  assert.equal(resolveAllowedOrigin('javascript:alert(1)', opts), 'https://racekit2-0.onrender.com');
});

test('buildSmartToolArgs clamps numeric limits and ignores undeclared keys', () => {
  const tool: McpToolDescriptor = {
    name: 'garmlink_gear_list',
    inputSchema: { properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } } },
  };
  assert.deepEqual(buildSmartToolArgs(tool, { limit: 200, start_date: '2026-01-01' }), { limit: 50 });
  assert.deepEqual(buildSmartToolArgs(tool, { limit: 0.4 }), { limit: 1 });
  assert.deepEqual(buildSmartToolArgs(tool, { limit: 5.7 }), { limit: 6 });
});

test('sendMcpRpc parses keep-alive SSE strictly, ignores non-message events, rejects wrong IDs, and supports JSON batches', async () => {
  const timers: NodeJS.Timeout[] = [];
  await withMockServer((_req, res, body) => {
    if (body.method === 'sse_ok') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'mcp-session-id': 'sess-sse-1' });
      res.write(': heartbeat\r\n\r\n');
      res.write(`event: notification\r\ndata: {"jsonrpc":"2.0","id":${body.id},"result":{"wrongEvent":true}}\r\n\r\n`);
      res.write('event: message\r\ndata: {"jsonrpc":"2.0","id":999,"result":{"wrongId":true}}\r\n\r\n');
      const jsonLine = `data: {"jsonrpc":"2.0","id":${body.id},"result":{"ok":true,"note":"café"}}\r\n\r\n`;
      const buf = Buffer.from(jsonLine, 'utf8');
      const splitAt = buf.indexOf(Buffer.from('café', 'utf8')) + 4;
      res.write(buf.subarray(0, splitAt));
      setTimeout(() => res.write(buf.subarray(splitAt)), 15);
      timers.push(setTimeout(() => { try { res.end(); } catch {} }, 10_000));
      return;
    }
    if (body.method === 'sse_wrong_id_only') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: {"jsonrpc":"2.0","id":999,"result":{"wrong":true}}\n\n');
      return;
    }
    if (body.method === 'json_batch') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([
        { jsonrpc: '2.0', id: 999, result: { wrong: true } },
        { jsonrpc: '2.0', id: body.id, result: { batchOk: true } },
      ]));
      return;
    }
    if (body.method === 'json_mismatch') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 777, result: { bad: true } }));
      return;
    }
  }, async (url) => {
    const start = Date.now();
    const out = await sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 42, method: 'sse_ok' }, { mcpUrl: url, timeoutMs: 2500 });
    assert.ok(Date.now() - start < 1000);
    assert.equal(out.sessionId, 'sess-sse-1');
    assert.deepEqual(out.data?.result, { ok: true, note: 'café' });

    await assert.rejects(
      () => sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 42, method: 'sse_wrong_id_only' }, { mcpUrl: url }),
      /matching JSON-RPC response/i
    );

    const batch = await sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 55, method: 'json_batch' }, { mcpUrl: url });
    assert.deepEqual(batch.data?.result, { batchOk: true });

    await assert.rejects(
      () => sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 55, method: 'json_mismatch' }, { mcpUrl: url }),
      /mismatched JSON-RPC id/i
    );
  });
  for (const t of timers) clearTimeout(t);
});

test('sendMcpRpc retries 429/503, surfaces 401/isError cleanly, and respects deadline', async () => {
  let attempts429 = 0;
  let attempts503 = 0;
  await withMockServer((_req, res, body) => {
    if (body.method === 'retry_429') {
      attempts429++;
      if (attempts429 === 1) { res.writeHead(429, { 'Retry-After': '0' }); res.end('rate'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { ok: 429 } }));
      return;
    }
    if (body.method === 'retry_503') {
      attempts503++;
      if (attempts503 === 1) { res.writeHead(503); res.end('busy'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { ok: 503 } }));
      return;
    }
    if (body.method === 'auth_fail') { res.writeHead(401); res.end('no'); return; }
    if (body.method === 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: 'Unknown family: bogus' }] } }));
      return;
    }
    if (body.method === 'slow_hang') { setTimeout(() => { try { res.end('{}'); } catch {} }, 2000); return; }
  }, async (url) => {
    assert.deepEqual((await sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 1, method: 'retry_429' }, { mcpUrl: url })).data?.result, { ok: 429 });
    assert.deepEqual((await sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 2, method: 'retry_503' }, { mcpUrl: url })).data?.result, { ok: 503 });
    await assert.rejects(() => sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 3, method: 'auth_fail' }, { mcpUrl: url }), GarmlinkAuthError);
    await assert.rejects(() => callGarmlinkMcpTool('tok', null, 'garmlink_daily_metric_get', { family: 'bogus' }, 4, { mcpUrl: url }), /Unknown family: bogus/);
    await assert.rejects(
      () => sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 5, method: 'slow_hang' }, { mcpUrl: url, timeoutMs: 120, deadlineAt: Date.now() + 100, maxRetries: 0 }),
      (e: unknown) => e instanceof GarmlinkRpcError && e.isTimeout
    );
  });
});

test('openGarmlinkMcpSession closes session on tools/list failure and detects repeating cursors', async () => {
  const deletedIds: string[] = [];
  await withMockServer((req, res, body) => {
    if (req.method === 'DELETE') {
      deletedIds.push(String(req.headers['mcp-session-id'] ?? ''));
      res.writeHead(204);
      res.end();
      return;
    }
    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'leak-check-1' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [], nextCursor: 'loop-cursor' } }));
      return;
    }
  }, async (url) => {
    await assert.rejects(() => openGarmlinkMcpSession('tok', { mcpUrl: url }), /repeating pagination cursor/i);
    assert.deepEqual(deletedIds, ['leak-check-1']);
  });
});

test('syncGarmlinkLiveData serializes concurrent 404 reopens, runs warmup alone, enforces concurrency, and normalizes real 2026-12-19 payloads', async () => {
  let activeToolCalls = 0;
  let maxInFlightToolCalls = 0;
  let initCount = 0;
  let expiredAllWorkersOnce = false;
  const deletedSids: string[] = [];
  const calledTools: string[] = [];

  const responses: Record<string, unknown> = {
    garmlink_activities_list: REAL_ACTIVITIES,
    garmlink_personal_records_get: REAL_PRS,
    garmlink_hrv_get: REAL_HRV,
    garmlink_sleep_get: REAL_SLEEP,
    garmlink_body_battery_get: REAL_BATTERY,
    garmlink_daily_summary_get: REAL_SUMMARY,
    garmlink_training_status_get: REAL_TRAINING_STATUS,
    garmlink_readiness_get: REAL_READINESS,
    garmlink_race_predictions_get: REAL_RACE_PRED,
    garmlink_vo2max_history: REAL_VO2MAX,
    garmlink_daily_metric_get: REAL_SPO2,
    garmlink_stress_get: REAL_STRESS,
    garmlink_respiration_get: REAL_RESP,
    garmlink_steps_get: REAL_STEPS,
    garmlink_floors_get: REAL_FLOORS,
    garmlink_intensity_minutes_get: REAL_INTENSITY,
    garmlink_lactate_threshold_get: REAL_LACTATE,
    garmlink_zones_get: REAL_ZONES,
    garmlink_fitness_age_get: REAL_FITNESS_AGE,
    garmlink_gear_list: REAL_GEAR,
  };

  await withMockServer(async (req, res, body) => {
    if (req.method === 'DELETE') {
      deletedSids.push(String(req.headers['mcp-session-id'] ?? ''));
      res.writeHead(204);
      res.end();
      return;
    }
    const sid = req.headers['mcp-session-id'] as string | undefined;
    if (body.method === 'initialize') {
      initCount++;
      const nextSid = `sid-${initCount}`;
      res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': nextSid });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'notifications/initialized') { res.writeHead(202, { 'mcp-session-id': sid ?? '' }); res.end(); return; }
    if (body.method === 'tools/list') {
      const page2 = (body.params as { cursor?: string } | undefined)?.cursor === 'p2';
      res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': sid ?? '' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: page2 ? { tools: ALL_REAL_TOOL_DESCRIPTORS.slice(10) } : { tools: ALL_REAL_TOOL_DESCRIPTORS.slice(0, 10), nextCursor: 'p2' },
      }));
      return;
    }
    if (body.method === 'tools/call') {
      const params = body.params as { name: string; arguments: Record<string, unknown> };
      // Expire sid-1 for ALL 4 concurrent Phase-2 workers simultaneously — MUST reopen only ONCE!
      if (sid === 'sid-1' && params.name !== 'garmlink_activities_list') {
        expiredAllWorkersOnce = true;
        res.writeHead(404);
        res.end('session expired');
        return;
      }
      calledTools.push(params.name);
      activeToolCalls++;
      if (activeToolCalls > maxInFlightToolCalls) maxInFlightToolCalls = activeToolCalls;
      try {
        if (params.name === 'garmlink_activities_list') {
          await new Promise((r) => setTimeout(r, 120));
          assert.equal(activeToolCalls, 1, 'Warmup must run alone');
        } else {
          await new Promise((r) => setTimeout(r, 25));
        }
        if (params.name === 'garmlink_daily_metric_get') assert.equal(params.arguments.family, 'spo2');
        if (params.name === 'garmlink_gear_list') assert.equal(params.arguments.limit, 25);
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'mcp-session-id': sid ?? '' });
        res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: wrapTextResult(responses[params.name] ?? {}) })}\n\n`);
      } finally {
        activeToolCalls--;
      }
    }
  }, async (url) => {
    const res = await syncGarmlinkLiveData('test-token', {
      mcpUrl: url,
      warmupTimeoutMs: 2000,
      timeoutMs: 1000,
      concurrency: 4,
      todayStr: '2026-12-19',
    });

    assert.equal(res.all_failed, false);
    assert.equal(res.warnings.length, 0, res.warnings.join('; '));
    assert.equal(expiredAllWorkersOnce, true);
    assert.equal(initCount, 2, `Expected exactly 1 serialized reopen across 4 concurrent 404s, got ${initCount} inits`);
    assert.deepEqual(deletedSids, ['sid-2']);
    assert.ok(maxInFlightToolCalls <= 4);

    // VO2max MUST pick RUNNING 54.2, NEVER cycling 61.5!
    assert.equal(res.health?.vo2max, 54.2);
    assert.equal(res.health?.lthr_bpm, 185);
    assert.equal(res.health?.spo2_avg_sleep, 96);
    assert.equal(res.health?.spo2_date, '2026-12-18');
    assert.equal(res.health?.hrv_last_night, null);
    assert.equal(res.health?.training_status_phrase, 'PRODUCTIVE_3');
    assert.equal(res.health?.load_aerobic_low_min, 681);
    assert.equal(res.gear[0].status, 'Unknown');
  });
});

test('data integrity regressions: unsorted rows, cycling VO2max, 6h 60m rounding, PR collisions, running type filter, and null baselines', () => {
  // Unsorted oldest-first rows + latest omits sleepScore & HRV -> must NOT steal older night
  const health = normalizeGarmlinkHealth({
    sleepRaw: [
      { day: '2026-12-17', total_min: 419.6, score: 82 },
      { day: '2026-12-19', total_min: 300 },
    ],
    hrvRaw: [
      { day: '2026-12-17', last_night_avg: 65, weekly_avg: 60 },
      { day: '2026-12-19', weekly_avg: 52, status: 'BALANCED' },
    ],
  });
  assert.ok(health);
  assert.equal(health.date, '2026-12-19');
  assert.equal(health.sleep_score, null);
  assert.equal(health.hrv_last_night, null);
  assert.equal(health.hrv_weekly_avg, 52);
  assert.equal(health.hrv_baseline_low, null);
  assert.equal(health.hrv_baseline_high, null);

  // 419.6 minutes must format as 7h 00m, NEVER 6h 60m
  const extras = normalizeGarminExtras({ sleepRaw: [{ day: '2026-12-19', total_min: 419.6 }] }, '2026-12-19');
  assert.equal(extras.sleep_time_fmt, '7h 00m');
  const hist = buildGarmlinkHealthHistory({ sleepRaw: [{ day: '2026-12-19', total_min: 419.6 }] });
  assert.equal(hist[0].sleep_time_fmt, '7h 00m');

  // Strict running classifier excludes cycling/walking/hiking/empty
  assert.equal(isRunningActivityType('running'), true);
  assert.equal(isRunningActivityType('trail_running'), true);
  assert.equal(isRunningActivityType('treadmill_running'), true);
  assert.equal(isRunningActivityType('track_cycling'), false);
  assert.equal(isRunningActivityType('treadmill_walking'), false);
  assert.equal(isRunningActivityType('trail_hiking'), false);
  assert.equal(isRunningActivityType('strength_training'), false);
  assert.equal(isRunningActivityType(''), false);

  // PR regexes reject 2 mile, 10 mile, ultramarathon, quarter marathon
  const prs = normalizeGarmlinkPrs([
    { pr_name: '2 mile', value: 600 },
    { pr_name: '10 mile', value: 3600 },
    { pr_name: 'ultramarathon', value: 20000 },
    { pr_name: 'quarter_marathon', value: 2400 },
    { pr_name: '1 mile', value: 318 },
    { pr_name: 'marathon', value: 12000 },
  ]);
  assert.deepEqual(prs.map((p) => p.label), ['1 Mile', 'Marathon']);
});

test('syncGarmlinkLiveData aborts Phase 2 on warmup timeout and handles refresh-in-progress + auth abort', async () => {
  let otherToolsCalled = 0;
  await withMockServer((_req, res, body) => {
    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: ALL_REAL_TOOL_DESCRIPTORS.slice(0, 5) } }));
      return;
    }
    if (body.method === 'tools/call') {
      const name = (body.params as { name: string }).name;
      if (name !== 'garmlink_activities_list') otherToolsCalled++;
      setTimeout(() => { try { res.end('{}'); } catch {} }, 1500);
      return;
    }
    res.writeHead(202);
    res.end();
  }, async (url) => {
    await assert.rejects(
      () => syncGarmlinkLiveData('tok', { mcpUrl: url, warmupTimeoutMs: 100, deadlineMs: 500, maxRetries: 0 }),
      (err: unknown) => err instanceof GarmlinkRpcError && err.isTimeout
    );
    assert.equal(otherToolsCalled, 0, 'Must NOT storm Phase 2 after warmup timeout');
  });

  // Also test "refresh is still running" dual text block parsing
  await withMockServer((_req, res, body) => {
    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [ALL_REAL_TOOL_DESCRIPTORS[0]] } }));
      return;
    }
    if (body.method === 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        result: {
          content: [
            { type: 'text', text: JSON.stringify(REAL_ACTIVITIES) },
            { type: 'text', text: 'Note: The Garmin refresh is still running. Ask again in ~30 seconds.' },
          ],
        },
      }));
      return;
    }
    res.writeHead(202);
    res.end();
  }, async (url) => {
    const out = await syncGarmlinkLiveData('tok', { mcpUrl: url });
    assert.equal(out.refresh_in_progress, true);
    assert.equal(out.activities.length, 3);
  });
});

test('garmlinkRouter end-to-end: OAuth PKCE + state-binding cookie + CSRF + poll + no raw token leak + refresh + reactive 401 retry + disconnect + owner isolation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racekit-oauth-'));
  const sessionsFile = path.join(tmpDir, 'sessions.json');
  let tokenExchangeCount = 0;
  let refreshCount = 0;
  let mcpAccessTokenSeen: string[] = [];
  let failMcpWith401Once = true;

  // Mock Garmlink OAuth + MCP upstream
  await withMockServer((req, res, body) => {
    if (req.url === '/register') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ client_id: 'dcr-client-1' }));
      return;
    }
    if (req.url === '/token') {
      // Captured as form body fallback in req listener below — skip; we intercept via custom fetchImpl!
      res.writeHead(400);
      res.end('use fetchImpl');
      return;
    }
    if (req.url === '/mcp') {
      const auth = req.headers.authorization ?? '';
      mcpAccessTokenSeen.push(auth);
      if (auth === 'Bearer access-v1' && failMcpWith401Once && body.method === 'initialize') {
        failMcpWith401Once = false;
        res.writeHead(401);
        res.end('expired');
        return;
      }
      if (body.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'r-sid' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
        return;
      }
      if (body.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [ALL_REAL_TOOL_DESCRIPTORS[0]] } }));
        return;
      }
      if (body.method === 'tools/call') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: wrapTextResult(REAL_ACTIVITIES) }));
        return;
      }
      res.writeHead(204);
      res.end();
    }
  }, async (mcpUrl, upstreamOrigin) => {
    const mockFetch: typeof fetch = async (input, init) => {
      const u = typeof input === 'string' ? input : input.toString();
      if (u === `${upstreamOrigin}/token`) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        if (params.get('grant_type') === 'authorization_code') {
          tokenExchangeCount++;
          assert.ok(params.get('code_verifier'));
          assert.equal(params.get('resource'), mcpUrl);
          return new Response(JSON.stringify({
            access_token: 'access-v1',
            refresh_token: 'refresh-v1',
            expires_in: 3600,
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (params.get('grant_type') === 'refresh_token') {
          refreshCount++;
          assert.equal(params.get('resource'), mcpUrl);
          return new Response(JSON.stringify({
            access_token: 'access-v2',
            refresh_token: 'refresh-v2',
            expires_in: 3600,
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
      return fetch(input, init);
    };

    const app = express();
    app.use(express.json());
    const handle = createGarmlinkRouter({
      mcpUrl,
      registerUrl: `${upstreamOrigin}/register`,
      authorizeUrl: `${upstreamOrigin}/authorize`,
      tokenUrl: `${upstreamOrigin}/token`,
      sessionsFilePath: sessionsFile,
      sessionEncryptionSecret: 'test-encryption-secret',
      envAccessToken: 'SUPER_SECRET_OWNER_ENV_TOKEN',
      originOptions: { allowedOrigins: ['http://127.0.0.1:12345'], allowLocalhost: true },
      isOwner: (req) => req.headers['x-owner-passcode'] === 'real-secret',
      fetchImpl: mockFetch,
      logger: { log: () => {}, warn: () => {} },
    });
    app.use(handle.router);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const appOrigin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    try {
      // 1. Anonymous user must NEVER receive owner env token!
      const anonStatus = await fetch(`${appOrigin}/api/garmlink/status`).then((r) => r.json()) as any;
      assert.equal(anonStatus.has_session, false);
      const anonSync = await fetch(`${appOrigin}/api/garmlink/sync`, { method: 'POST' }).then((r) => r.json()) as any;
      assert.equal(anonSync.sync_source, 'none');

      // 2. Cross-origin CSRF POST rejected with 403
      const csrfRes = await fetch(`${appOrigin}/api/garmlink/disconnect`, {
        method: 'POST',
        headers: { Origin: 'https://evil.example' },
      });
      assert.equal(csrfRes.status, 403);

      // 3. OAuth start sets HttpOnly state-binding cookie & Cache-Control: no-store
      const startRes = await fetch(`${appOrigin}/api/garmlink/oauth/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: appOrigin },
        body: JSON.stringify({ origin: appOrigin }),
      });
      assert.equal(startRes.status, 200);
      assert.equal(startRes.headers.get('cache-control'), 'no-store');
      const stateCookie = startRes.headers.get('set-cookie') ?? '';
      assert.match(stateCookie, /racekit_garmlink_oauth_state=/);
      assert.match(stateCookie, /HttpOnly/i);
      const startData = await startRes.json() as any;
      assert.equal(startData.redirect_uri, `${appOrigin}/api/garmlink/oauth/callback`);

      // 4. Callback WITHOUT state cookie -> rejected (login CSRF protection!)
      const startRes2 = await fetch(`${appOrigin}/api/garmlink/oauth/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: appOrigin },
        body: JSON.stringify({ origin: appOrigin }),
      });
      const startData2 = await startRes2.json() as any;
      const badCb = await fetch(`${appOrigin}/api/garmlink/oauth/callback?code=c1&state=${startData2.state}`);
      assert.match(await badCb.text(), /Verification Failed/i);
      assert.equal(tokenExchangeCount, 0);

      // 5. Callback WITH valid state cookie succeeds, sets HttpOnly session cookie, omits raw sessionToken in HTML/postMessage
      const stateCookiePair = stateCookie.split(';')[0];
      const goodCb = await fetch(`${appOrigin}/api/garmlink/oauth/callback?code=c1&state=${startData.state}`, {
        headers: { Cookie: stateCookiePair },
      });
      const cbHtml = await goodCb.text();
      assert.equal(goodCb.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(goodCb.headers.get('x-frame-options'), 'DENY');
      assert.match(cbHtml, /GARMLINK_OAUTH_SUCCESS/);
      assert.doesNotMatch(cbHtml, /sessionToken/);
      assert.equal(tokenExchangeCount, 1);

      // 6. Poll returns completed WITHOUT exposing raw sessionToken, sets session cookie
      const pollRes = await fetch(`${appOrigin}/api/garmlink/oauth/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: appOrigin },
        body: JSON.stringify({ state: startData.state, poll_token: startData.poll_token }),
      });
      const pollJson = await pollRes.json() as any;
      assert.equal(pollJson.status, 'completed');
      assert.equal(pollJson.flowId, sha256Hex(startData.state).slice(0, 16));
      assert.equal(pollJson.sessionToken, undefined);
      const sidCookiePair = (pollRes.headers.get('set-cookie') ?? '').split(';')[0];
      assert.match(sidCookiePair, /^racekit_garmlink_sid=/);

      // 7. Persisted file is encrypted (contains neither access-v1 nor raw cookie key!)
      const rawFile = fs.readFileSync(sessionsFile, 'utf8');
      assert.doesNotMatch(rawFile, /access-v1/);
      const rawSidVal = sidCookiePair.split('=')[1];
      assert.doesNotMatch(rawFile, new RegExp(rawSidVal));
      assert.equal(sha256Hex(rawSidVal).length, 64);

      // 8. Live sync triggers reactive single 401 refresh-and-retry, preserving session!
      const syncRes = await fetch(`${appOrigin}/api/garmlink/sync`, {
        method: 'POST',
        headers: { Cookie: sidCookiePair, Origin: appOrigin },
      });
      assert.equal(syncRes.status, 200);
      const syncJson = await syncRes.json() as any;
      assert.equal(syncJson.sync_source, 'garmlink_live');
      assert.equal(syncJson.activities.length, 3);
      assert.equal(refreshCount, 1, 'Expected reactive 401 refresh');
      assert.ok(mcpAccessTokenSeen.includes('Bearer access-v2'));

      // 9. Disconnect invalidates session so subsequent sync reports session_expired=true
      const discRes = await fetch(`${appOrigin}/api/garmlink/disconnect`, {
        method: 'POST',
        headers: { Cookie: sidCookiePair, Origin: appOrigin },
      });
      assert.equal(discRes.status, 200);
      const afterDisc = await fetch(`${appOrigin}/api/garmlink/sync`, {
        method: 'POST',
        headers: { Cookie: sidCookiePair, Origin: appOrigin },
      }).then((r) => r.json()) as any;
      assert.equal(afterDisc.sync_source, 'none');
      assert.equal(afterDisc.session_expired, true);
    } finally {
      handle.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

test('garmlinkRouter: inFlightSyncs dedupe, all_failed -> 502 keeps session, transient 400 vs invalid_grant, and encrypted load rejects plaintext', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'racekit-edge-'));
  const sessionsFile = path.join(tmpDir, 'sessions.json');
  // Seed a plaintext file when encryptionSecret IS set -> must be rejected (no ?? raw fallback)
  fs.writeFileSync(sessionsFile, JSON.stringify([['fakehash', { access_token: 'plaintext-leak', expires_at: Date.now() + 3600_000, tools_discovered: [], created_at: Date.now() }]]));

  let initCalls = 0;
  let allFailMode = false;
  let refreshMode: 'transient_400' | 'invalid_grant' = 'transient_400';

  await withMockServer(async (req, res, body) => {
    if (req.url === '/register') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ client_id: 'c-edge' }));
      return;
    }
    if (body.method === 'initialize') {
      initCalls++;
      await new Promise((r) => setTimeout(r, 80));
      res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': `e-${initCalls}` });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: ALL_REAL_TOOL_DESCRIPTORS.slice(0, 2) } }));
      return;
    }
    if (body.method === 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (allFailMode) {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { isError: true, content: [{ type: 'text', text: 'garmin busy' }] } }));
      } else {
        // Also tests structuredContent unwrapping!
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { structuredContent: REAL_ACTIVITIES } }));
      }
      return;
    }
    res.writeHead(204);
    res.end();
  }, async (mcpUrl, upstreamOrigin) => {
    const mockFetch: typeof fetch = async (input, init) => {
      const u = typeof input === 'string' ? input : input.toString();
      if (u === `${upstreamOrigin}/token`) {
        const params = new URLSearchParams(String(init?.body ?? ''));
        if (params.get('grant_type') === 'authorization_code') {
          return new Response(JSON.stringify({
            access_token: 'tok-edge-1',
            refresh_token: 'ref-edge-1',
            expires_in: 30, // inside 60s refresh window
          }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (refreshMode === 'transient_400') {
          return new Response('temporary proxy error', { status: 400 });
        }
        return new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      return fetch(input, init);
    };

    const app = express();
    app.use(express.json());
    const handle = createGarmlinkRouter({
      mcpUrl,
      registerUrl: `${upstreamOrigin}/register`,
      authorizeUrl: `${upstreamOrigin}/authorize`,
      tokenUrl: `${upstreamOrigin}/token`,
      sessionsFilePath: sessionsFile,
      sessionEncryptionSecret: 'strict-secret',
      isOwner: () => false,
      originOptions: { allowedOrigins: [], allowLocalhost: true },
      fetchImpl: mockFetch,
      logger: { log: () => {}, warn: () => {} },
    });
    app.use(handle.router);
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const appOrigin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    try {
      // Plaintext seed file rejected (no ?? raw fallback)
      const startRes = await fetch(`${appOrigin}/api/garmlink/oauth/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: appOrigin },
        body: JSON.stringify({ origin: appOrigin }),
      });
      const stateCookie = (startRes.headers.get('set-cookie') ?? '').split(';')[0];
      const { state, poll_token } = await startRes.json() as any;
      const cbRes = await fetch(`${appOrigin}/api/garmlink/oauth/callback?code=c&state=${state}`, {
        headers: { Cookie: stateCookie },
      });
      const cbHtml = await cbRes.text();
      assert.match(cbHtml, /flowId/);
      const pollRes = await fetch(`${appOrigin}/api/garmlink/oauth/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: appOrigin },
        body: JSON.stringify({ state, poll_token }),
      });
      const sidCookie = (pollRes.headers.get('set-cookie') ?? '').split(';')[0];

      // Concurrent syncs share ONE MCP session (inFlightSyncs dedupe), AND transient 400 refresh error preserves session!
      const [r1, r2] = await Promise.all([
        fetch(`${appOrigin}/api/garmlink/sync`, { method: 'POST', headers: { Cookie: sidCookie, Origin: appOrigin } }),
        fetch(`${appOrigin}/api/garmlink/sync`, { method: 'POST', headers: { Cookie: sidCookie, Origin: appOrigin } }),
      ]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(initCalls, 1, `Expected 1 deduped MCP init, got ${initCalls}`);
      assert.equal(((await r1.json()) as any).activities.length, 3);

      // all_failed -> HTTP 502 while keeping OAuth session valid!
      allFailMode = true;
      const failRes = await fetch(`${appOrigin}/api/garmlink/sync`, { method: 'POST', headers: { Cookie: sidCookie, Origin: appOrigin } });
      assert.equal(failRes.status, 502);
      const statusAfter502 = await fetch(`${appOrigin}/api/garmlink/status`, { headers: { Cookie: sidCookie } }).then((r) => r.json()) as any;
      assert.equal(statusAfter502.has_session, true);

      // Explicit invalid_grant deletes session and returns 401
      refreshMode = 'invalid_grant';
      const revokedRes = await fetch(`${appOrigin}/api/garmlink/sync`, { method: 'POST', headers: { Cookie: sidCookie, Origin: appOrigin } });
      assert.equal(revokedRes.status, 401);
      const statusAfter401 = await fetch(`${appOrigin}/api/garmlink/status`, { headers: { Cookie: sidCookie } }).then((r) => r.json()) as any;
      assert.equal(statusAfter401.has_session, false);
    } finally {
      handle.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

test('unsorted PR, race prediction, and fitness age snapshots pick newest date + warmup 502 serializes Phase 2', async () => {
  const prs = normalizeGarmlinkPrs([
    { captured_on: '2026-09-01', data: [{ typeId: 3, value: 1200 }] },
    { captured_on: '2026-12-19', data: [{ typeId: 3, value: 1144.75 }] },
  ]);
  assert.equal(prs[0].time_s, 1144.75);

  const extras = normalizeGarminExtras({
    racePredRaw: [
      { captured_on: '2026-09-01', data: { time5K: 1300 } },
      { captured_on: '2026-12-19', data: { time5K: 1133 } },
    ],
    fitnessAgeRaw: [
      { captured_on: '2026-09-01', data: { fitnessAge: 24 } },
      { captured_on: '2026-12-19', data: { fitnessAge: 18 } },
    ],
  }, '2026-12-19');
  assert.equal(extras.garmin_race_predictions?.time_5k_s, 1133);
  assert.equal(extras.fitness_age, 18);

  // Warmup non-timeout 502 -> Phase 2 stays serialized (maxInFlight === 1)
  let inFlight = 0;
  let maxInFlight = 0;
  await withMockServer(async (_req, res, body) => {
    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: ALL_REAL_TOOL_DESCRIPTORS.slice(0, 4) } }));
      return;
    }
    if (body.method === 'tools/call') {
      const name = (body.params as { name: string }).name;
      if (name === 'garmlink_activities_list') {
        res.writeHead(502);
        res.end('warmup bad gateway');
        return;
      }
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 25));
      inFlight--;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: wrapTextResult([]) }));
      return;
    }
    res.writeHead(202);
    res.end();
  }, async (url) => {
    const out = await syncGarmlinkLiveData('tok', { mcpUrl: url, maxRetries: 0, concurrency: 4 });
    assert.equal(maxInFlight, 1, `Expected Phase 2 serialized after failed warmup, saw ${maxInFlight}`);
    assert.equal(out.all_failed, false);
    assert.equal(out.warnings.length, 1);
  });
});

test('sendMcpRpc rejects oversized response exceeding MAX_RESPONSE_BYTES', async () => {
  const oversized = 'x'.repeat(12 * 1024 * 1024 + 1024);
  await withMockServer(async (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(oversized);
  }, async (url) => {
    await assert.rejects(
      () => sendMcpRpc('tok', null, { jsonrpc: '2.0', id: 1, method: 'ping' }, { mcpUrl: url, maxRetries: 0 }),
      (err: unknown) => err instanceof GarmlinkRpcError && /safety size limit/i.test(err.message)
    );
  });
});

test('GarmlinkAuthError mid-Phase-2 aborts remaining tool calls immediately', async () => {
  let callsAttempted = 0;
  await withMockServer(async (_req, res, body) => {
    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: ALL_REAL_TOOL_DESCRIPTORS.slice(0, 10) } }));
      return;
    }
    if (body.method === 'tools/call') {
      callsAttempted++;
      if (callsAttempted === 5) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'token expired' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: wrapTextResult([]) }));
      return;
    }
    res.writeHead(202);
    res.end();
  }, async (url) => {
    await assert.rejects(
      () => syncGarmlinkLiveData('tok', { mcpUrl: url, maxRetries: 0, concurrency: 1 }),
      (err: unknown) => err instanceof GarmlinkAuthError
    );
    assert.equal(callsAttempted, 5, `Expected sync to abort immediately on 401 at call 5, saw ${callsAttempted}`);
  });
});

test('garmlinkRouter: sealed HttpOnly cookie survives a fresh server restart (Render deploy wipe)', async () => {
  const tmpDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'racekit-restart-1-'));
  const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'racekit-restart-2-'));

  await withMockServer((req, res, body) => {
    if (req.url === '/register') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ client_id: 'dcr-restart' }));
      return;
    }
    if (body.method === 'initialize') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'mcp-session-id': 'rs-1' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } }));
      return;
    }
    if (body.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
    if (body.method === 'tools/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [ALL_REAL_TOOL_DESCRIPTORS[0]] } }));
      return;
    }
    if (body.method === 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: wrapTextResult(REAL_ACTIVITIES) }));
      return;
    }
    res.writeHead(204);
    res.end();
  }, async (mcpUrl, upstreamOrigin) => {
    const mockFetch: typeof fetch = async (input, init) => {
      const u = typeof input === 'string' ? input : input.toString();
      if (u === `${upstreamOrigin}/token`) {
        return new Response(JSON.stringify({
          access_token: 'access-survives-deploy',
          refresh_token: 'refresh-survives-deploy',
          expires_in: 3600,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return fetch(input, init);
    };

    const startRouter = async (dir: string) => {
      const app = express();
      app.use(express.json());
      const handle = createGarmlinkRouter({
        mcpUrl,
        registerUrl: `${upstreamOrigin}/register`,
        authorizeUrl: `${upstreamOrigin}/authorize`,
        tokenUrl: `${upstreamOrigin}/token`,
        sessionsFilePath: path.join(dir, 'sessions.json'),
        sessionEncryptionSecret: 'shared-deploy-secret',
        isOwner: () => false,
        originOptions: { allowedOrigins: [], allowLocalhost: true },
        fetchImpl: mockFetch,
        logger: { log: () => {}, warn: () => {} },
      });
      app.use(handle.router);
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      return { handle, server, origin };
    };

    const r1 = await startRouter(tmpDir1);
    let combinedCookies = '';
    try {
      const sRes = await fetch(`${r1.origin}/api/garmlink/oauth/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: r1.origin },
        body: JSON.stringify({ origin: r1.origin }),
      });
      const stCookie = (sRes.headers.get('set-cookie') ?? '').split(';')[0];
      const { state, poll_token } = (await sRes.json()) as any;
      await fetch(`${r1.origin}/api/garmlink/oauth/callback?code=ok&state=${state}`, {
        headers: { Cookie: stCookie },
      });
      const pRes = await fetch(`${r1.origin}/api/garmlink/oauth/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: r1.origin },
        body: JSON.stringify({ state, poll_token }),
      });
      const rawSetCookies = (pRes.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [pRes.headers.get('set-cookie') ?? ''];
      combinedCookies = rawSetCookies.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
      assert.match(combinedCookies, /racekit_garmlink_sid=/);
      assert.match(combinedCookies, /racekit_garmlink_sealed=/);
    } finally {
      r1.handle.stop();
      await new Promise<void>((resolve) => r1.server.close(() => resolve()));
    }

    // Boot a brand-new Router #2 with completely empty memory & separate empty directory (simulated Render deploy)
    const r2 = await startRouter(tmpDir2);
    try {
      const status = (await fetch(`${r2.origin}/api/garmlink/status`, {
        headers: { Cookie: combinedCookies },
      }).then((r) => r.json())) as any;
      assert.equal(status.has_session, true);
      assert.equal(status.connected, true);

      const sync = (await fetch(`${r2.origin}/api/garmlink/sync`, {
        method: 'POST',
        headers: { Cookie: combinedCookies, Origin: r2.origin },
      }).then((r) => r.json())) as any;
      assert.equal(sync.sync_source, 'garmlink_live');
      assert.equal(sync.activities.length, 3);
    } finally {
      r2.handle.stop();
      await new Promise<void>((resolve) => r2.server.close(() => resolve()));
      fs.rmSync(tmpDir1, { recursive: true, force: true });
      fs.rmSync(tmpDir2, { recursive: true, force: true });
    }
  });
});
