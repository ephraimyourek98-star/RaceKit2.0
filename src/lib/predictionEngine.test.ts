import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PredictionEngine,
  computeRiegelExponent,
  extractAnchorEfforts,
  formatTime,
} from './predictionEngine';
import type { WatchActivity } from './types';

const FIXED_NOW = Date.parse('2026-12-20T12:00:00Z');

function makeActivity(overrides: Partial<WatchActivity>): WatchActivity {
  return {
    id: overrides.id ?? 'act-1',
    name: overrides.name ?? 'Run',
    date: overrides.date ?? '2026-12-10',
    activity_type: overrides.activity_type ?? 'running',
    distance_m: overrides.distance_m ?? 5000,
    duration_s: overrides.duration_s ?? 1200,
    avg_hr: overrides.avg_hr ?? null,
    max_hr: overrides.max_hr ?? null,
    elevation_gain_ft: overrides.elevation_gain_ft ?? 0,
    avg_cadence: overrides.avg_cadence ?? null,
    source: 'garmlink_mcp',
    source_label: 'Garmlink MCP',
  };
}

test('CS + D-prime weighted least-squares fits exact t(d) = (d - D\') / CS from 2+ distinct distances', () => {
  const trueCs = 4.2; // m/s
  const trueDPrime = 210; // m
  const activities: WatchActivity[] = [
    makeActivity({
      id: 'mile-tt',
      name: 'Mile Time Trial',
      date: '2026-12-15',
      distance_m: 1609.344,
      duration_s: (1609.344 - trueDPrime) / trueCs,
      avg_hr: 184,
      max_hr: 194,
    }),
    makeActivity({
      id: '5k-race',
      name: 'Holiday 5K Race',
      date: '2026-12-12',
      distance_m: 5000,
      duration_s: (5000 - trueDPrime) / trueCs,
      avg_hr: 180,
      max_hr: 192,
    }),
  ];

  const engine = PredictionEngine.fromGarmlink({
    activities,
    volume4w: { avg_weekly_miles: 40, longest_run_miles: 12 },
    nowMs: FIXED_NOW,
  });

  const summary = engine.getSummary();
  assert.equal(summary.hasData, true);
  assert.equal(summary.cs_used, true);
  assert.ok(summary.cs_mps !== null && Math.abs(summary.cs_mps - trueCs) < 0.01);
  assert.ok(summary.d_prime_m !== null && Math.abs(summary.d_prime_m - trueDPrime) < 2);
  assert.ok(summary.cs_r2 !== null && summary.cs_r2 > 0.999);

  // 800m, Mile, 3200m should follow (d - D') / CS exactly
  const pred800 = engine.predict('800m');
  const predMile = engine.predict('Mile');
  const pred3200 = engine.predict('3200m');
  assert.ok(Math.abs(pred800.time_s - (800 - trueDPrime) / trueCs) < 0.5);
  assert.ok(Math.abs(predMile.time_s - (1609.344 - trueDPrime) / trueCs) < 0.5);
  assert.ok(Math.abs(pred3200.time_s - (3200 - trueDPrime) / trueCs) < 0.5);
  assert.equal(predMile.volume_penalty_pct, 0);
  assert.equal(predMile.adjustment_pct, 0);
});

test('Dynamic Riegel exponent k scales inversely with 4-week mileage and clamps to [1.04, 1.12]', () => {
  assert.equal(computeRiegelExponent(0), 1.08);
  assert.equal(computeRiegelExponent(null), 1.08);
  assert.equal(computeRiegelExponent(NaN), 1.08);
  assert.equal(computeRiegelExponent(5), 1.12);
  assert.equal(computeRiegelExponent(10), 1.12);
  assert.equal(computeRiegelExponent(40), 1.08);
  assert.equal(computeRiegelExponent(70), 1.04);
  assert.equal(computeRiegelExponent(120), 1.04);

  const single5k = [
    makeActivity({
      id: 'only-5k',
      name: '5K Race',
      date: '2026-12-10',
      distance_m: 5000,
      duration_s: 1200,
      avg_hr: 180,
      max_hr: 192,
    }),
  ];

  const lowVol = PredictionEngine.fromGarmlink({
    activities: single5k,
    volume4w: { avg_weekly_miles: 12, longest_run_miles: 6 },
    nowMs: FIXED_NOW,
  });
  const highVol = PredictionEngine.fromGarmlink({
    activities: single5k,
    volume4w: { avg_weekly_miles: 68, longest_run_miles: 20 },
    nowMs: FIXED_NOW,
  });

  // Fewer than 2 distinct anchors falls back to Riegel for short distances too
  assert.equal(lowVol.getSummary().cs_used, false);
  assert.ok(highVol.getSummary().riegel_k < lowVol.getSummary().riegel_k);
  assert.ok(highVol.predict('Marathon').time_s < lowVol.predict('Marathon').time_s);
  assert.ok(highVol.predict('Half Marathon').time_s < lowVol.predict('Half Marathon').time_s);
  assert.equal(lowVol.predict('Marathon').volume_penalty_pct, 0);
});

test('Effort filter excludes easy runs, WU/CD, walks, non-running sports, and GPS spikes', () => {
  const activities: WatchActivity[] = [
    makeActivity({ id: 'easy', name: 'Easy morning run', distance_m: 8000, duration_s: 2600, avg_hr: 138 }),
    makeActivity({ id: 'wu', name: 'Track WU', distance_m: 2000, duration_s: 600, avg_hr: 140 }),
    makeActivity({ id: 'cd', name: 'Cool Down', distance_m: 1600, duration_s: 520, avg_hr: 132 }),
    makeActivity({ id: 'walk', name: 'Dog walk', activity_type: 'walking', distance_m: 3000, duration_s: 1800, avg_hr: 95 }),
    makeActivity({ id: 'bike', name: 'Threshold ride', activity_type: 'cycling', distance_m: 30000, duration_s: 3600, avg_hr: 170 }),
    makeActivity({ id: 'spike', name: 'GPS spike 5K', distance_m: 5000, duration_s: 400, avg_hr: 180 }),
    makeActivity({ id: 'slow', name: 'Recovery shuffle', distance_m: 5000, duration_s: 2500, avg_hr: 130 }),
    makeActivity({ id: 'submax-hr', name: 'Aerobic run', distance_m: 10000, duration_s: 2800, avg_hr: 142, max_hr: 190 }),
    makeActivity({ id: 'race', name: 'Turkey Trot 5K Race', date: '2026-11-26', distance_m: 5000, duration_s: 1140, avg_hr: 179, max_hr: 191 }),
  ];

  // Recent LT pace (within 60 days) is included; stale LT pace (>60 days) is excluded
  const fresh = extractAnchorEfforts(
    activities,
    { speed_mps: 3.9, hr_bpm: 172, date: '2026-12-01' },
    { nowMs: FIXED_NOW }
  );
  assert.equal(fresh.ltIncluded, true);
  assert.equal(fresh.anchors.length, 2);
  assert.deepEqual(
    fresh.anchors.map((a) => a.id).sort(),
    ['garmlink_lt_60m', 'race']
  );

  const stale = extractAnchorEfforts(
    activities,
    { speed_mps: 3.9, hr_bpm: 172, date: '2026-09-01' },
    { nowMs: FIXED_NOW }
  );
  assert.equal(stale.ltIncluded, false);
  assert.equal(stale.anchors.length, 1);
  assert.equal(stale.anchors[0].id, 'race');
});

test('Empty or unsynced state returns honest empty predictions with no fabricated fallbacks', () => {
  const emptyEngine = PredictionEngine.fromGarmlink({
    activities: [],
    lactateThreshold: null,
    vo2max: null,
    volume4w: null,
    garminPredictions: { time_5k_s: 1140, time_10k_s: 2400 }, // strictly reference, never used as input!
    nowMs: FIXED_NOW,
  });

  const summary = emptyEngine.getSummary();
  assert.equal(summary.hasData, false);
  assert.equal(summary.anchors.length, 0);
  assert.equal(summary.cs_mps, null);
  assert.equal(summary.d_prime_m, null);
  assert.equal(summary.cs_used, false);
  assert.equal(emptyEngine.predict('5K').time_s, 0);
  assert.equal(emptyEngine.predict('5K').time_fmt, '—');
  assert.equal(emptyEngine.predict('Marathon').pace_per_mile, '—');
  assert.equal(formatTime(318.88), '5:18.9');
});
