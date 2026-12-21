import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PredictionEngine,
  computeRiegelExponent,
  extractAnchorEfforts,
  formatTime,
} from './predictionEngine';
import { normalizeGarmlinkPrs } from './watchData';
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

test('CS + D-prime constrained WLS recovers exact parameters when unbounded and respects >=5K CS floor', () => {
  const trueCs = 4.2; // m/s
  const trueDPrime = 210; // m
  // Unbounded case (1 Mile + 3200m): exact recovery within [120, 300]
  const midEngine = PredictionEngine.fromGarmlink({
    activities: [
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
        id: '3200-tt',
        name: '3200m Time Trial',
        date: '2026-12-12',
        distance_m: 3200,
        duration_s: (3200 - trueDPrime) / trueCs,
        avg_hr: 181,
        max_hr: 193,
      }),
    ],
    volume4w: { avg_weekly_miles: 40, longest_run_miles: 12 },
    nowMs: FIXED_NOW,
  });

  const midSummary = midEngine.getSummary();
  assert.equal(midSummary.hasData, true);
  assert.equal(midSummary.cs_used, true);
  assert.ok(midSummary.cs_mps !== null && Math.abs(midSummary.cs_mps - trueCs) < 0.01);
  assert.ok(midSummary.d_prime_m !== null && Math.abs(midSummary.d_prime_m - trueDPrime) < 2);
  assert.ok(midSummary.cs_r2 !== null && midSummary.cs_r2 > 0.999);

  const pred800 = midEngine.predict('800m');
  const predMile = midEngine.predict('Mile');
  const pred3200 = midEngine.predict('3200m');
  assert.ok(Math.abs(pred800.time_s - (800 - trueDPrime) / trueCs) < 0.5);
  assert.ok(Math.abs(predMile.time_s - (1609.344 - trueDPrime) / trueCs) < 0.5);
  assert.ok(Math.abs(pred3200.time_s - (3200 - trueDPrime) / trueCs) < 0.5);
  assert.equal(predMile.volume_penalty_pct, 0);
  assert.equal(predMile.adjustment_pct, 0);

  // Mile + 5K with exact hyperbolic inputs: recovers true CS and D' cleanly within [120, 300]
  const fiveKD = 5000;
  const fiveKT = (fiveKD - trueDPrime) / trueCs;
  const boundedEngine = PredictionEngine.fromGarmlink({
    activities: [
      makeActivity({
        id: 'mile-tt-2',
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
        distance_m: fiveKD,
        duration_s: fiveKT,
        avg_hr: 180,
        max_hr: 192,
      }),
    ],
    volume4w: { avg_weekly_miles: 40, longest_run_miles: 12 },
    nowMs: FIXED_NOW,
  });
  const boundedSummary = boundedEngine.getSummary();
  assert.ok(boundedSummary.cs_mps !== null && Math.abs(boundedSummary.cs_mps - trueCs) < 0.01);
  assert.ok(
    boundedSummary.d_prime_m !== null &&
      boundedSummary.d_prime_m >= 120 &&
      boundedSummary.d_prime_m <= 300
  );
});

test('Regression: accepted Garmlink PRs (1K 197.74s, Mile 318.88s, 5K 1144.75s) + 8076m/1939s obey Recent PR Ceiling Rule', () => {
  const prs = normalizeGarmlinkPrs({
    snapshots: [
      {
        captured_on: '2026-12-20',
        data: [
          { typeId: 1, value: 197.74, status: 'ACCEPTED', activityType: 'running', activityStartDateTimeLocalFormatted: '2026-11-19T16:10:00' },
          { typeId: 2, value: 318.88, status: 'ACCEPTED', activityType: 'running', activityStartDateTimeLocalFormatted: '2026-11-19T16:10:00' },
          { typeId: 3, value: 1144.75, status: 'ACCEPTED', activityType: 'running', prStartTimeGmtFormatted: '2026-11-26T13:30:00' },
          { typeId: 4, value: 2100.0, status: 'REJECTED', activityType: 'running', activityStartDateTimeLocalFormatted: '2026-11-20T10:00:00' },
        ],
      },
    ],
  });

  // Only ACCEPTED running PRs survive (typeId 4 REJECTED must be filtered out)
  assert.equal(prs.length, 3);
  assert.deepEqual(
    prs.map((p) => p.label),
    ['1K', '1 Mile', '5K']
  );

  const engine = PredictionEngine.fromGarmlink({
    activities: [
      makeActivity({
        id: 'run-8076',
        name: 'Threshold 5 miler',
        date: '2026-12-19',
        distance_m: 8076,
        duration_s: 1939,
        avg_hr: 178,
        max_hr: 192,
      }),
    ],
    personalRecords: prs,
    vo2max: 53.6,
    volume4w: { avg_weekly_miles: 28, longest_run_miles: 9.5 },
    nowMs: FIXED_NOW,
  });

  const summary = engine.getSummary();
  assert.ok(summary.d_prime_m !== null && summary.d_prime_m >= 120 && summary.d_prime_m <= 300);

  const all = engine.predictAll();
  const byLabel = new Map(all.map((p) => [p.distance_label, p]));
  const p800 = byLabel.get('800m')!;
  const pMile = byLabel.get('Mile')!;
  const p5k = byLabel.get('5K')!;
  const p10k = byLabel.get('10K')!;

  assert.ok(pMile.time_s <= 319, `Mile was ${pMile.time_fmt} (${pMile.time_s}s)`);
  assert.ok(p800.time_s >= 120 && p800.time_s <= 148, `800m was ${p800.time_fmt} (${p800.time_s}s)`);
  assert.ok(p5k.time_s <= 1145, `5K was ${p5k.time_fmt} (${p5k.time_s}s)`);
  assert.ok(p10k.time_s <= 2460, `10K was ${p10k.time_fmt} (${p10k.time_s}s)`);

  for (let i = 1; i < all.length; i++) {
    assert.ok(
      all[i].pace_per_mile_s > all[i - 1].pace_per_mile_s,
      `Pace not monotonic: ${all[i - 1].distance_label}=${all[i - 1].pace_per_mile} vs ${all[i].distance_label}=${all[i].pace_per_mile}`
    );
  }
});

test('Regression: 350m rep + stale 3.42 m/s LT + 19:04 5K PR + 8.08km/32:19 yields physiological monotonic predictions', () => {
  const activities: WatchActivity[] = [
    // 350m track rep must be excluded (< 1000m and < 180s)
    makeActivity({
      id: 'rep-350',
      name: '350m track rep',
      date: '2026-12-18',
      distance_m: 350,
      duration_s: 57.7,
      avg_hr: 175,
      max_hr: 192,
    }),
    // Fast sustained 8.08 km run in 32:19 (1939s)
    makeActivity({
      id: 'run-808',
      name: '8.08 km progression',
      date: '2026-12-10',
      distance_m: 8080,
      duration_s: 1939,
      avg_hr: 176,
      max_hr: 191,
    }),
  ];

  const personalRecords = [
    {
      id: 'gm-pr-5k',
      label: '5K',
      distance_m: 5000,
      time_s: 19 * 60 + 4, // 19:04 (1144s, 4.37 m/s — faster than 3.42 m/s LT!)
      date: '2026-11-26',
      source: 'garmlink_pr',
    },
  ];

  const engine = PredictionEngine.fromGarmlink({
    activities,
    personalRecords,
    lactateThreshold: { speed_mps: 3.42, hr_bpm: 172, date: '2026-12-05' }, // dominated by 19:04 5K!
    vo2max: 53.6,
    volume4w: { avg_weekly_miles: 28, longest_run_miles: 9.5 },
    nowMs: FIXED_NOW,
  });

  const summary = engine.getSummary();
  assert.equal(summary.hasData, true);
  assert.equal(summary.lt_included, false);
  assert.equal(summary.anchors.some((a) => a.id === 'rep-350'), false);
  assert.equal(summary.vo2max, 53.6); // strictly Garmlink VO2max, never overwritten

  assert.equal(summary.cs_used, true);
  assert.ok(summary.d_prime_m !== null && summary.d_prime_m >= 120 && summary.d_prime_m <= 300);
  assert.ok(summary.cs_mps !== null && summary.cs_mps >= 5000 / 1144 - 0.001);

  const all = engine.predictAll();
  const byLabel = new Map(all.map((p) => [p.distance_label, p]));
  const p800 = byLabel.get('800m')!;
  const p5k = byLabel.get('5K')!;
  const p10k = byLabel.get('10K')!;

  // Realistic bounds (never 0:41.7 for 800m or 47:36 for 10K)
  assert.ok(p800.time_s >= 130 && p800.time_s <= 150, `800m was ${p800.time_fmt} (${p800.time_s}s)`);
  assert.ok(p800.time_s >= 100);
  assert.ok(p5k.time_s >= 18 * 60 + 30 && p5k.time_s <= 19 * 60 + 15, `5K was ${p5k.time_fmt}`);
  assert.ok(p10k.time_s >= 38 * 60 + 30 && p10k.time_s <= 40 * 60 + 30, `10K was ${p10k.time_fmt}`);

  const ratio10k5k = p10k.time_s / p5k.time_s;
  assert.ok(ratio10k5k >= 2.05 && ratio10k5k <= 2.20, `10K/5K ratio was ${ratio10k5k.toFixed(3)}`);

  // Strictly increasing pace per mile across 800m < Mile < 3200m < 5K < 10K < Half < Marathon
  for (let i = 1; i < all.length; i++) {
    assert.ok(
      all[i].pace_per_mile_s > all[i - 1].pace_per_mile_s,
      `Pace not monotonic: ${all[i - 1].distance_label}=${all[i - 1].pace_per_mile} vs ${all[i].distance_label}=${all[i].pace_per_mile}`
    );
  }
});

test('Dynamic Riegel exponent k scales inversely with 4-week mileage and clamps to [1.05, 1.11]', () => {
  assert.equal(computeRiegelExponent(0), 1.08);
  assert.equal(computeRiegelExponent(null), 1.08);
  assert.equal(computeRiegelExponent(NaN), 1.08);
  assert.equal(computeRiegelExponent(5), 1.11);
  assert.equal(computeRiegelExponent(10), 1.11);
  assert.equal(computeRiegelExponent(40), 1.08);
  assert.equal(computeRiegelExponent(70), 1.05);
  assert.equal(computeRiegelExponent(120), 1.05);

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

  // Slower LT (3.9 m/s < 5K 4.386 m/s) is dropped; faster fresh LT dominates slower shorter 5K via Pareto envelope; stale LT (>60d) excluded
  const dominatedLt = extractAnchorEfforts(
    activities,
    { speed_mps: 3.9, hr_bpm: 172, date: '2026-12-01' },
    { nowMs: FIXED_NOW }
  );
  assert.equal(dominatedLt.ltIncluded, false);
  assert.deepEqual(dominatedLt.anchors.map((a) => a.id), ['race']);

  const fresh = extractAnchorEfforts(
    activities,
    { speed_mps: 4.5, hr_bpm: 172, date: '2026-12-01' },
    { nowMs: FIXED_NOW }
  );
  assert.equal(fresh.ltIncluded, true);
  assert.deepEqual(fresh.anchors.map((a) => a.id), ['garmlink_lt_60m']);

  const stale = extractAnchorEfforts(
    activities,
    { speed_mps: 4.5, hr_bpm: 172, date: '2026-09-01' },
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
