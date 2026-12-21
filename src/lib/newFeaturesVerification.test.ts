import test from 'node:test';
import assert from 'node:assert/strict';
import {
  enforceRecoveryGate,
  generateTrainingPlan,
  shouldEnforceRecoveryGate,
} from './trainingPlans';
import type { HealthSnapshot, TrainingZones } from './types';

const MOCK_ZONES: TrainingZones = {
  easy: { pace_s: 480, label: '7:45–8:15/mi' },
  marathon: { pace_s: 430, label: '7:05–7:20/mi' },
  threshold: { pace_s: 390, label: '6:25–6:35/mi' },
  interval: { pace_s: 360, label: '5:55–6:05/mi' },
  repetition: { pace_s: 325, label: '5:20–5:30/mi' },
  rep_400m: '79–81s',
  recovery: { pace_s: 510, label: '8:25–8:45/mi' },
};

test('1. Hard Recovery Gate enforces Rest Day (0 mi) on suppressed HRV or poor sleep', () => {
  const lowHrvHealth: HealthSnapshot = {
    date: '2026-11-23',
    vo2max: 54.6,
    resting_hr: 52,
    body_battery: 45,
    sleep_score: 54,
    sleep_hours: 5.1,
    stress_avg: 35,
    hrv_last_night: 32,
    hrv_weekly_avg: 58,
    hrv_baseline_low: 48,
    hrv_baseline_high: 73,
    hrv_status: 'LOW',
    load_aerobic_low: 600,
    load_aerobic_high: 1200,
    load_anaerobic: 400,
    acwr_ratio: 1.1,
    consecutive_run_days: 2,
    source: 'garmlink_mcp',
    synced_at: new Date().toISOString(),
  };

  assert.equal(shouldEnforceRecoveryGate(lowHrvHealth), true);

  // Generate track_mid plan
  const plan = generateTrainingPlan('track_mid', MOCK_ZONES, null);
  const gated = enforceRecoveryGate(plan, lowHrvHealth, 'Monday');

  const mondayWorkout = gated.schedule.find((w) => w.day === 'Monday');
  assert.ok(mondayWorkout, 'Monday workout must exist');
  assert.equal(mondayWorkout.workout_type, 'recovery');
  assert.equal(mondayWorkout.distance_miles, 3.0);
  assert.ok(mondayWorkout.name.includes('Recovery') || mondayWorkout.name.includes('HRV Adaptive'));
  assert.ok(mondayWorkout.description.includes('conversational aerobic running') || mondayWorkout.description.includes('Promotes active blood flow'));

  // Test when health is optimal (HRV 62 in 48-73 baseline, sleep 8h)
  const goodHealth: HealthSnapshot = {
    ...lowHrvHealth,
    hrv_last_night: 62,
    hrv_status: 'BALANCED',
    sleep_score: 88,
    sleep_hours: 8.0,
  };
  assert.equal(shouldEnforceRecoveryGate(goodHealth), false);
});
