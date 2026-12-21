import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGarmlinkActivityDetail } from './watchData';
import { refineActivityDetailIntervals } from './intervalDetection';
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
