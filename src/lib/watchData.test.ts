import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGarminWorkoutJson,
  buildGarminWorkoutTcx,
  computeGearRemainingMiles,
  computeVolumeFromActivities,
  degreesToCompass,
  describeWmoWeather,
  extractGpxDownloadUrl,
  isUnknownGearLabel,
  normalizeGarmlinkActivities,
  normalizeGarmlinkActivityDetail,
  normalizeGarminExtras,
  normalizeGarmlinkGear,
  normalizeGarmlinkHealth,
  normalizeGarmlinkPrs,
  parseGpxRouteTrack,
  parseWatchActivityFile,
} from './watchData';

test('normalizeGarmlinkActivities parses MCP text JSON tool payloads cleanly', () => {
  const mcpResult = {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          activities: [
            {
              activityId: 987654,
              activityName: 'Dover Running',
              activityType: { typeKey: 'running' },
              startTimeLocal: '2026-11-21 08:15:00',
              distance: 8046.7,
              duration: 2410,
              averageHR: 141,
              maxHR: 150,
              elevationGain: 32,
              averageRunningCadenceInStepsPerMinute: 176,
            },
          ],
        }),
      },
    ],
  };

  const acts = normalizeGarmlinkActivities(mcpResult);
  assert.equal(acts.length, 1);
  assert.equal(acts[0].name, 'Dover Running');
  assert.equal(acts[0].date, '2026-11-21');
  assert.equal(acts[0].avg_hr, 141);
  assert.equal(acts[0].elevation_gain_ft, 105);
  assert.equal(acts[0].source, 'garmlink_mcp');
});

test('normalizeGarmlinkHealth extracts real HRV, sleep, Body Battery, VO2max, and load from MCP payloads', () => {
  const health = normalizeGarmlinkHealth({
    hrv: {
      content: [{ type: 'text', text: JSON.stringify({ lastNightAvg: 61, weeklyAvg: 57, status: 'BALANCED', balancedLow: 48, balancedUpper: 74 }) }],
    },
    sleep: {
      content: [{ type: 'text', text: JSON.stringify({ sleepScore: 84, sleepTimeSeconds: 28080 }) }],
    },
    daily: {
      content: [{ type: 'text', text: JSON.stringify({ bodyBatteryMostRecentValue: 79, restingHeartRate: 53, vo2MaxPreciseValue: 54.6 }) }],
    },
  });

  assert.ok(health);
  assert.equal(health.hrv_last_night, 61);
  assert.equal(health.sleep_score, 84);
  assert.equal(health.sleep_hours, 7.8);
  assert.equal(health.body_battery, 79);
  assert.equal(health.resting_hr, 53);
  assert.equal(health.vo2max, 54.6);
  assert.equal(health.source, 'garmlink_mcp');
});

test('normalizeGarmlinkHealth returns null when no real watch metrics exist', () => {
  assert.equal(normalizeGarmlinkHealth({}), null);
  assert.equal(normalizeGarmlinkHealth({ empty: { content: [{ type: 'text', text: '{}' }] } }), null);
});

test('normalizeGarmlinkPrs maps Garmin PR typeIds into RaceKit efforts', () => {
  const prs = normalizeGarmlinkPrs({
    content: [
      {
        type: 'text',
        text: JSON.stringify([
          { typeId: 2, value: 318.88, prStartTimeGmtFormatted: '2026-10-28T10:00:00Z' },
          { typeId: 3, value: 1144.75, prStartTimeGmtFormatted: '2026-11-09T09:00:00Z' },
        ]),
      },
    ],
  });
  assert.equal(prs.length, 2);
  assert.equal(prs[0].label, '1 Mile');
  assert.equal(prs[1].label, '5K');
  assert.equal(prs[1].time_s, 1144.75);
});

test('computeVolumeFromActivities calculates real longest run and weekly mileage', () => {
  const today = new Date().toISOString().slice(0, 10);
  const vol = computeVolumeFromActivities([
    {
      id: 'a1',
      name: 'Long Run',
      date: today,
      activity_type: 'running',
      distance_m: 16093.44,
      duration_s: 4800,
      avg_hr: 150,
      max_hr: 168,
      elevation_gain_ft: 200,
      avg_cadence: 174,
      source: 'garmlink_mcp',
      source_label: 'Garmlink MCP',
    },
    {
      id: 'a2',
      name: 'Easy Run',
      date: today,
      activity_type: 'running',
      distance_m: 8046.72,
      duration_s: 2400,
      avg_hr: 140,
      max_hr: 148,
      elevation_gain_ft: 50,
      avg_cadence: 175,
      source: 'garmlink_mcp',
      source_label: 'Garmlink MCP',
    },
  ]);
  assert.ok(vol);
  assert.equal(vol.longest_run_miles, 10);
  assert.equal(vol.avg_weekly_miles, 15);
});

test('parseWatchActivityFile parses GPX trackpoints with HR & elevation', () => {
  const sampleGpx = `<?xml version="1.0"?>
  <gpx><trk><name>Glasgow Park Loop</name><trkseg>
    <trkpt lat="39.6079" lon="-75.7369"><ele>20</ele><time>2026-11-22T12:00:00Z</time><extensions><gpxtpx:hr>140</gpxtpx:hr></extensions></trkpt>
    <trkpt lat="39.6124" lon="-75.7369"><ele>26</ele><time>2026-11-22T12:02:30Z</time><extensions><gpxtpx:hr>146</gpxtpx:hr></extensions></trkpt>
  </trkseg></trk></gpx>`;
  const act = parseWatchActivityFile(sampleGpx, 'glasgow.gpx');
  assert.equal(act.name, 'Glasgow Park Loop');
  assert.ok(act.distance_m > 450 && act.distance_m < 550);
  assert.equal(act.duration_s, 150);
  assert.equal(act.avg_hr, 143);
});

test('buildGarminWorkoutJson and buildGarminWorkoutTcx embed HR guardrails', () => {
  const workout = {
    day: 'Tuesday',
    name: 'Zone 2 Aerobic Base',
    workout_type: 'easy' as const,
    distance_miles: 4.5,
    pace_target: '8:00/mi',
    hr_cap: 'Strict < 144 bpm',
    description: 'Easy relaxed base run.',
    injury_prevention_note: 'Stay tall and light.',
  };
  const json = JSON.parse(buildGarminWorkoutJson(workout));
  assert.equal(json.workoutSegments[0].workoutSteps[0].targetValueTwo, 144);
  const tcx = buildGarminWorkoutTcx(workout);
  assert.ok(tcx.includes('<Value>144</Value>'));
  assert.ok(tcx.includes('RaceKit - Zone 2 Aerobic Base'));
});

test('weather helpers map WMO codes and compass headings accurately', () => {
  assert.equal(describeWmoWeather(0), 'Clear Sky');
  assert.equal(describeWmoWeather(61), 'Rain');
  assert.equal(degreesToCompass(0), 'N');
  assert.equal(degreesToCompass(292), 'WNW');
  assert.equal(degreesToCompass(null), 'Var');
});

test('normalizeGarmlinkActivityDetail extracts nested activity.summary fields in US units', () => {
  const detail = normalizeGarmlinkActivityDetail(
    {
      activity: {
        summary: {
          aerobicTrainingEffect: 3.6,
          anaerobicTrainingEffect: 1.4,
          trainingEffectLabel: 'TEMPO',
          activityTrainingLoad: 128,
          differenceBodyBattery: -11,
          vO2MaxValue: 55,
          moderateIntensityMinutes: 4,
          vigorousIntensityMinutes: 36,
          averageSpeed: 4.16,
          avgGradeAdjustedSpeed: 4.24,
          maxSpeed: 5.1,
          movingDuration: 1930,
          duration: 1939,
          elapsedDuration: 1955,
          fastestSplit_1000: 215,
          fastestSplit_1609: 358,
          fastestSplit_5000: 1185,
          averageRunningCadenceInStepsPerMinute: 178,
          maxRunningCadenceInStepsPerMinute: 192,
          avgStrideLength: 139.5,
          avgGroundContactTime: 228,
          avgVerticalOscillation: 8.6,
          avgVerticalRatio: 6.2,
          avgPower: 312,
          normPower: 320,
          maxPower: 410,
          powerTimeInZone_1: 120,
          powerTimeInZone_2: 450,
          elevationGain: 45,
          elevationLoss: 42,
          minElevation: 12,
          maxElevation: 38,
          calories: 560,
          bmrCalories: 48,
          waterEstimated: 420,
          steps: 5740,
        },
        gear: [{ name: 'Nike Streakfly' }],
      },
      details: {
        splits: { lapDTOs: [] },
        hr_zones: [{ zoneNumber: 4, zoneLowBoundary: 165, secsInZone: 900 }],
        weather: { temp: 48, apparentTemp: 45, relativeHumidity: 62, dewPoint: 36, windSpeed: 7, windDirectionCompassPoint: 'NW', weatherTypeDTO: { desc: 'Partly Cloudy' } },
      },
    },
    { position_lat: [], position_long: [] },
    '12345'
  );

  assert.equal(detail.summary.aerobic_te, 3.6);
  assert.equal(detail.summary.activity_training_load, 128);
  assert.equal(detail.summary.diff_body_battery, -11);
  assert.equal(detail.summary.gap_speed_mps, 4.24);
  assert.equal(detail.summary.ground_contact_time_ms, 228);
  assert.equal(detail.summary.fastest_1609_s, 358);
  assert.equal(detail.summary.elev_loss_ft, Math.round(42 * 3.28084));
  assert.equal(detail.summary.water_estimated_ml, 420);
  assert.equal(detail.summary.steps, 5740);
  assert.equal(detail.summary.stride_length_m, 1.4);
  assert.equal(detail.summary.gear_name, 'Nike Streakfly');
  assert.equal(detail.hr_zones[0].low_bpm, 165);
  assert.equal(detail.weather?.temp_f, 48);
});

test('parseGpxRouteTrack preserves 6-decimal coordinates and downsamples while keeping start/end', () => {
  const total = 1200;
  const rawPts: Array<{ lat: number; lon: number }> = [];
  for (let i = 0; i < total; i++) {
    const t = i / (total - 1);
    const angle = t * Math.PI * 2;
    // Slight sinusoidal meander around a ~1.5km loop with exact 6-decimal precision
    const lat = Number((39.607912 + Math.sin(angle) * 0.008123 + Math.sin(angle * 7) * 0.000456).toFixed(6));
    const lon = Number((-75.736948 + Math.cos(angle) * 0.010234 + Math.cos(angle * 5) * 0.000321).toFixed(6));
    rawPts.push({ lat, lon });
  }
  const trkpts = rawPts
    .map((p, idx) =>
      idx % 2 === 0
        ? `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><ele>25.1</ele></trkpt>`
        : `<trkpt lon="${p.lon.toFixed(6)}" lat="${p.lat.toFixed(6)}" />`
    )
    .join('\n');
  const gpxXml = `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1"><trk><trkseg>${trkpts}</trkseg></trk></gpx>`;

  const track = parseGpxRouteTrack(gpxXml, 450);
  assert.ok(track.length <= 450, `expected <= 450 points, got ${track.length}`);
  assert.ok(track.length >= 25, `expected rich curve geometry, got ${track.length}`);
  assert.equal(track[0].lat, rawPts[0].lat);
  assert.equal(track[0].lon, rawPts[0].lon);
  assert.equal(track[track.length - 1].lat, rawPts[total - 1].lat);
  assert.equal(track[track.length - 1].lon, rawPts[total - 1].lon);
  // Confirm precision is not rounded to 3 decimal places
  const hasFullPrecision = track.some(
    (p) => Math.abs(p.lat - Number(p.lat.toFixed(3))) > 1e-6 && Math.abs(p.lon - Number(p.lon.toFixed(3))) > 1e-6
  );
  assert.equal(hasFullPrecision, true);

  assert.equal(
    extractGpxDownloadUrl({ content: [{ type: 'text', text: JSON.stringify({ status: 'no_track' }) }] }),
    null
  );
  assert.equal(
    extractGpxDownloadUrl({
      content: [{ type: 'text', text: JSON.stringify({ download_url: 'https://example.com/run.gpx' }) }],
    }),
    'https://example.com/run.gpx'
  );
});

test('computeGearRemainingMiles, isUnknownGearLabel, and normalizeGarmlinkGear handle remaining miles and Unknown labels', () => {
  assert.equal(computeGearRemainingMiles(360, 400), 40);
  assert.equal(computeGearRemainingMiles(420, 400), 0);
  assert.equal(isUnknownGearLabel('Unknown'), true);
  assert.equal(isUnknownGearLabel('Unknown Shoes'), true);
  assert.equal(isUnknownGearLabel('Active'), false);

  const gear = normalizeGarmlinkGear({
    gear: [
      {
        uuid: 'g1',
        name: 'Daily Trainer',
        make: 'Unknown Shoes',
        model: 'Unknown',
        status: 'Unknown',
        distance_km: 360 * 1.609344,
        garmin_limit_km: 400 * 1.609344,
      },
    ],
  });
  assert.equal(gear.length, 1);
  assert.equal(gear[0].brand, '');
  assert.equal(gear[0].model, '');
  assert.equal(isUnknownGearLabel(gear[0].status), true);
  assert.equal(computeGearRemainingMiles(gear[0].distance_miles, gear[0].max_distance_miles), 40);

  const detail = normalizeGarmlinkActivityDetail(
    {},
    { cadence: [88, 178], power: [295, 310] },
    '999'
  );
  assert.equal(detail.timeseries[0].cadence, 176);
  assert.equal(detail.timeseries[1].cadence, 178);
  assert.equal(detail.timeseries[0].power_w, 295);
  assert.equal(detail.timeseries[1].power_w, 310);
});

test('normalizeGarminExtras skips hollow UTC-next-day intensity_minutes row to extract weekly vigorous and total', () => {
  const extras = normalizeGarminExtras(
    {
      intensityRaw: [
        { day: '2026-12-21', week_goal: 150 },
        { day: '2026-12-20', weekly_vigorous: 155, weekly_total: 486, week_goal: 150 },
        { day: '2026-12-19', weekly_vigorous: 110, weekly_total: 390, week_goal: 150 },
      ],
    },
    '2026-12-20'
  );
  assert.equal(
    (extras as typeof extras & { intensity_weekly_vigorous?: number }).intensity_weekly_vigorous,
    155
  );
  assert.equal(extras.intensity_weekly_total, 486);
  assert.equal(extras.intensity_week_goal, 150);
});

test('normalizeGarmlinkActivityDetail extracts INTERVAL_ACTIVE work reps separately from recovery/rest', () => {
  const detail = normalizeGarmlinkActivityDetail(
    {
      activity: {
        summary: { trainingEffectLabel: 'ANAEROBIC_CAPACITY', duration: 600 },
      },
      details: {
        splits: {
          lapDTOs: [
            { lapIndex: 1, distance: 600, duration: 111.4, averageSpeed: 5.38, averageHR: 167, maxHR: 189 },
            { lapIndex: 2, distance: 200, duration: 122.7, averageSpeed: 1.63, averageHR: 175, maxHR: 192 },
            { lapIndex: 3, distance: 500, duration: 105.8, averageSpeed: 4.72, averageHR: 178, maxHR: 190 },
          ],
        },
        typed_splits: {
          splits: [
            { type: 'INTERVAL_ACTIVE', lapIndexes: [1] },
            { type: 'INTERVAL_RECOVERY', lapIndexes: [2] },
            { type: 'INTERVAL_ACTIVE', lapIndexes: [3] },
          ],
        },
      },
    },
    null,
    '25407941620'
  );
  assert.equal(detail.splits[0].split_role, 'work');
  assert.equal(detail.splits[1].split_role, 'recovery');
  assert.equal(detail.splits[2].split_role, 'work');
  assert.ok(detail.intervals);
  assert.equal(detail.intervals!.work_count, 2);
  assert.equal(detail.intervals!.work_distance_m, 1100);
  assert.ok(detail.intervals!.work_pace_s_per_km! < 205);
});

test('normalizeGarmlinkActivityDetail demotes 50m standing rest & 30m walk stub even inside single INTERVAL_ACTIVE block', () => {
  const detail = normalizeGarmlinkActivityDetail(
    {
      activity: { summary: { trainingEffectLabel: 'ANAEROBIC_CAPACITY', duration: 263.6 } },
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
    },
    null,
    '25428419342'
  );
  assert.equal(detail.splits[0].split_role, 'work');
  assert.equal(detail.splits[1].split_role, 'rest');
  assert.equal(detail.splits[2].split_role, 'work');
  assert.equal(detail.splits[3].split_role, 'rest');
  // Lap 4 pace must use actual 30m / 26.268s (~14:36/km), not echoed 5.438 m/s (3:03/km)
  assert.ok(detail.splits[3].pace_s_per_km! > 800);
  assert.ok(detail.intervals);
  assert.equal(detail.intervals!.work_count, 2);
  assert.equal(detail.intervals!.work_distance_m, 600);
  assert.ok(detail.intervals!.work_pace_s_per_km! >= 168 && detail.intervals!.work_pace_s_per_km! <= 176);
});

test('normalizeGarmlinkHealth skips hollow UTC-next-day placeholder rows so Today shows latest measured day', () => {
  const res = normalizeGarmlinkHealth(
    {
      summaryRaw: [
        { day: '2026-12-23', steps: 0, stress_avg: -1, body_battery: null, resting_hr: null },
        { day: '2026-12-22', steps: 9200, stress_avg: 28, body_battery: 64, resting_hr: 51 },
      ],
      sleepRaw: [
        { day: '2026-12-23', sleepTimeSeconds: 0, sleepScore: null },
        { day: '2026-12-22', sleepTimeSeconds: 27000, sleepScore: 81, deep_min: 72 },
      ],
      hrvRaw: [
        { day: '2026-12-23', last_night_avg: null, baseline_low: 45, baseline_high: 73 },
        { day: '2026-12-22', last_night_avg: 52, weekly_avg: 54, baseline_low: 45, baseline_high: 73, status: 'BALANCED' },
      ],
      batteryRaw: [
        { day: '2026-12-23', charged: 0, drained: 0, body_battery: null },
        { day: '2026-12-22', charged: 58, drained: 42, body_battery: 64 },
      ],
    },
    [],
    '2026-12-23'
  );
  assert.ok(res);
  assert.equal(res.date, '2026-12-22');
  assert.equal(res.body_battery, 64);
  assert.equal(res.sleep_seconds, 27000);
  assert.equal(res.hrv_last_night, 52);
  assert.equal(res.resting_hr, 51);
});
