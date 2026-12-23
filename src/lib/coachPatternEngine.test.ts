import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeCoachPatterns,
  assessTodayReadiness,
  buildDeterministicSoloWorkout,
  getSeasonInfoForDate,
  groupActivitiesIntoPracticeDays,
} from './coachPatternEngine';
import type { HealthSnapshot, WatchActivity } from './types';

function mkRun(overrides: Partial<WatchActivity> & { id: string; date: string }): WatchActivity {
  return {
    name: 'Smyrna Running',
    activity_type: 'running',
    distance_m: 6437, // 4.0 mi
    duration_s: 1920, // 8:00/mi
    avg_hr: 148,
    max_hr: 162,
    elevation_gain_ft: 80,
    avg_cadence: 174,
    aerobic_te: 2.8,
    anaerobic_te: 0.2,
    source: 'garmin_direct',
    source_label: 'Garmin Direct',
    ...overrides,
  };
}

test('getSeasonInfoForDate follows Aug 1 - Nov 14 XC and Nov 16 - Summer Track calendar', () => {
  assert.equal(getSeasonInfoForDate('2026-08-01').id, 'xc');
  assert.equal(getSeasonInfoForDate('2026-10-15').id, 'xc');
  assert.equal(getSeasonInfoForDate('2026-11-14').id, 'xc');
  assert.equal(getSeasonInfoForDate('2026-11-16').id, 'track');
  assert.equal(getSeasonInfoForDate('2026-12-23').id, 'track');
  assert.equal(getSeasonInfoForDate('2027-04-10').id, 'track');
  assert.equal(getSeasonInfoForDate('2027-07-05').id, 'summer_base');
});

test('groupActivitiesIntoPracticeDays merges same-day track workout + shakeout and picks up workout notes', () => {
  const activities: WatchActivity[] = [
    mkRun({
      id: 'garmin-101',
      date: '2026-12-22',
      name: 'Smyrna Track Running',
      activity_type: 'track_running',
      distance_m: 8310,
      duration_s: 2778,
      avg_hr: 167,
      aerobic_te: 3.6,
      anaerobic_te: 3.1,
    }),
    mkRun({
      id: 'garmin-102',
      date: '2026-12-22',
      name: 'Smyrna Track Running',
      activity_type: 'track_running',
      distance_m: 810,
      duration_s: 298,
      avg_hr: 154,
      aerobic_te: 0.9,
      anaerobic_te: 0.0,
    }),
  ];

  const days = groupActivitiesIntoPracticeDays(activities, {
    'garmin-101': { note: '6x600 w/ 200m float' },
  });

  assert.equal(days.length, 1);
  assert.equal(days[0].sessionCount, 2);
  assert.equal(days[0].archetype, 'intervals');
  assert.equal(days[0].isHard, true);
  assert.equal(days[0].workoutNotes[0], '6x600 w/ 200m float');
  assert.ok(days[0].totalDistanceMi > 5.5);
});

test('analyzeCoachPatterns learns Mon speed + Tue/Thu track intervals + float recoveries', () => {
  const activities: WatchActivity[] = [
    // Week 1
    mkRun({ id: 'a1', date: '2026-12-07', name: 'Smyrna Track Running', activity_type: 'track_running', distance_m: 1900, duration_s: 1100, aerobic_te: 2.1, anaerobic_te: 2.5 }), // Mon speed
    mkRun({ id: 'a2', date: '2026-12-08', name: 'Smyrna Track Running', activity_type: 'track_running', distance_m: 7200, duration_s: 2400, aerobic_te: 3.7, anaerobic_te: 2.8 }), // Tue intervals
    mkRun({ id: 'a3', date: '2026-12-09', distance_m: 6600, duration_s: 1950, aerobic_te: 2.7, anaerobic_te: 0.1 }), // Wed easy
    mkRun({ id: 'a4', date: '2026-12-10', name: 'Smyrna Track Running', activity_type: 'track_running', distance_m: 7000, duration_s: 2350, aerobic_te: 3.5, anaerobic_te: 2.6 }), // Thu intervals
    mkRun({ id: 'a5', date: '2026-12-11', distance_m: 6400, duration_s: 1900, aerobic_te: 2.6, anaerobic_te: 0.0 }), // Fri easy
    // Week 2
    mkRun({ id: 'b1', date: '2026-12-14', name: 'Smyrna Track Running', activity_type: 'track_running', distance_m: 2000, duration_s: 1150, aerobic_te: 2.0, anaerobic_te: 2.4 }), // Mon speed
    mkRun({ id: 'b2', date: '2026-12-15', name: 'Smyrna Track Running', activity_type: 'track_running', distance_m: 8100, duration_s: 2700, aerobic_te: 3.8, anaerobic_te: 3.0 }), // Tue intervals
    mkRun({ id: 'b3', date: '2026-12-16', distance_m: 6500, duration_s: 1940, aerobic_te: 2.7, anaerobic_te: 0.1 }), // Wed easy
    mkRun({ id: 'b4', date: '2026-12-21', name: 'Smyrna Track Running', activity_type: 'track_running', distance_m: 1950, duration_s: 1120, aerobic_te: 2.1, anaerobic_te: 2.5 }), // Mon speed
    mkRun({ id: 'b5', date: '2026-12-22', name: 'Smyrna Track Running', activity_type: 'track_running', distance_m: 8310, duration_s: 2778, aerobic_te: 3.7, anaerobic_te: 3.1 }), // Tue intervals
  ];

  const profile = analyzeCoachPatterns(activities, '2026-12-23', {
    workoutOverrides: { b5: { note: '6x600 w/ 200m float' } },
  });

  assert.equal(profile.season.id, 'track');
  assert.equal(profile.usesFloatRecoveries, true);
  const mon = profile.weekdayPatterns.find((w) => w.weekday === 'Mon');
  const tue = profile.weekdayPatterns.find((w) => w.weekday === 'Tue');
  const wed = profile.weekdayPatterns.find((w) => w.weekday === 'Wed');
  assert.equal(mon?.dominantArchetype, 'speed');
  assert.equal(tue?.dominantArchetype, 'intervals');
  assert.equal(wed?.dominantArchetype, 'easy');
  assert.equal(profile.signatureWorkouts[0]?.note, '6x600 w/ 200m float');
});

test('assessTodayReadiness dials back under high ACWR + low HRV and handles pre-meet shakeout', () => {
  const activities: WatchActivity[] = [
    mkRun({ id: 't1', date: '2026-12-22', name: 'Smyrna Track Running', activity_type: 'track_running', distance_m: 8310, duration_s: 2778, aerobic_te: 3.8, anaerobic_te: 3.1 }),
  ];
  const profile = analyzeCoachPatterns(activities, '2026-12-23');

  const fatiguedHealth: HealthSnapshot = {
    date: '2026-12-23',
    vo2max: 54.9,
    hrv_last_night: 40,
    hrv_weekly_avg: 52,
    hrv_status: 'LOW',
    hrv_baseline_low: 45,
    hrv_baseline_high: 73,
    sleep_score: 64,
    sleep_hours: 6.0,
    body_battery: 35,
    resting_hr: 63,
    resting_hr_avg_7d: 58,
    stress_avg: 32,
    load_anaerobic: 220,
    load_aerobic_low: 120,
    load_aerobic_high: 380,
    acwr_ratio: 1.56,
    acwr_status: 'HIGH',
    consecutive_run_days: 4,
    source: 'garmin_direct',
    synced_at: '2026-12-23T06:00:00Z',
  };

  const decision = assessTodayReadiness({
    todayDate: '2026-12-23',
    profile,
    health: fatiguedHealth,
  });

  assert.equal(decision.readinessTier, 'recover');
  assert.equal(decision.recommendedIntent, 'recovery');
  const workout = buildDeterministicSoloWorkout({
    todayDate: '2026-12-23',
    profile,
    decision,
    health: fatiguedHealth,
  });
  assert.equal(workout.workout_type, 'recovery');
  assert.ok(workout.main_set.length >= 1);

  const preMeet = assessTodayReadiness({
    todayDate: '2026-12-24',
    profile,
    health: { ...fatiguedHealth, acwr_ratio: 1.1, hrv_last_night: 58, hrv_status: 'BALANCED' },
    daysToMeet: 1,
  });
  assert.equal(preMeet.recommendedIntent, 'pre_meet_shakeout');
});
