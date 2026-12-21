import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeRun, formatTrainingEffectLabel } from './runAnalysis';
import { DEFAULT_GARMLINK_ACTIVITIES, DEFAULT_GARMLINK_HEALTH } from './seedData';
import type { WatchActivity } from './types';

test('analyzeRun returns all four coaching sections for a race effort', () => {
  const race = DEFAULT_GARMLINK_ACTIVITIES.find((a) => a.id === 'garmin-25152738732')!;
  const d = analyzeRun(race, { health: DEFAULT_GARMLINK_HEALTH, allActivities: DEFAULT_GARMLINK_ACTIVITIES });
  assert.equal(d.category, 'race');
  assert.ok(d.well.length >= 1, 'must explain what went well');
  assert.ok(d.bad.length >= 1, 'must explain what could be better');
  assert.ok(d.fixes.length >= 1, 'must explain how to fix it');
  assert.ok(d.helped.length >= 1, 'must explain what it helped');
  assert.ok(d.score >= 48 && d.score <= 96);
  assert.ok(d.coachPrompt.includes(race.name));
});

test('analyzeRun flags low cadence walk/run breaks and missing HR honestly', () => {
  const walkRun: WatchActivity = {
    id: 'test-walk',
    name: 'Test Walk Run',
    date: '2026-12-01',
    activity_type: 'running',
    distance_m: 3100,
    duration_s: 1800,
    avg_hr: null,
    max_hr: null,
    elevation_gain_ft: 20,
    avg_cadence: 82,
    source: 'file_import',
    source_label: 'GPX',
  };
  const d = analyzeRun(walkRun);
  assert.equal(d.estStrideM, null, 'must not estimate stride on low-cadence walk');
  assert.ok(d.bad.some((b) => /heart-rate/i.test(b.title)));
  assert.ok(d.bad.some((b) => /cadence|pauses|walking/i.test(b.title)));
  assert.ok(d.fixes.length >= 2);
});

test('analyzeRun highlights high-HR easy pace drift with concrete HR target', () => {
  const drifted = DEFAULT_GARMLINK_ACTIVITIES.find((a) => a.id === 'garmin-25163609781')!;
  const d = analyzeRun(drifted, { health: DEFAULT_GARMLINK_HEALTH, allActivities: DEFAULT_GARMLINK_ACTIVITIES });
  assert.equal(d.pctMaxHr != null, true);
  assert.ok(d.bad.some((b) => /heart rate|cardiac|hrv/i.test(b.title)));
  assert.ok(d.fixes.length >= 1);
  assert.ok(d.helped.length >= 1);
});

test('analyzeRun handles short clips cleanly without inflating volume', () => {
  const shortClip: WatchActivity = {
    id: 'test-short',
    name: 'Strides',
    date: '2026-12-02',
    activity_type: 'running',
    distance_m: 300,
    duration_s: 55,
    avg_hr: 175,
    max_hr: 192,
    elevation_gain_ft: 0,
    avg_cadence: 185,
    source: 'garmlink_mcp',
    source_label: 'Garmlink MCP',
  };
  const d = analyzeRun(shortClip);
  assert.equal(d.category, 'short');
  assert.equal(d.filterGroup, 'short');
  assert.ok(d.helped.some((h) => /turnover|mechanics|neuromuscular/i.test(h.system)));
});

test('analyzeRun classifies track interval workouts as Track Intervals (hard) instead of Easy Aerobic', () => {
  const dec15Track: WatchActivity = {
    id: 'garmin-25407941620',
    name: 'Smyrna Track Running',
    date: '2026-12-15',
    activity_type: 'track_running',
    distance_m: 7360,
    duration_s: 3020,
    avg_hr: 169,
    max_hr: 198,
    elevation_gain_ft: 0,
    avg_cadence: 127,
    source: 'garmlink_mcp',
    source_label: 'Garmlink MCP',
  };
  const d = analyzeRun(dec15Track, {
    intervals: {
      work_count: 12,
      work_distance_m: 5120,
      work_duration_s: 1063,
      work_pace_s_per_km: 207.6,
      work_pace_s_per_mi: 334.1,
      fastest_rep_pace_s_per_km: 172,
    },
    teLabel: 'ANAEROBIC_CAPACITY',
  });
  assert.equal(d.category, 'speed');
  assert.equal(d.categoryLabel, 'Track Intervals');
  assert.equal(d.filterGroup, 'hard');
  assert.match(d.headline, /12 fast reps/i);
  assert.match(d.headline, /\/mi/);
  assert.match(d.headline, /5,120 m/);
  assert.equal(formatTrainingEffectLabel('ANAEROBIC_CAPACITY'), 'Anaerobic Capacity');
  assert.equal(formatTrainingEffectLabel('VO2_MAX'), 'VO2 Max');
});

test('analyzeRun labels slow short track jogs as Warmup / Cooldown instead of Speed Rep / Strides', () => {
  const warmupClip: WatchActivity = {
    id: 'garmin-25428418753',
    name: 'Smyrna Track Running',
    date: '2026-12-17',
    activity_type: 'track_running',
    distance_m: 360,
    duration_s: 104,
    avg_hr: 148,
    max_hr: 186,
    elevation_gain_ft: 0,
    avg_cadence: 157,
    source: 'garmlink_mcp',
    source_label: 'Garmlink MCP',
  };
  const fastRep: WatchActivity = {
    ...warmupClip,
    id: 'garmin-25428419982',
    distance_m: 350,
    duration_s: 58,
  };
  assert.equal(analyzeRun(warmupClip).categoryLabel, 'Warmup / Cooldown');
  assert.equal(analyzeRun(fastRep).categoryLabel, 'Speed Rep / Strides');
});
