import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PredictionEngine,
  computeVo2ScaleFactor,
  extractAnchorEfforts,
  formatTime,
} from './predictionEngine';
import {
  buildVo2MaxHistory,
  extractVo2MaxFromTrainingStatus,
  normalizeGarmlinkHealth,
  normalizeGarmlinkPrs,
} from './watchData';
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

test('Skips null newest training_status row to read vo2MaxValue 55 (54.6) and builds dated history', () => {
  const trainingRaw = [
    {
      calendarDate: '2026-12-20',
      data: {
        mostRecentVO2Max: {
          generic: { vo2MaxValue: null, vo2MaxPreciseValue: null, sport: 'RUNNING' },
        },
      },
    },
    {
      calendarDate: '2026-12-19',
      data: {
        mostRecentVO2Max: {
          generic: {
            vo2MaxValue: 55,
            vo2MaxPreciseValue: 54.6,
            calendarDate: '2026-12-18',
            sport: 'RUNNING',
          },
        },
      },
    },
    {
      calendarDate: '2026-11-18',
      data: {
        mostRecentVO2Max: {
          generic: {
            vo2MaxValue: 52,
            vo2MaxPreciseValue: 52.0,
            calendarDate: '2026-11-18',
            sport: 'RUNNING',
          },
        },
      },
    },
  ];

  const latest = extractVo2MaxFromTrainingStatus(trainingRaw);
  assert.ok(latest !== null);
  assert.equal(latest.value, 55);
  assert.equal(latest.precise, 54.6);
  assert.equal(latest.date, '2026-12-18');
  assert.equal(latest.source, 'training_status');

  const health = normalizeGarmlinkHealth({ trainingRaw }, [], '2026-12-20');
  assert.ok(health !== null);
  assert.equal(health.vo2max, 54.6);
  assert.equal(health.vo2max_display, 55);
  assert.equal(health.vo2max_precise, 54.6);
  assert.ok(health.vo2max_history && health.vo2max_history.length === 2);

  const hist = buildVo2MaxHistory({ trainingRaw });
  assert.equal(hist.length, 2);
  assert.equal(hist[0].date, '2026-12-18');
  assert.equal(hist[1].date, '2026-11-18');
});

test('Dampened VO2max scaling on Nov 19 Mile (318.88s @ 51.7) & Nov 21 5K (1144.75s @ 51.7) -> 54.6 and isTheoretical flags', () => {
  assert.equal(computeVo2ScaleFactor(9, 54.6), 1);
  assert.equal(computeVo2ScaleFactor(51.7, 10), 1);
  assert.equal(computeVo2ScaleFactor(null, 54.6), 1);

  const expectedScale = Math.pow((51.7 - 3.5) / (54.6 - 3.5), 0.65);
  assert.ok(Math.abs(computeVo2ScaleFactor(51.7, 54.6) - expectedScale) < 1e-6);

  const prs = normalizeGarmlinkPrs({
    snapshots: [
      {
        captured_on: '2026-12-20',
        data: [
          {
            typeId: 2,
            value: 318.88,
            status: 'ACCEPTED',
            activityType: 'running',
            activityStartDateTimeLocalFormatted: '2026-11-19T16:10:00',
          },
          {
            typeId: 3,
            value: 1144.75,
            status: 'ACCEPTED',
            activityType: 'running',
            activityStartDateTimeLocalFormatted: '2026-11-21T09:00:00',
          },
        ],
      },
    ],
  });

  const vo2maxHistory = [
    { value: 55, precise: 54.6, date: '2026-12-19', source: 'training_status' as const },
    { value: 52, precise: 51.7, date: '2026-11-18', source: 'training_status' as const },
  ];

  const engine = PredictionEngine.fromGarmlink({
    activities: [
      makeActivity({
        id: 'long-5mi',
        name: 'Easy 5 mile run',
        date: '2026-12-15',
        distance_m: 8076,
        duration_s: 2450,
        avg_hr: 142,
      }),
    ],
    personalRecords: prs,
    vo2max: 54.6,
    vo2maxDisplay: 55,
    vo2maxPrecise: 54.6,
    vo2maxHistory,
    volume4w: { avg_weekly_miles: 12, longest_run_miles: 5.02 },
    nowMs: FIXED_NOW,
  });

  const summary = engine.getSummary();
  assert.equal(summary.hasData, true);
  assert.equal(summary.vo2max_display, 55);
  assert.equal(summary.vo2max_precise, 54.6);
  assert.equal(summary.longest_recent_run_m, 8076);
  assert.equal(summary.anchors.length, 2);
  assert.equal(summary.anchors[0].vo2_at_anchor, 51.7);
  assert.ok(Math.abs(summary.anchors[0].raw_time_s - 318.88) < 0.01);
  assert.ok(Math.abs(summary.anchors[0].adjusted_time_s - 318.88 * expectedScale) < 0.05);

  const all = engine.predictAll();
  const byLabel = new Map(all.map((p) => [p.distance_label, p]));
  const pMile = byLabel.get('1600m')!;
  const p5k = byLabel.get('5K')!;

  // Mile ~5:05–5:12 (305–312s), 5K ~18:15–18:40 (1095–1120s)
  assert.ok(pMile.time_s >= 302 && pMile.time_s <= 311, `1600m was ${pMile.time_fmt} (${pMile.time_s}s)`);
  assert.ok(p5k.time_s >= 1095 && p5k.time_s <= 1120, `5K was ${p5k.time_fmt} (${p5k.time_s}s)`);

  // With longestRecentRunM = 8076 (5 mi): 800m–10K trained (false), Half & Marathon theoretical (true)
  assert.equal(byLabel.get('800m')!.isTheoretical, false);
  assert.equal(byLabel.get('1600m')!.isTheoretical, false);
  assert.equal(byLabel.get('3200m')!.isTheoretical, false);
  assert.equal(byLabel.get('5K')!.isTheoretical, false);
  assert.equal(byLabel.get('10K')!.isTheoretical, false);
  assert.equal(byLabel.get('Half Marathon')!.isTheoretical, true);
  assert.equal(byLabel.get('Marathon')!.isTheoretical, true);

  for (let i = 1; i < all.length; i++) {
    assert.ok(
      all[i].pace_per_mile_s > all[i - 1].pace_per_mile_s,
      `Pace not monotonic: ${all[i - 1].distance_label}=${all[i - 1].pace_per_mile} vs ${all[i].distance_label}=${all[i].pace_per_mile}`
    );
  }
});

test('Pareto envelope drops dominated anchors, easy runs, WU/CD, walks, non-running sports, and short reps', () => {
  const activities: WatchActivity[] = [
    makeActivity({ id: 'rep', name: '350m track rep', distance_m: 350, duration_s: 57.7, avg_hr: 175 }),
    makeActivity({ id: 'easy', name: 'Easy morning run', distance_m: 8000, duration_s: 2600, avg_hr: 138 }),
    makeActivity({ id: 'wu', name: 'Track WU', distance_m: 2000, duration_s: 600, avg_hr: 140 }),
    makeActivity({ id: 'cd', name: 'Cool Down', distance_m: 1600, duration_s: 520, avg_hr: 132 }),
    makeActivity({ id: 'walk', name: 'Dog walk', activity_type: 'walking', distance_m: 3000, duration_s: 1800, avg_hr: 95 }),
    makeActivity({ id: 'bike', name: 'Threshold ride', activity_type: 'cycling', distance_m: 30000, duration_s: 3600, avg_hr: 170 }),
    makeActivity({ id: 'slow-1k', name: '1K effort', distance_m: 1000, duration_s: 300, avg_hr: 175 }),
    makeActivity({ id: 'fast-5k', name: '5K Race', date: '2026-12-10', distance_m: 5000, duration_s: 1140, avg_hr: 182, max_hr: 194 }),
  ];

  const anchors = extractAnchorEfforts(activities, { nowMs: FIXED_NOW });
  assert.deepEqual(
    anchors.map((a) => a.id),
    ['fast-5k']
  );

  // Single anchor falls back to b = 1.06
  const singleEngine = PredictionEngine.fromGarmlink({
    activities: [activities[activities.length - 1]],
    nowMs: FIXED_NOW,
  });
  assert.equal(singleEngine.getSummary().single_anchor_fallback, true);
  assert.equal(singleEngine.getSummary().slope_b, 1.06);
});

test('Empty or unsynced state returns honest empty predictions with no fabricated fallbacks', () => {
  const emptyEngine = PredictionEngine.fromGarmlink({
    activities: [],
    personalRecords: [],
    vo2max: null,
    volume4w: null,
    garminPredictions: { time_5k_s: 1140, time_10k_s: 2400 },
    nowMs: FIXED_NOW,
  });

  const summary = emptyEngine.getSummary();
  assert.equal(summary.hasData, false);
  assert.equal(summary.anchors.length, 0);
  assert.equal(summary.slope_b, null);
  assert.equal(emptyEngine.predict('5K').time_s, 0);
  assert.equal(emptyEngine.predict('5K').time_fmt, '—');
  assert.equal(emptyEngine.predict('Marathon').pace_per_mile, '—');
  assert.equal(formatTime(318.88), '5:18.9');
});

test('Half Marathon is marked isTheoretical when weekly volume < 20 mi/wk even if 2x longest run >= 13.1 mi', () => {
  const sevenMiM = 7 * 1609.344;
  const lowVol = PredictionEngine.fromGarmlink({
    activities: [
      makeActivity({
        id: 'hm-check-run',
        name: 'Steady 7 mi',
        date: '2026-12-15',
        distance_m: sevenMiM,
        duration_s: 3150,
        avg_hr: 162,
      }),
    ],
    volume4w: { avg_weekly_miles: 12.8, longest_run_miles: 7 },
    nowMs: FIXED_NOW,
  });
  const lowByLabel = new Map(lowVol.predictAll().map((p) => [p.distance_label, p]));
  assert.equal(lowByLabel.get('10K')!.isTheoretical, false);
  assert.equal(lowByLabel.get('Half Marathon')!.isTheoretical, true);
  assert.equal(lowByLabel.get('Marathon')!.isTheoretical, true);

  const modVol = PredictionEngine.fromGarmlink({
    activities: [
      makeActivity({
        id: 'hm-check-run-2',
        name: 'Steady 7 mi',
        date: '2026-12-15',
        distance_m: sevenMiM,
        duration_s: 3150,
        avg_hr: 162,
      }),
    ],
    volume4w: { avg_weekly_miles: 25, longest_run_miles: 7 },
    nowMs: FIXED_NOW,
  });
  const modByLabel = new Map(modVol.predictAll().map((p) => [p.distance_label, p]));
  assert.equal(modByLabel.get('Half Marathon')!.isTheoretical, false);
  assert.equal(modByLabel.get('Marathon')!.isTheoretical, true);
});
