import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGarmlinkActivityDetail } from './watchData';
import { applyWorkoutOverride, refineActivityDetailIntervals } from './intervalDetection';
import { analyzeRun } from './runAnalysis';
import type { WatchActivity } from './types';

test('Dec 19 continuous 5-mile run with 0.02 mi 5:38/mi kick stays continuous (no work reps)', () => {
  const actRaw = {
    activity: {
      activity_type: 'running',
      name: 'New Castle County Running',
      summary: {
        trainingEffectLabel: 'VO2MAX',
        aerobicTrainingEffect: 4.4,
        anaerobicTrainingEffect: 2.5,
        hasIntensityIntervals: false,
        duration: 1938.985,
      },
    },
    details: {
      splits: {
        lapDTOs: [
          { lapIndex: 1, distance: 1609.34, duration: 381.222, averageSpeed: 4.222, averageHR: 181, maxHR: 198, averageRunCadence: 164.7 },
          { lapIndex: 2, distance: 1609.34, duration: 375.584, averageSpeed: 4.285, averageHR: 199, maxHR: 201, averageRunCadence: 169.6 },
          { lapIndex: 3, distance: 1609.34, duration: 387.646, averageSpeed: 4.152, averageHR: 196, maxHR: 201, averageRunCadence: 170.6 },
          { lapIndex: 4, distance: 1609.34, duration: 392.26, averageSpeed: 4.103, averageHR: 193, maxHR: 196, averageRunCadence: 171.6 },
          { lapIndex: 5, distance: 1609.34, duration: 396.113, averageSpeed: 4.063, averageHR: 187, maxHR: 195, averageRunCadence: 169.8 },
          { lapIndex: 6, distance: 29.38, duration: 6.16, averageSpeed: 4.769, averageHR: 194, maxHR: 195, averageRunCadence: 177.5 },
        ],
      },
      typed_splits: {
        splits: [
          { type: 'RWD_RUN', distance: 7075.77, duration: 1699.573 },
          { type: 'INTERVAL_ACTIVE', distance: 8076.07, duration: 1938.985 },
          { type: 'RWD_RUN', distance: 991.7, duration: 235.616 },
        ],
      },
    },
  };

  const rawNorm = normalizeGarmlinkActivityDetail(actRaw, null, '25447409160');
  const refinedServer = refineActivityDetailIntervals(actRaw, rawNorm);
  const refinedClient = refineActivityDetailIntervals(null, rawNorm);

  for (const refined of [refinedServer, refinedClient]) {
    assert.equal(refined.intervals, null, 'Continuous 5-mile run must NOT have intervals');
    assert.equal(refined.splits.length, 6);
    for (const sp of refined.splits) {
      assert.equal(sp.split_role, 'lap', `Split ${sp.index} should be a regular lap`);
    }
  }

  const dec19Run: WatchActivity = {
    id: 'garmin-25447409160',
    name: 'New Castle County Running',
    date: '2026-12-19',
    activity_type: 'running',
    distance_m: 8076,
    duration_s: 1939,
    avg_hr: 191,
    max_hr: 201,
    elevation_gain_ft: 36,
    avg_cadence: 169,
    aerobic_te: 4.4,
    anaerobic_te: 2.5,
    source: 'garmlink_mcp',
    source_label: 'Garmlink MCP',
  };
  const debrief = analyzeRun(dec19Run, { intervals: refinedServer.intervals, teLabel: 'VO2MAX' });
  assert.notEqual(debrief.categoryLabel, 'Intervals / Speed Work');
  assert.notEqual(debrief.categoryLabel, 'Track Intervals');
  assert.doesNotMatch(debrief.headline, /fast reps/i);
});

test('Dec 17 track intervals (340m work, 50m standing rest, 260m work, 30m walk) keeps exact 2 work reps', () => {
  const actRaw = {
    activity: {
      activity_type: 'track_running',
      name: 'Smyrna Track Running',
      summary: { trainingEffectLabel: 'ANAEROBIC_CAPACITY', duration: 263.632 },
    },
    details: {
      splits: {
        lapDTOs: [
          { lapIndex: 1, distance: 340, duration: 54.948, averageSpeed: 6.244, averageHR: 81, maxHR: 93, averageRunCadence: 192.8 },
          { lapIndex: 2, distance: 50, duration: 134.183, averageSpeed: 0.384, averageHR: 115, maxHR: 148, averageRunCadence: 5.9 },
          { lapIndex: 3, distance: 260, duration: 48.233, averageSpeed: 5.438, averageHR: 166, maxHR: 188, averageRunCadence: 157.5 },
          { lapIndex: 4, distance: 30, duration: 26.268, averageSpeed: 5.438, averageHR: 184, maxHR: 188, averageRunCadence: 122.4 },
        ],
      },
      typed_splits: {
        splits: [{ type: 'INTERVAL_ACTIVE', lapIndexes: [1, 2, 3, 4] }],
      },
    },
  };

  const rawNorm = normalizeGarmlinkActivityDetail(actRaw, null, '25428419342');
  const refined = refineActivityDetailIntervals(actRaw, rawNorm);
  assert.ok(refined.intervals);
  assert.equal(refined.intervals!.work_count, 2);
  assert.equal(refined.intervals!.work_distance_m, 600);
  assert.equal(refined.splits[0].split_role, 'work');
  assert.equal(refined.splits[1].split_role, 'rest');
  assert.equal(refined.splits[2].split_role, 'work');
  assert.equal(refined.splits[3].split_role, 'rest');
});

test('Dec 14 continuous run with slow walk cooldown at end stays continuous (no rest between reps)', () => {
  const actRaw = {
    activity: {
      activity_type: 'running',
      name: 'Smyrna Running',
      summary: { trainingEffectLabel: 'TEMPO', duration: 1290.6 },
    },
    details: {
      splits: {
        lapDTOs: [
          { lapIndex: 1, distance: 1609.34, duration: 472.0, averageSpeed: 3.409, averageHR: 177, maxHR: 198, averageRunCadence: 161 },
          { lapIndex: 2, distance: 1609.34, duration: 517.6, averageSpeed: 3.109, averageHR: 183, maxHR: 189, averageRunCadence: 156 },
          { lapIndex: 3, distance: 397.22, duration: 301.0, averageSpeed: 1.32, averageHR: 131, maxHR: 163, averageRunCadence: 102.8 },
        ],
      },
      typed_splits: {
        splits: [{ type: 'INTERVAL_ACTIVE', distance: 3615.9, duration: 1290.6 }],
      },
    },
  };

  const rawNorm = normalizeGarmlinkActivityDetail(actRaw, null, '25396963606');
  const refined = refineActivityDetailIntervals(actRaw, rawNorm);
  assert.equal(refined.intervals, null);
  assert.ok(refined.splits.every((s) => s.split_role === 'lap'));
});

test('applyWorkoutOverride classifies 6x1000 w/ 200m float so fast 200s become float instead of work', () => {
  const splits = [
    { index: 1, label: '1', distance_m: 1000, distance_mi: 0.62, duration_s: 215, pace_s_per_mi: 346, pace_s_per_km: 215, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 180, max_hr: 188, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 184, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 2, label: '2', distance_m: 200, distance_mi: 0.12, duration_s: 52, pace_s_per_mi: 418, pace_s_per_km: 260, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 168, max_hr: 185, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 170, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 3, label: '3', distance_m: 1000, distance_mi: 0.62, duration_s: 214, pace_s_per_mi: 344, pace_s_per_km: 214, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 184, max_hr: 191, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 185, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 4, label: '4', distance_m: 200, distance_mi: 0.12, duration_s: 53, pace_s_per_mi: 426, pace_s_per_km: 265, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 170, max_hr: 188, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 168, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 5, label: '5', distance_m: 1000, distance_mi: 0.62, duration_s: 212, pace_s_per_mi: 341, pace_s_per_km: 212, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 186, max_hr: 193, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 186, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 6, label: '6', distance_m: 200, distance_mi: 0.12, duration_s: 51, pace_s_per_mi: 410, pace_s_per_km: 255, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 172, max_hr: 190, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 170, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 7, label: '7', distance_m: 1000, distance_mi: 0.62, duration_s: 213, pace_s_per_mi: 343, pace_s_per_km: 213, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 187, max_hr: 194, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 186, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 8, label: '8', distance_m: 200, distance_mi: 0.12, duration_s: 52, pace_s_per_mi: 418, pace_s_per_km: 260, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 173, max_hr: 191, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 169, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 9, label: '9', distance_m: 1000, distance_mi: 0.62, duration_s: 211, pace_s_per_mi: 340, pace_s_per_km: 211, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 189, max_hr: 196, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 187, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 10, label: '10', distance_m: 200, distance_mi: 0.12, duration_s: 52, pace_s_per_mi: 418, pace_s_per_km: 260, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 174, max_hr: 192, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 169, avg_power_w: null, start_lat: null, start_lng: null },
    { index: 11, label: '11', distance_m: 1000, distance_mi: 0.62, duration_s: 209, pace_s_per_mi: 336, pace_s_per_km: 209, gap_s_per_mi: null, gap_s_per_km: null, split_role: 'work' as const, avg_hr: 191, max_hr: 198, elev_gain_ft: 0, elev_loss_ft: 0, avg_cadence: 188, avg_power_w: null, start_lat: null, start_lng: null },
  ];

  const base = {
    activity_id: 'test-6x1000',
    summary: {} as any,
    splits,
    intervals: null,
    hr_zones: [],
    power_zones: [],
    weather: null,
    timeseries: [],
    routeTrack: [],
  };

  const out = applyWorkoutOverride(base, '6x1000 w/ 200m float');
  assert.ok(out.intervals);
  assert.equal(out.intervals.work_count, 6);
  assert.equal(out.intervals.work_distance_m, 6000);
  assert.equal(out.intervals.rest_count, 5);
  assert.equal(out.splits.filter((s) => s.split_role === 'recovery').length, 5);

  // Also test shorthand "6x10 200 float"
  const outShort = applyWorkoutOverride(base, '6x10 200 float');
  assert.ok(outShort.intervals);
  assert.equal(outShort.intervals.work_count, 6);
  assert.equal(outShort.intervals.rest_count, 5);

  // Also test manual flip of lap 11 from work -> recovery
  const outManual = applyWorkoutOverride(base, '6x1000 w/ 200m float', { 11: 'recovery' });
  assert.equal(outManual.intervals?.work_count, 5);

  // Also test continuous override clears intervals
  const outCont = applyWorkoutOverride(base, 'continuous');
  assert.equal(outCont.intervals, null);
  assert.ok(outCont.splits.every((s) => s.split_role === 'lap'));
});

test('Dec 21 speed session (3x30m + 5x100m) keeps all 8 fast reps despite standing-start cadence lag', () => {
  const mk = (index: number, distance_m: number, duration_s: number, paceMi: number, avg_cadence: number | null) => ({
    index,
    label: String(index),
    distance_m,
    distance_mi: Number((distance_m / 1609.344).toFixed(2)),
    duration_s,
    pace_s_per_mi: paceMi,
    pace_s_per_km: Number((paceMi / 1.609344).toFixed(1)),
    gap_s_per_mi: null,
    gap_s_per_km: null,
    split_role: 'lap' as const,
    avg_hr: 155,
    max_hr: 170,
    elev_gain_ft: 0,
    elev_loss_ft: 0,
    avg_cadence,
    avg_power_w: null,
    start_lat: null,
    start_lng: null,
  });

  const detail = {
    activity_id: 'dec-21-speed',
    summary: {} as any,
    splits: [
      mk(1, 30, 5, 276, null),
      mk(2, 100, 107, 1692, 26),
      mk(3, 30, 6, 313, null),
      mk(4, 100, 122, 2048, 28),
      mk(5, 30, 6, 303, null),
      mk(6, 140, 198, 2270, 40),
      mk(7, 100, 16, 261, 60),
      mk(8, 170, 68, 644, 92),
      mk(9, 100, 17, 276, 116),
      mk(10, 180, 111, 1008, 64),
      mk(11, 90, 16, 274, 150),
      mk(12, 190, 80, 688, 94),
      mk(13, 100, 17, 283, 106),
      mk(14, 190, 88, 751, 82),
      mk(15, 100, 17, 270, 120),
      mk(16, 30, 61, 3285, 18),
    ],
    intervals: null,
    hr_zones: [],
    power_zones: [],
    weather: null,
    timeseries: [],
    routeTrack: [],
  };

  const out = refineActivityDetailIntervals(null, detail);
  assert.ok(out.intervals);
  assert.equal(out.intervals.work_count, 8);
  assert.deepEqual(
    out.splits.filter((s) => s.split_role === 'work').map((s) => s.index),
    [1, 3, 5, 7, 9, 11, 13, 15]
  );
  assert.deepEqual(
    out.splits.filter((s) => s.split_role === 'rest').map((s) => s.index),
    [2, 4, 6, 8, 10, 12, 14, 16]
  );
});
