import type {
  DailyWorkout,
  Effort,
  GarminExtras,
  GarminZone,
  HealthSnapshot,
  HrvStatus,
  VolumeProfile,
  WatchActivity,
} from './types';

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Parse real .gpx, .tcx, or Garmin .json watch activity files uploaded by the athlete.
 */
export function parseWatchActivityFile(
  content: string,
  fileName: string
): WatchActivity {
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.json')) {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const act = Array.isArray(parsed)
      ? (parsed[0] as Record<string, unknown>)
      : ((parsed.activity ?? parsed) as Record<string, unknown>);
    const dist = Number(act.distance ?? act.distance_m ?? 0);
    const dur = Number(act.duration ?? act.duration_s ?? 0);
    if (!dist && !dur) {
      throw new Error('JSON file does not contain recognized distance or duration fields.');
    }
    const rawType = act.activityType;
    const typeKey =
      rawType && typeof rawType === 'object'
        ? String((rawType as Record<string, unknown>).typeKey ?? 'running')
        : String(rawType ?? 'running');
    return {
      id: `imp-${Date.now()}`,
      name: String(act.activityName ?? act.name ?? fileName.replace(/\.json$/i, '')),
      date: String(act.startTimeLocal ?? act.date ?? new Date().toISOString()).slice(0, 10),
      activity_type: typeKey,
      distance_m: dist,
      duration_s: dur,
      avg_hr: act.averageHR != null ? Math.round(Number(act.averageHR)) : null,
      max_hr: act.maxHR != null ? Math.round(Number(act.maxHR)) : null,
      elevation_gain_ft: Math.round(Number(act.elevationGain ?? 0) * 3.28084),
      avg_cadence:
        act.averageRunningCadenceInStepsPerMinute != null
          ? Math.round(Number(act.averageRunningCadenceInStepsPerMinute))
          : null,
      source: 'file_import',
      source_label: fileName,
    };
  }

  if (lower.endsWith('.gpx')) {
    const trkptRegex = /<trkpt\s+lat="([^"]+)"\s+lon="([^"]+)"[^>]*>([\s\S]*?)<\/trkpt>/gi;
    const pts: Array<{ lat: number; lon: number; ele?: number; time?: number; hr?: number }> = [];
    let match: RegExpExecArray | null;
    while ((match = trkptRegex.exec(content)) !== null) {
      const lat = Number(match[1]);
      const lon = Number(match[2]);
      const body = match[3];
      const eleM = body.match(/<ele>([^<]+)<\/ele>/i);
      const timeM = body.match(/<time>([^<]+)<\/time>/i);
      const hrM = body.match(/<(?:gpxtpx:)?hr>([^<]+)<\/(?:gpxtpx:)?hr>/i);
      pts.push({
        lat,
        lon,
        ele: eleM ? Number(eleM[1]) : undefined,
        time: timeM ? Date.parse(timeM[1]) : undefined,
        hr: hrM ? Number(hrM[1]) : undefined,
      });
    }
    if (pts.length < 2) {
      throw new Error('GPX file contains fewer than 2 trackpoints.');
    }

    let distM = 0;
    let gainM = 0;
    const hrs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].hr && Number.isFinite(pts[i].hr)) hrs.push(pts[i].hr!);
      if (i > 0) {
        distM += haversineMeters(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
        if (pts[i].ele !== undefined && pts[i - 1].ele !== undefined) {
          const d = pts[i].ele! - pts[i - 1].ele!;
          if (d > 0.3) gainM += d;
        }
      }
    }

    const firstTime = pts.find((p) => p.time)?.time;
    const lastTime = [...pts].reverse().find((p) => p.time)?.time;
    const durationS = firstTime && lastTime && lastTime > firstTime ? (lastTime - firstTime) / 1000 : 0;
    const nameMatch = content.match(/<name>([^<]+)<\/name>/i);

    return {
      id: `gpx-${Date.now()}`,
      name: nameMatch ? nameMatch[1].trim() : fileName.replace(/\.gpx$/i, ''),
      date: firstTime
        ? new Date(firstTime).toISOString().slice(0, 10)
        : new Date().toISOString().slice(0, 10),
      activity_type: 'running',
      distance_m: Math.round(distM),
      duration_s: Math.round(durationS),
      avg_hr: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null,
      max_hr: hrs.length ? Math.round(Math.max(...hrs)) : null,
      elevation_gain_ft: Math.round(gainM * 3.28084),
      avg_cadence: null,
      source: 'file_import',
      source_label: fileName,
    };
  }

  if (lower.endsWith('.tcx')) {
    const distMatches = [...content.matchAll(/<DistanceMeters>([^<]+)<\/DistanceMeters>/gi)];
    const durMatches = [...content.matchAll(/<TotalTimeSeconds>([^<]+)<\/TotalTimeSeconds>/gi)];
    const hrMatches = [...content.matchAll(/<HeartRateBpm[^>]*>\s*<Value>([^<]+)<\/Value>/gi)];
    const altMatches = [...content.matchAll(/<AltitudeMeters>([^<]+)<\/AltitudeMeters>/gi)];
    const idMatch = content.match(/<Id>([^<]+)<\/Id>/i);

    const distM = distMatches.length
      ? Math.max(...distMatches.map((m) => Number(m[1]) || 0))
      : 0;
    const durationS = durMatches.reduce((acc, m) => acc + (Number(m[1]) || 0), 0);
    const hrs = hrMatches.map((m) => Number(m[1])).filter((n) => Number.isFinite(n) && n > 30);

    let gainM = 0;
    const alts = altMatches.map((m) => Number(m[1])).filter((n) => Number.isFinite(n));
    for (let i = 1; i < alts.length; i++) {
      if (alts[i] - alts[i - 1] > 0.3) gainM += alts[i] - alts[i - 1];
    }

    if (!distM && !durationS) {
      throw new Error('TCX file does not contain DistanceMeters or TotalTimeSeconds.');
    }

    return {
      id: `tcx-${Date.now()}`,
      name: fileName.replace(/\.tcx$/i, ''),
      date: idMatch ? idMatch[1].slice(0, 10) : new Date().toISOString().slice(0, 10),
      activity_type: 'running',
      distance_m: Math.round(distM),
      duration_s: Math.round(durationS),
      avg_hr: hrs.length ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null,
      max_hr: hrs.length ? Math.round(Math.max(...hrs)) : null,
      elevation_gain_ft: Math.round(gainM * 3.28084),
      avg_cadence: null,
      source: 'file_import',
      source_label: fileName,
    };
  }

  throw new Error('Unsupported watch file format. Please upload a .gpx, .tcx, or Garmin .json export.');
}

export interface StrengthSetEntry {
  exercise: string;
  set_number: number;
  reps: number | null;
  weight_lbs: number;
  duration_s: number | null;
}

export interface StrengthActivitySummary {
  activity_id: string;
  name: string;
  date: string;
  duration_s: number;
  sets: StrengthSetEntry[];
}

export interface ExerciseHistorySummary {
  exercise: string;
  last_date: string;
  last_weight_lbs: number;
  best_weight_lbs: number;
  last_reps: number | null;
  recent_sets: number;
}

export interface RunningLoadContext {
  today_run: {
    name: string;
    date: string;
    distance_mi: number;
    duration_min: number;
    avg_hr: number | null;
    intensity: 'hard' | 'moderate' | 'easy';
  } | null;
  weekly_run_miles_7d: number;
  weekly_run_minutes_7d: number;
  hard_days_7d: number;
}

/** Convert Garmin gram weight to rounded pounds (0 / null / negative = bodyweight 0 lbs). */
export function gramsToLbs(weight: unknown): number {
  const n = toFiniteNumber(weight);
  if (n === null || n <= 0) return 0;
  return Math.round(n / 453.592);
}

/** Humanize Garmin exercise enum identifiers like `DUMBBELL_BENCH_PRESS` into `Dumbbell Bench Press`. */
export function humanizeExerciseName(raw: string | null | undefined): string {
  const s = String(raw ?? '').trim();
  if (!s) return 'Strength Exercise';
  if (/^\d+$/.test(s)) return `Exercise #${s}`;
  return s
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Parse `garmlink_exercise_sets_get` payloads (`sets.exerciseSets`), keeping only ACTIVE sets.
 * Converts gram weights to lbs (0 = bodyweight) and extracts reps + duration.
 */
export function parseGarmlinkExerciseSets(raw: unknown): StrengthSetEntry[] {
  const payload = unwrapMcpToolResult(raw);
  if (!payload || typeof payload !== 'object') return [];

  const obj = payload as Record<string, unknown>;
  const dataObj =
    obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : null;

  const setsCandidate =
    (obj.sets && typeof obj.sets === 'object' && !Array.isArray(obj.sets)
      ? (obj.sets as Record<string, unknown>).exerciseSets
      : undefined) ??
    obj.exerciseSets ??
    (dataObj?.sets && typeof dataObj.sets === 'object' && !Array.isArray(dataObj.sets)
      ? (dataObj.sets as Record<string, unknown>).exerciseSets
      : undefined) ??
    dataObj?.exerciseSets ??
    (Array.isArray(payload) ? payload : undefined);

  if (!Array.isArray(setsCandidate)) return [];

  const out: StrengthSetEntry[] = [];
  let setNumber = 1;
  for (const item of setsCandidate) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const setType = String(s.setType ?? s.set_type ?? '').toUpperCase().trim();
    if (setType !== 'ACTIVE') continue;

    const exercises = Array.isArray(s.exercises) ? s.exercises : [];
    const ex0 =
      exercises[0] && typeof exercises[0] === 'object'
        ? (exercises[0] as Record<string, unknown>)
        : null;
    const nameCandidates = [
      ex0?.displayName,
      ex0?.name,
      ex0?.categoryName,
      s.exerciseName,
      s.name,
      ex0?.category,
      s.category,
    ];
    const nonNumericName = nameCandidates.find(
      (c) => typeof c === 'string' && c.trim() !== '' && !/^\d+$/.test(c.trim())
    );
    const rawName = nonNumericName ?? ex0?.name ?? ex0?.category ?? s.category ?? s.exerciseName ?? s.name ?? '';
    const repsRaw = toFiniteNumber(s.repetitionCount ?? s.reps ?? s.rep_count);
    const durRaw = toFiniteNumber(s.duration ?? s.duration_s ?? s.durationSeconds);

    out.push({
      exercise: humanizeExerciseName(String(rawName)),
      set_number: setNumber++,
      reps: repsRaw !== null && repsRaw > 0 ? Math.round(repsRaw) : null,
      weight_lbs: gramsToLbs(s.weight),
      duration_s: durRaw !== null && durRaw > 0 ? Math.round(durRaw) : null,
    });
  }
  return out;
}

/** Aggregate per-exercise strength history (last weight, best weight, reps, recent sets) newest-first. */
export function summarizeStrengthHistory(
  activities: StrengthActivitySummary[]
): ExerciseHistorySummary[] {
  const sorted = [...activities].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const map = new Map<string, ExerciseHistorySummary>();

  for (const act of sorted) {
    for (const s of act.sets) {
      const key = s.exercise.toLowerCase();
      const prev = map.get(key);
      if (!prev) {
        map.set(key, {
          exercise: s.exercise,
          last_date: act.date,
          last_weight_lbs: s.weight_lbs,
          best_weight_lbs: s.weight_lbs,
          last_reps: s.reps,
          recent_sets: 1,
        });
      } else {
        prev.recent_sets += 1;
        if (s.weight_lbs > prev.best_weight_lbs) {
          prev.best_weight_lbs = s.weight_lbs;
        }
      }
    }
  }

  return [...map.values()].sort((a, b) => b.last_date.localeCompare(a.last_date));
}

/** Compute today's running/track session + 7-day running load context for post-practice strength programming. */
export function computeRunningLoadContext(
  activities: WatchActivity[],
  nowMs: number = Date.now()
): RunningLoadContext {
  const runs = activities
    .filter((a) => isRunningActivityType(a.activity_type) && Number.isFinite(a.distance_m) && a.distance_m > 0)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));

  const todayStr = new Date(nowMs).toISOString().slice(0, 10);
  const sevenDaysMs = 7 * 86_400_000;
  const hardRe = /\b(track|interval|tempo|threshold|race|tt|time\s*trial|workout|progression|speed|fartlek|hills?|repeat)\b/i;

  const classify = (a: WatchActivity): 'hard' | 'moderate' | 'easy' => {
    if (hardRe.test(String(a.name ?? '')) || /track/.test(String(a.activity_type ?? ''))) return 'hard';
    if (a.avg_hr != null && a.avg_hr >= 162) return 'hard';
    if (a.distance_m >= 12_000 || (a.avg_hr != null && a.avg_hr >= 150)) return 'moderate';
    return 'easy';
  };

  let miles7d = 0;
  let minutes7d = 0;
  const hardDays = new Set<string>();
  let todayRun: RunningLoadContext['today_run'] = null;

  for (const run of runs) {
    const runMs = Date.parse(run.date);
    if (Number.isFinite(runMs)) {
      const age = nowMs - runMs;
      if (age >= -86_400_000 && age <= sevenDaysMs) {
        miles7d += run.distance_m / 1609.344;
        minutes7d += (run.duration_s || 0) / 60;
        if (classify(run) === 'hard') hardDays.add(run.date.slice(0, 10));
      }
    }
    if (!todayRun && run.date.slice(0, 10) === todayStr) {
      todayRun = {
        name: run.name,
        date: run.date.slice(0, 10),
        distance_mi: Number((run.distance_m / 1609.344).toFixed(2)),
        duration_min: Math.round((run.duration_s || 0) / 60),
        avg_hr: run.avg_hr ?? null,
        intensity: classify(run),
      };
    }
  }

  return {
    today_run: todayRun,
    weekly_run_miles_7d: Number(miles7d.toFixed(1)),
    weekly_run_minutes_7d: Math.round(minutes7d),
    hard_days_7d: hardDays.size,
  };
}

export interface ActivitySplitRow {
  index: number;
  label: string;
  distance_m: number;
  distance_mi: number;
  duration_s: number;
  pace_s_per_mi: number | null;
  pace_s_per_km?: number | null;
  gap_s_per_mi: number | null;
  gap_s_per_km?: number | null;
  split_role?: 'work' | 'recovery' | 'rest' | 'warmup' | 'cooldown' | 'lap';
  avg_hr: number | null;
  max_hr: number | null;
  elev_gain_ft: number | null;
  elev_loss_ft: number | null;
  avg_cadence: number | null;
  avg_power_w: number | null;
  start_lat: number | null;
  start_lng: number | null;
}

export interface ActivityHrZone {
  zone_number: number;
  low_bpm: number;
  secs_in_zone: number;
}

export interface ActivityPowerZone {
  zone_number: number;
  secs_in_zone: number;
}

export interface ActivityWeather {
  temp_f: number | null;
  apparent_temp_f: number | null;
  humidity_pct: number | null;
  dew_point_f: number | null;
  wind_mph: number | null;
  wind_dir: string | null;
  condition: string | null;
}

export interface ActivityTimeseriesPoint {
  idx: number;
  frac: number;
  lat: number | null;
  lng: number | null;
  altitude_ft: number | null;
  hr: number | null;
  speed_mps: number | null;
  pace_s_per_mi: number | null;
  cadence?: number | null;
  power_w?: number | null;
}

export interface ActivityDetailSummary {
  aerobic_te: number | null;
  anaerobic_te: number | null;
  te_label: string | null;
  activity_training_load: number | null;
  diff_body_battery: number | null;
  vo2max: number | null;
  moderate_intensity_min: number | null;
  vigorous_intensity_min: number | null;
  avg_speed_mps: number | null;
  gap_speed_mps: number | null;
  max_speed_mps: number | null;
  duration_s: number | null;
  moving_duration_s: number | null;
  elapsed_duration_s: number | null;
  fastest_1000_s: number | null;
  fastest_1609_s: number | null;
  fastest_5000_s: number | null;
  avg_power_w: number | null;
  norm_power_w: number | null;
  max_power_w: number | null;
  avg_cadence: number | null;
  max_cadence: number | null;
  stride_length_m: number | null;
  ground_contact_time_ms: number | null;
  vertical_oscillation_cm: number | null;
  vertical_ratio_pct: number | null;
  elev_gain_ft: number | null;
  elev_loss_ft: number | null;
  min_elev_ft: number | null;
  max_elev_ft: number | null;
  calories: number | null;
  bmr_calories: number | null;
  water_estimated_ml: number | null;
  steps: number | null;
  gear_name: string | null;
}

export interface RouteTrackPoint {
  lat: number;
  lon: number;
}

export interface ActivityIntervalsSummary {
  work_count: number;
  work_distance_m: number;
  work_duration_s: number;
  work_pace_s_per_km: number | null;
  work_pace_s_per_mi: number | null;
  fastest_rep_pace_s_per_km: number | null;
  fastest_rep_pace_s_per_mi: number | null;
  rest_count: number;
  rest_distance_m: number;
  rest_duration_s: number;
  source: 'typed_splits' | 'pace_heuristic';
}

export interface NormalizedActivityDetail {
  activity_id: string;
  summary: ActivityDetailSummary;
  splits: ActivitySplitRow[];
  hr_zones: ActivityHrZone[];
  power_zones: ActivityPowerZone[];
  weather: ActivityWeather | null;
  timeseries: ActivityTimeseriesPoint[];
  routeTrack?: RouteTrackPoint[];
  intervals?: ActivityIntervalsSummary | null;
}

function normalizeCoord(raw: unknown, maxAbs: number): number | null {
  const n = toFiniteNumber(raw);
  if (n === null) return null;
  const deg = Math.abs(n) > 180 ? n * (180 / Math.pow(2, 31)) : n;
  if (!Number.isFinite(deg) || Math.abs(deg) > maxAbs || Math.abs(deg) < 1e-6) return null;
  return deg;
}

function parseTimeseriesPayload(raw: unknown): ActivityTimeseriesPoint[] {
  const payload = unwrapMcpToolResult(raw);
  if (!payload || typeof payload !== 'object') return [];

  const obj = payload as Record<string, unknown>;
  const inner =
    obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : obj.series && typeof obj.series === 'object' && !Array.isArray(obj.series)
        ? (obj.series as Record<string, unknown>)
        : obj.metrics && typeof obj.metrics === 'object' && !Array.isArray(obj.metrics)
          ? (obj.metrics as Record<string, unknown>)
          : obj;

  const rowArr = Array.isArray(payload)
    ? payload
    : Array.isArray(obj.points)
      ? obj.points
      : Array.isArray(obj.samples)
        ? obj.samples
        : Array.isArray(obj.data)
          ? obj.data
          : Array.isArray(inner.points)
            ? inner.points
            : Array.isArray(inner.samples)
              ? inner.samples
              : null;

  const mkPoint = (
    idx: number,
    total: number,
    rawLat: unknown,
    rawLng: unknown,
    rawAltM: unknown,
    rawHr: unknown,
    rawSpeed: unknown,
    rawCadence?: unknown,
    rawPower?: unknown
  ): ActivityTimeseriesPoint => {
    const lat = normalizeCoord(rawLat, 90);
    const lng = normalizeCoord(rawLng, 180);
    const altM = toFiniteNumber(rawAltM);
    const hrRaw = toFiniteNumber(rawHr);
    const speedRaw = toFiniteNumber(rawSpeed);
    const speedMps = speedRaw !== null && speedRaw > 0 && speedRaw < 15 ? speedRaw : null;
    const paceS = speedMps !== null && speedMps >= 1.2 ? 1609.344 / speedMps : null;
    const cadRaw = toFiniteNumber(rawCadence);
    const cadSpm =
      cadRaw !== null && cadRaw >= 55 && cadRaw <= 260
        ? Math.round(cadRaw < 120 ? cadRaw * 2 : cadRaw)
        : null;
    const pwrRaw = toFiniteNumber(rawPower);
    const powerW = pwrRaw !== null && pwrRaw > 0 && pwrRaw <= 1500 ? Math.round(pwrRaw) : null;
    return {
      idx,
      frac: total > 1 ? idx / (total - 1) : 0,
      lat,
      lng,
      altitude_ft: altM !== null && altM > -500 && altM < 9000 ? Number((altM * 3.28084).toFixed(1)) : null,
      hr: hrRaw !== null && hrRaw >= 35 && hrRaw <= 240 ? Math.round(hrRaw) : null,
      speed_mps: speedMps !== null ? Number(speedMps.toFixed(3)) : null,
      pace_s_per_mi: paceS !== null ? Number(paceS.toFixed(1)) : null,
      cadence: cadSpm,
      power_w: powerW,
    };
  };

  if (rowArr && rowArr.length > 0 && typeof rowArr[0] === 'object' && rowArr[0] !== null) {
    const out: ActivityTimeseriesPoint[] = [];
    for (let i = 0; i < rowArr.length; i++) {
      const r = rowArr[i] as Record<string, unknown>;
      out.push(
        mkPoint(
          i,
          rowArr.length,
          r.position_lat ?? r.lat ?? r.latitude,
          r.position_long ?? r.lng ?? r.lon ?? r.longitude,
          r.enhanced_altitude ?? r.altitude ?? r.elev_m,
          r.heart_rate ?? r.hr,
          r.enhanced_speed ?? r.speed,
          r.cadence ?? r.running_cadence ?? r.cad,
          r.power ?? r.running_power ?? r.watts
        )
      );
    }
    return out;
  }

  const lats = Array.isArray(inner.position_lat) ? inner.position_lat : Array.isArray(inner.lat) ? inner.lat : [];
  const lngs = Array.isArray(inner.position_long) ? inner.position_long : Array.isArray(inner.lng) ? inner.lng : [];
  const alts = Array.isArray(inner.enhanced_altitude) ? inner.enhanced_altitude : Array.isArray(inner.altitude) ? inner.altitude : [];
  const hrs = Array.isArray(inner.heart_rate) ? inner.heart_rate : Array.isArray(inner.hr) ? inner.hr : [];
  const speeds = Array.isArray(inner.enhanced_speed) ? inner.enhanced_speed : Array.isArray(inner.speed) ? inner.speed : [];
  const cads = Array.isArray(inner.cadence) ? inner.cadence : Array.isArray(inner.running_cadence) ? inner.running_cadence : [];
  const powers = Array.isArray(inner.power) ? inner.power : Array.isArray(inner.running_power) ? inner.running_power : [];
  const maxLen = Math.max(lats.length, lngs.length, alts.length, hrs.length, speeds.length, cads.length, powers.length);
  if (maxLen === 0) return [];

  const out: ActivityTimeseriesPoint[] = [];
  for (let i = 0; i < maxLen; i++) {
    out.push(mkPoint(i, maxLen, lats[i], lngs[i], alts[i], hrs[i], speeds[i], cads[i], powers[i]));
  }
  return out;
}

/** Extract HTTPS GPX download URL from `garmlink_activity_gpx` MCP payloads (null on `no_track` or error). */
export function extractGpxDownloadUrl(raw: unknown): string | null {
  const payload = unwrapMcpToolResult(raw);
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;
  const data =
    obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? (obj.data as Record<string, unknown>)
      : null;
  const status = typeof obj.status === 'string' ? obj.status.toLowerCase() : typeof data?.status === 'string' ? data.status.toLowerCase() : '';
  if (status === 'no_track' || status === 'error') return null;
  const candidate = obj.download_url ?? data?.download_url;
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : null;
}

function rdpKeepIndices(xs: Float64Array, ys: Float64Array, epsilon: number): number[] {
  const n = xs.length;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: Array<[number, number]> = [[0, n - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    const ax = xs[start];
    const ay = ys[start];
    const dx = xs[end] - ax;
    const dy = ys[end] - ay;
    const lenSq = dx * dx + dy * dy;
    let maxDist = -1;
    let maxIdx = -1;

    for (let i = start + 1; i < end; i++) {
      let dist: number;
      if (lenSq === 0) {
        dist = Math.hypot(xs[i] - ax, ys[i] - ay);
      } else {
        const t = Math.max(0, Math.min(1, ((xs[i] - ax) * dx + (ys[i] - ay) * dy) / lenSq));
        dist = Math.hypot(xs[i] - (ax + dx * t), ys[i] - (ay + dy * t));
      }
      if (dist > maxDist) {
        maxDist = dist;
        maxIdx = i;
      }
    }

    if (maxDist > epsilon && maxIdx > start) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i] === 1) indices.push(i);
  }
  return indices;
}

/** Simplify a route track using iterative Douglas-Peucker while always preserving start and end points. */
export function downsampleRouteTrack(
  points: RouteTrackPoint[],
  maxPoints = 450
): RouteTrackPoint[] {
  const limit = Math.max(2, Math.floor(maxPoints));
  if (points.length <= limit) return points.slice();

  let latSum = 0;
  for (const p of points) latSum += p.lat;
  const meanLat = latSum / points.length;
  const cosLat = Math.max(0.01, Math.cos((meanLat * Math.PI) / 180));
  const xs = new Float64Array(points.length);
  const ys = new Float64Array(points.length);
  for (let i = 0; i < points.length; i++) {
    xs[i] = points[i].lon * 111320 * cosLat;
    ys[i] = points[i].lat * 110540;
  }

  let lo = 0.5;
  let best = rdpKeepIndices(xs, ys, lo);
  if (best.length <= limit) {
    return best.map((idx) => points[idx]);
  }

  let hi = 2;
  let hiIndices = rdpKeepIndices(xs, ys, hi);
  while (hiIndices.length > limit && hi < 100_000) {
    lo = hi;
    hi *= 2;
    hiIndices = rdpKeepIndices(xs, ys, hi);
  }

  best = hiIndices;
  for (let iter = 0; iter < 14; iter++) {
    const mid = (lo + hi) / 2;
    const midIndices = rdpKeepIndices(xs, ys, mid);
    if (midIndices.length <= limit) {
      best = midIndices;
      hi = mid;
    } else {
      lo = mid;
    }
  }

  if (best.length <= limit) {
    return best.map((idx) => points[idx]);
  }

  // Fallback uniform sampling preserving start and end
  const out: RouteTrackPoint[] = [];
  const last = points.length - 1;
  for (let i = 0; i < limit; i++) {
    out.push(points[Math.round((i * last) / (limit - 1))]);
  }
  return out;
}

/** Parse GPX 1.1 `<trkpt lat="..." lon="...">` coordinates at full precision and simplify to `<= maxPoints`. */
export function parseGpxRouteTrack(xml: string, maxPoints = 450): RouteTrackPoint[] {
  if (!xml || typeof xml !== 'string') return [];
  const tagRegex = /<trkpt\b([^>]*)>/gi;
  const pts: RouteTrackPoint[] = [];
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const latM = attrs.match(/\blat\s*=\s*["']([^"']+)["']/i);
    const lonM = attrs.match(/\blon\s*=\s*["']([^"']+)["']/i);
    if (!latM || !lonM) continue;
    const lat = Number(latM[1].trim());
    const lon = Number(lonM[1].trim());
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180 ||
      (Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6)
    ) {
      continue;
    }
    const prev = pts[pts.length - 1];
    if (prev && prev.lat === lat && prev.lon === lon) continue;
    pts.push({ lat, lon });
  }

  if (pts.length < 2) return pts;
  return downsampleRouteTrack(pts, maxPoints);
}

/**
 * Normalize combined `garmlink_activity_get` + `garmlink_activity_timeseries` payloads
 * into full US-unit telemetry for RunDetailDrawer.
 */
export function normalizeGarmlinkActivityDetail(
  activityRaw: unknown,
  timeseriesRaw: unknown,
  activityId: string
): NormalizedActivityDetail {
  const root = (unwrapMcpToolResult(activityRaw) ?? {}) as Record<string, unknown>;
  const actObj =
    root.activity && typeof root.activity === 'object' && !Array.isArray(root.activity)
      ? (root.activity as Record<string, unknown>)
      : root.data && typeof root.data === 'object' && !Array.isArray(root.data)
        ? (root.data as Record<string, unknown>)
        : root;
  const summaryDTO =
    actObj.summaryDTO && typeof actObj.summaryDTO === 'object' && !Array.isArray(actObj.summaryDTO)
      ? (actObj.summaryDTO as Record<string, unknown>)
      : root.summaryDTO && typeof root.summaryDTO === 'object' && !Array.isArray(root.summaryDTO)
        ? (root.summaryDTO as Record<string, unknown>)
        : {};
  const s = (
    actObj.summary && typeof actObj.summary === 'object' && !Array.isArray(actObj.summary)
      ? actObj.summary
      : root.summary && typeof root.summary === 'object' && !Array.isArray(root.summary)
        ? root.summary
        : Object.keys(summaryDTO).length > 0
          ? summaryDTO
          : actObj
  ) as Record<string, unknown>;
  const detailsObj =
    root.details && typeof root.details === 'object' && !Array.isArray(root.details)
      ? (root.details as Record<string, unknown>)
      : actObj.details && typeof actObj.details === 'object' && !Array.isArray(actObj.details)
        ? (actObj.details as Record<string, unknown>)
        : {};
  const brief =
    actObj.brief && typeof actObj.brief === 'object' && !Array.isArray(actObj.brief)
      ? (actObj.brief as Record<string, unknown>)
      : {};

  const num = (...vals: unknown[]): number | null => {
    for (const v of vals) {
      const n = toFiniteNumber(v);
      if (n !== null) return n;
    }
    return null;
  };
  const mToFt = (m: number | null) => (m !== null ? Math.round(m * 3.28084) : null);

  const gearArr = Array.isArray(actObj.gear)
    ? actObj.gear
    : Array.isArray(root.gear)
      ? root.gear
      : Array.isArray(detailsObj.gear)
        ? detailsObj.gear
        : [];
  const gear0 = gearArr[0] && typeof gearArr[0] === 'object' ? (gearArr[0] as Record<string, unknown>) : null;
  const gearName = gear0 ? String(gear0.name ?? gear0.model ?? gear0.customMakeModel ?? '').trim() || null : null;

  const strideRaw = num(s.avgStrideLength, summaryDTO.avgStrideLength, actObj.avgStrideLength, actObj.stride_length_m);
  const strideM =
    strideRaw !== null
      ? strideRaw > 10
        ? Number((strideRaw / 100).toFixed(2))
        : Number(strideRaw.toFixed(2))
      : null;

  const vOscRaw = num(s.avgVerticalOscillation, summaryDTO.avgVerticalOscillation, actObj.avgVerticalOscillation);
  const vOscCm =
    vOscRaw !== null
      ? vOscRaw > 25
        ? Number((vOscRaw / 10).toFixed(1))
        : Number(vOscRaw.toFixed(1))
      : null;

  const powerZones: ActivityPowerZone[] = [];
  for (let z = 1; z <= 5; z++) {
    const secs = num(s[`powerTimeInZone_${z}`], summaryDTO[`powerTimeInZone_${z}`], actObj[`powerTimeInZone_${z}`]);
    if (secs !== null && secs >= 0) {
      powerZones.push({ zone_number: z, secs_in_zone: Math.round(secs) });
    }
  }

  const summary: ActivityDetailSummary = {
    aerobic_te: num(s.aerobicTrainingEffect, summaryDTO.aerobicTrainingEffect, actObj.aerobicTrainingEffect, brief.aerobic_te),
    anaerobic_te: num(s.anaerobicTrainingEffect, summaryDTO.anaerobicTrainingEffect, actObj.anaerobicTrainingEffect, brief.anaerobic_te),
    te_label:
      typeof (s.trainingEffectLabel ?? summaryDTO.trainingEffectLabel ?? actObj.trainingEffectLabel) === 'string'
        ? String(s.trainingEffectLabel ?? summaryDTO.trainingEffectLabel ?? actObj.trainingEffectLabel).trim() || null
        : null,
    activity_training_load: num(s.activityTrainingLoad, summaryDTO.activityTrainingLoad, actObj.activityTrainingLoad, brief.training_load),
    diff_body_battery: num(s.differenceBodyBattery, summaryDTO.differenceBodyBattery, actObj.differenceBodyBattery),
    vo2max: num(s.vO2MaxValue, summaryDTO.vO2MaxValue, actObj.vO2MaxValue, brief.vo2max),
    moderate_intensity_min: num(s.moderateIntensityMinutes, summaryDTO.moderateIntensityMinutes, actObj.moderateIntensityMinutes),
    vigorous_intensity_min: num(s.vigorousIntensityMinutes, summaryDTO.vigorousIntensityMinutes, actObj.vigorousIntensityMinutes),
    avg_speed_mps: num(s.averageSpeed, summaryDTO.averageSpeed, actObj.averageSpeed),
    gap_speed_mps: num(s.avgGradeAdjustedSpeed, summaryDTO.avgGradeAdjustedSpeed, actObj.avgGradeAdjustedSpeed),
    max_speed_mps: num(s.maxSpeed, summaryDTO.maxSpeed, actObj.maxSpeed),
    duration_s: num(s.duration, summaryDTO.duration, actObj.duration, brief.duration_s),
    moving_duration_s: num(s.movingDuration, summaryDTO.movingDuration, actObj.movingDuration),
    elapsed_duration_s: num(s.elapsedDuration, summaryDTO.elapsedDuration, actObj.elapsedDuration),
    fastest_1000_s: num(s.fastestSplit_1000, summaryDTO.fastestSplit_1000, actObj.fastestSplit_1000),
    fastest_1609_s: num(s.fastestSplit_1609, summaryDTO.fastestSplit_1609, actObj.fastestSplit_1609),
    fastest_5000_s: num(s.fastestSplit_5000, summaryDTO.fastestSplit_5000, actObj.fastestSplit_5000),
    avg_power_w: num(s.avgPower, summaryDTO.avgPower, actObj.avgPower, brief.avg_power_w),
    norm_power_w: num(s.normPower, summaryDTO.normPower, actObj.normPower),
    max_power_w: num(s.maxPower, summaryDTO.maxPower, actObj.maxPower),
    avg_cadence: num(
      s.averageRunningCadenceInStepsPerMinute,
      summaryDTO.averageRunningCadenceInStepsPerMinute,
      actObj.averageRunningCadenceInStepsPerMinute,
      brief.avg_run_cadence_spm
    ),
    max_cadence: num(
      s.maxRunningCadenceInStepsPerMinute,
      summaryDTO.maxRunningCadenceInStepsPerMinute,
      actObj.maxRunningCadenceInStepsPerMinute
    ),
    stride_length_m: strideM,
    ground_contact_time_ms: num(s.avgGroundContactTime, summaryDTO.avgGroundContactTime, actObj.avgGroundContactTime),
    vertical_oscillation_cm: vOscCm,
    vertical_ratio_pct: num(s.avgVerticalRatio, summaryDTO.avgVerticalRatio, actObj.avgVerticalRatio),
    elev_gain_ft: mToFt(num(s.elevationGain, summaryDTO.elevationGain, actObj.elevationGain, brief.elevation_gain_m)),
    elev_loss_ft: mToFt(num(s.elevationLoss, summaryDTO.elevationLoss, actObj.elevationLoss)),
    min_elev_ft: mToFt(num(s.minElevation, summaryDTO.minElevation, actObj.minElevation)),
    max_elev_ft: mToFt(num(s.maxElevation, summaryDTO.maxElevation, actObj.maxElevation)),
    calories: num(s.calories, summaryDTO.calories, actObj.calories),
    bmr_calories: num(s.bmrCalories, summaryDTO.bmrCalories, actObj.bmrCalories),
    water_estimated_ml: num(s.waterEstimated, summaryDTO.waterEstimated, actObj.waterEstimated),
    steps: num(s.steps, summaryDTO.steps, actObj.steps),
    gear_name: gearName,
  };

  const splitsContainer =
    detailsObj.splits && typeof detailsObj.splits === 'object'
      ? (detailsObj.splits as Record<string, unknown>)
      : root.splits && typeof root.splits === 'object'
        ? (root.splits as Record<string, unknown>)
        : {};
  const rawLaps = Array.isArray(splitsContainer.lapDTOs)
    ? splitsContainer.lapDTOs
    : Array.isArray(actObj.lapDTOs)
      ? actObj.lapDTOs
      : Array.isArray(root.lapDTOs)
        ? root.lapDTOs
        : [];

  const typedSplitsContainer =
    detailsObj.typed_splits && typeof detailsObj.typed_splits === 'object'
      ? (detailsObj.typed_splits as Record<string, unknown>)
      : root.typed_splits && typeof root.typed_splits === 'object'
        ? (root.typed_splits as Record<string, unknown>)
        : {};
  const rawTypedSplits = Array.isArray(typedSplitsContainer.splits)
    ? typedSplitsContainer.splits
    : Array.isArray(detailsObj.typed_splits)
      ? detailsObj.typed_splits
      : [];
  const lapRoleByIndex = new Map<number, 'work' | 'recovery' | 'rest' | 'warmup' | 'cooldown'>();
  for (const ts of rawTypedSplits) {
    if (!ts || typeof ts !== 'object') continue;
    const rec = ts as Record<string, unknown>;
    const t = String(rec.type ?? rec.splitType ?? '').toUpperCase().trim();
    let role: 'work' | 'recovery' | 'rest' | 'warmup' | 'cooldown' | null = null;
    if (t === 'INTERVAL_ACTIVE') role = 'work';
    else if (t === 'INTERVAL_RECOVERY') role = 'recovery';
    else if (t === 'INTERVAL_REST') role = 'rest';
    else if (t === 'INTERVAL_WARMUP') role = 'warmup';
    else if (t === 'INTERVAL_COOLDOWN') role = 'cooldown';
    if (!role) continue;
    const lapIdxs = Array.isArray(rec.lapIndexes) ? rec.lapIndexes : [];
    for (const li of lapIdxs) {
      const n = toFiniteNumber(li);
      if (n !== null) lapRoleByIndex.set(Math.round(n), role);
    }
  }

  const splits: ActivitySplitRow[] = rawLaps
    .filter((l): l is Record<string, unknown> => Boolean(l) && typeof l === 'object')
    .map((l, idx) => {
      const lapIdx = Math.round(toFiniteNumber(l.lapIndex) ?? idx + 1);
      const distM = toFiniteNumber(l.distance) ?? 0;
      const durS = toFiniteNumber(l.duration ?? l.movingDuration) ?? 0;
      const distMi = distM / 1609.344;
      const distKm = distM / 1000;
      const rawAvgSpd = toFiniteNumber(l.averageSpeed);
      const calcSpd = distM > 0 && durS > 0 ? distM / durS : null;
      // Guard against Garmin's short end-lap bug where averageSpeed repeats the previous fast lap's speed
      const avgSpd =
        rawAvgSpd !== null &&
        rawAvgSpd > 0.2 &&
        (calcSpd === null || Math.abs(rawAvgSpd - calcSpd) / Math.max(calcSpd, 0.05) <= 0.25)
          ? rawAvgSpd
          : calcSpd;
      const paceMi =
        avgSpd !== null && avgSpd > 0.15
          ? 1609.344 / avgSpd
          : distMi > 0 && durS > 0
            ? durS / distMi
            : null;
      const paceKm =
        avgSpd !== null && avgSpd > 0.15
          ? 1000 / avgSpd
          : distKm > 0 && durS > 0
            ? durS / distKm
            : null;
      const gapSpd = toFiniteNumber(l.avgGradeAdjustedSpeed);
      const gapMi = gapSpd !== null && gapSpd > 0.5 ? 1609.344 / gapSpd : null;
      const gapKm = gapSpd !== null && gapSpd > 0.5 ? 1000 / gapSpd : null;
      const mappedRole = lapRoleByIndex.get(lapIdx) ?? 'lap';
      return {
        index: lapIdx,
        label: String(idx + 1),
        distance_m: Math.round(distM),
        distance_mi: Number(distMi.toFixed(2)),
        duration_s: Number(durS.toFixed(1)),
        pace_s_per_mi: paceMi !== null ? Number(paceMi.toFixed(1)) : null,
        pace_s_per_km: paceKm !== null ? Number(paceKm.toFixed(1)) : null,
        gap_s_per_mi: gapMi !== null ? Number(gapMi.toFixed(1)) : null,
        gap_s_per_km: gapKm !== null ? Number(gapKm.toFixed(1)) : null,
        split_role: mappedRole,
        avg_hr: num(l.averageHR, l.avg_hr),
        max_hr: num(l.maxHR, l.max_hr),
        elev_gain_ft: mToFt(num(l.elevationGain)),
        elev_loss_ft: mToFt(num(l.elevationLoss)),
        avg_cadence: num(l.averageRunCadence, l.averageRunningCadenceInStepsPerMinute, l.avg_cadence),
        avg_power_w: num(l.averagePower, l.avgPower),
        start_lat: normalizeCoord(l.startLatitude, 90),
        start_lng: normalizeCoord(l.startLongitude, 180),
      };
    });

  // Clean out standing/walking/cooldown stubs that Garmin sometimes bundles inside a single INTERVAL_ACTIVE block
  for (const sp of splits) {
    if (sp.split_role !== 'work') continue;
    const paceKmVal = sp.pace_s_per_km ?? null;
    const tooShortStub = sp.distance_m < 80;
    const tooSlowWalk = paceKmVal === null || paceKmVal > 390; // slower than 6:30/km
    const lowCadenceWalk = sp.avg_cadence !== null && sp.avg_cadence < 120;
    if (tooShortStub || tooSlowWalk || lowCadenceWalk) {
      const isStandingRest =
        paceKmVal === null ||
        paceKmVal > 720 ||
        (sp.avg_cadence !== null && sp.avg_cadence < 100);
      sp.split_role = isStandingRest ? 'rest' : 'recovery';
    }
  }

  let intervalSource: 'typed_splits' | 'pace_heuristic' = 'typed_splits';
  let workSplits = splits.filter((sp) => sp.split_role === 'work' && sp.distance_m >= 80 && sp.duration_s > 0);

  // If tagged work splits still contain a huge slow outlier (e.g. a jog recovery lap), demote it
  if (workSplits.length >= 3) {
    const paces = workSplits
      .map((sp) => sp.pace_s_per_km)
      .filter((v): v is number => v != null && Number.isFinite(v) && v > 0)
      .sort((a, b) => a - b);
    if (paces.length >= 2) {
      const medPace = paces[Math.floor(paces.length / 2)];
      for (const sp of workSplits) {
        const paceKmVal = sp.pace_s_per_km ?? null;
        if (paceKmVal !== null && paceKmVal > medPace * 1.55) {
          sp.split_role = 'recovery';
        }
      }
      workSplits = splits.filter((sp) => sp.split_role === 'work' && sp.distance_m >= 80 && sp.duration_s > 0);
    }
  }

  // Fallback pace heuristic when Garmin didn't write typed_splits on an interval session
  if (workSplits.length < 2 && splits.length >= 3) {
    const validKm = splits.filter((sp) => sp.distance_m >= 80 && sp.pace_s_per_km != null && sp.pace_s_per_km > 0);
    const fastCandidates = validKm.filter((sp) => sp.pace_s_per_km! <= 275);
    if (fastCandidates.length >= 2) {
      const sortedFast = [...fastCandidates].map((sp) => sp.pace_s_per_km!).sort((a, b) => a - b);
      const medFast = sortedFast[Math.floor(sortedFast.length / 2)];
      const slowOrStubs = splits.filter(
        (sp) => sp.distance_m < 80 || sp.pace_s_per_km == null || sp.pace_s_per_km >= medFast * 1.45
      );
      if (slowOrStubs.length >= 1) {
        intervalSource = 'pace_heuristic';
        for (const sp of splits) {
          const paceKmVal = sp.pace_s_per_km ?? null;
          if (sp.distance_m >= 80 && paceKmVal !== null && paceKmVal <= medFast * 1.25) {
            sp.split_role = 'work';
          } else {
            sp.split_role = paceKmVal === null || paceKmVal > 720 ? 'rest' : 'recovery';
          }
        }
        workSplits = splits.filter((sp) => sp.split_role === 'work');
      }
    }
  }

  const restSplits = splits.filter((sp) => sp.split_role !== 'work');
  let intervals: ActivityIntervalsSummary | null = null;
  // Require at least 2 real work reps AND at least 1 non-work rest/recovery lap so continuous runs stay continuous
  if (workSplits.length >= 2 && restSplits.length >= 1) {
    const workDistM = workSplits.reduce((acc, sp) => acc + sp.distance_m, 0);
    const workDurS = workSplits.reduce((acc, sp) => acc + sp.duration_s, 0);
    const restDistM = restSplits.reduce((acc, sp) => acc + sp.distance_m, 0);
    const restDurS = restSplits.reduce((acc, sp) => acc + sp.duration_s, 0);
    const workPaceKm = workDistM > 0 && workDurS > 0 ? Number((workDurS / (workDistM / 1000)).toFixed(1)) : null;
    const workPaceMi = workDistM > 0 && workDurS > 0 ? Number((workDurS / (workDistM / 1609.344)).toFixed(1)) : null;
    const fastKmVals = workSplits
      .map((sp) => sp.pace_s_per_km)
      .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);
    const fastestKm = fastKmVals.length > 0 ? Number(Math.min(...fastKmVals).toFixed(1)) : null;
    intervals = {
      work_count: workSplits.length,
      work_distance_m: Math.round(workDistM),
      work_duration_s: Number(workDurS.toFixed(1)),
      work_pace_s_per_km: workPaceKm,
      work_pace_s_per_mi: workPaceMi,
      fastest_rep_pace_s_per_km: fastestKm,
      fastest_rep_pace_s_per_mi: fastestKm != null ? Number((fastestKm * 1.609344).toFixed(1)) : null,
      rest_count: restSplits.length,
      rest_distance_m: Math.round(restDistM),
      rest_duration_s: Number(restDurS.toFixed(1)),
      source: intervalSource,
    };
  }

  const rawZones = Array.isArray(detailsObj.hr_zones)
    ? detailsObj.hr_zones
    : Array.isArray(root.hr_zones)
      ? root.hr_zones
      : Array.isArray(actObj.hr_zones)
        ? actObj.hr_zones
        : [];
  const hrZones: ActivityHrZone[] = rawZones
    .filter((z): z is Record<string, unknown> => Boolean(z) && typeof z === 'object')
    .map((z, idx) => ({
      zone_number: toFiniteNumber(z.zoneNumber ?? z.zone_number) ?? idx + 1,
      low_bpm: Math.round(toFiniteNumber(z.zoneLowBoundary ?? z.low_bpm) ?? 0),
      secs_in_zone: Math.round(toFiniteNumber(z.secsInZone ?? z.secs_in_zone) ?? 0),
    }))
    .sort((a, b) => a.zone_number - b.zone_number);

  const wRaw =
    detailsObj.weather && typeof detailsObj.weather === 'object' && !Array.isArray(detailsObj.weather)
      ? (detailsObj.weather as Record<string, unknown>)
      : root.weather && typeof root.weather === 'object' && !Array.isArray(root.weather)
        ? (root.weather as Record<string, unknown>)
        : null;
  let weather: ActivityWeather | null = null;
  if (wRaw) {
    const wt =
      wRaw.weatherTypeDTO && typeof wRaw.weatherTypeDTO === 'object'
        ? (wRaw.weatherTypeDTO as Record<string, unknown>)
        : null;
    weather = {
      temp_f: num(wRaw.temp, wRaw.temperature),
      apparent_temp_f: num(wRaw.apparentTemp, wRaw.feelsLike),
      humidity_pct: num(wRaw.relativeHumidity, wRaw.humidity),
      dew_point_f: num(wRaw.dewPoint),
      wind_mph: num(wRaw.windSpeed),
      wind_dir:
        typeof wRaw.windDirectionCompassPoint === 'string'
          ? wRaw.windDirectionCompassPoint.trim().toUpperCase() || null
          : null,
      condition:
        wt && typeof wt.desc === 'string'
          ? wt.desc.trim() || null
          : typeof wRaw.condition === 'string'
            ? wRaw.condition.trim() || null
            : null,
    };
  }

  return {
    activity_id: activityId,
    summary,
    splits,
    hr_zones: hrZones,
    power_zones: powerZones,
    weather,
    timeseries: parseTimeseriesPayload(timeseriesRaw),
    intervals,
  };
}

/**
 * Compute real 6-week average weekly miles and longest run from synced watch activities.
 */
export function computeVolumeFromActivities(activities: WatchActivity[]): VolumeProfile | null {
  const runActivities = activities.filter((a) => isRunningActivityType(a.activity_type));

  if (runActivities.length === 0) return null;

  let longestMiles = 0;
  let totalRecentMiles = 0;
  const nowMs = Date.now();
  const sixWeeksMs = 42 * 86400 * 1000;
  let earliestRecentMs = nowMs;

  for (const act of runActivities) {
    const miles = act.distance_m / 1609.344;
    if (miles > longestMiles) longestMiles = miles;
    const actMs = Date.parse(act.date);
    if (Number.isFinite(actMs) && nowMs - actMs <= sixWeeksMs) {
      totalRecentMiles += miles;
      if (actMs < earliestRecentMs) earliestRecentMs = actMs;
    }
  }

  const weeksCovered = Math.max(1, Math.min(6, (nowMs - earliestRecentMs) / (7 * 86400 * 1000)));
  const avgWeekly = totalRecentMiles > 0 ? totalRecentMiles / weeksCovered : longestMiles;

  return {
    longest_run_miles: Number(longestMiles.toFixed(2)),
    avg_weekly_miles: Number(avgWeekly.toFixed(1)),
  };
}

/**
 * Compute rolling 4-week average weekly running mileage and longest run strictly from Garmlink running activities.
 * Returns null if no valid running activities exist in the trailing 28-day window.
 */
export function compute4WeekRunningVolume(
  activities: WatchActivity[],
  nowMs: number = Date.now()
): VolumeProfile | null {
  const runActivities = activities.filter(
    (a) =>
      isRunningActivityType(a.activity_type) &&
      Number.isFinite(a.distance_m) &&
      a.distance_m > 0
  );

  if (runActivities.length === 0) return null;

  const fourWeeksMs = 28 * 86_400_000;
  const futureSkewMs = 86_400_000;
  let longestMiles = 0;
  let totalWindowMiles = 0;
  let countInWindow = 0;
  let earliestAnyMs = nowMs;

  for (const act of runActivities) {
    const actMs = Date.parse(act.date);
    if (!Number.isFinite(actMs)) continue;
    if (actMs < earliestAnyMs) earliestAnyMs = actMs;
    const ageMs = nowMs - actMs;
    if (ageMs >= -futureSkewMs && ageMs <= fourWeeksMs) {
      const miles = act.distance_m / 1609.344;
      totalWindowMiles += miles;
      countInWindow += 1;
      if (miles > longestMiles) longestMiles = miles;
    }
  }

  if (countInWindow === 0 || !Number.isFinite(totalWindowMiles) || totalWindowMiles <= 0) {
    return null;
  }

  const weeksCovered = Math.max(1, Math.min(4, (nowMs - earliestAnyMs) / (7 * 86_400_000)));
  const avgWeekly = totalWindowMiles / weeksCovered;

  if (!Number.isFinite(avgWeekly) || avgWeekly <= 0) return null;

  return {
    longest_run_miles: Number(longestMiles.toFixed(2)),
    avg_weekly_miles: Number(avgWeekly.toFixed(1)),
  };
}

/**
 * Longest running activity distance in meters over the trailing 90 days.
 * Returns null if no valid running activity exists in the 90-day window.
 */
export function computeLongestRecentRunM(
  activities: WatchActivity[],
  nowMs: number = Date.now()
): number | null {
  const ninetyDaysMs = 90 * 86_400_000;
  const futureSkewMs = 86_400_000;
  let longestM = 0;

  for (const act of activities) {
    if (!isRunningActivityType(act.activity_type)) continue;
    if (!Number.isFinite(act.distance_m) || act.distance_m <= 0) continue;
    const actMs = Date.parse(act.date);
    if (!Number.isFinite(actMs)) continue;
    const ageMs = nowMs - actMs;
    if (ageMs >= -futureSkewMs && ageMs <= ninetyDaysMs) {
      if (act.distance_m > longestM) longestM = act.distance_m;
    }
  }

  return longestM > 0 ? Math.round(longestM) : null;
}

/**
 * Extract structured JSON from an MCP tool call result block (supports both text JSON and structuredContent).
 */
export function unwrapMcpToolResult(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const rec = result as Record<string, unknown>;
  if (rec.structuredContent !== undefined) return rec.structuredContent;
  const content = rec.content;
  if (Array.isArray(content)) {
    const texts = content
      .map((item) =>
        item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string'
          ? String((item as Record<string, unknown>).text).trim()
          : ''
      )
      .filter(Boolean);
    if (texts.length === 0) return null;
    const combined = texts.join('\n').trim();
    try {
      return JSON.parse(combined);
    } catch {
      // Garmlink appends separate text note blocks (e.g. "refresh is still running") after the JSON block.
      for (const block of texts) {
        try {
          return JSON.parse(block);
        } catch {
          // Try next block
        }
      }
      return combined;
    }
  }
  return result;
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/** Strict running-activity classifier that excludes cycling, walking, hiking, swimming, skiing, and strength. */
export function isRunningActivityType(activityType: string | null | undefined): boolean {
  const t = String(activityType ?? '').toLowerCase().trim();
  if (!t) return false;
  if (/(cycl|bik|walk|hik|swim|ski|row|strength|yoga|pilates|elliptical|stair|golf|kayak|sup|surf|tennis|soccer|basketball)/.test(t)) {
    return false;
  }
  return /\b(running|run|trail_running|treadmill_running|track_running|street_running|virtual_run|ultra_run|jog|jogging|track|trail|treadmill)\b/.test(t) || t.includes('run');
}

function formatDurationHm(totalSeconds: number): string {
  const roundedMin = Math.round(totalSeconds / 60);
  return `${Math.floor(roundedMin / 60)}h ${String(roundedMin % 60).padStart(2, '0')}m`;
}

function sortRowsDesc(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  if (rows.length <= 1) return rows;
  return [...rows].sort((a, b) => {
    const da = rowDate(a) ?? (typeof a.captured_on === 'string' ? a.captured_on.slice(0, 10) : '');
    const db = rowDate(b) ?? (typeof b.captured_on === 'string' ? b.captured_on.slice(0, 10) : '');
    if (!da && !db) return 0;
    if (!da) return 1;
    if (!db) return -1;
    return db.localeCompare(da);
  });
}

export interface Vo2MaxReading {
  value: number;
  precise: number | null;
  date: string | null;
  source: 'training_status' | 'max_metrics' | 'activity';
}

function readGenericVo2(entry: unknown, fallbackDate: string | null, source: Vo2MaxReading['source']): Vo2MaxReading | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const rec = entry as Record<string, unknown>;
  const generic =
    rec.generic && typeof rec.generic === 'object' && !Array.isArray(rec.generic)
      ? (rec.generic as Record<string, unknown>)
      : null;
  if (!generic) return null;
  const sport = String(generic.sport ?? 'RUNNING').toUpperCase();
  if (/CYCL|BIK/.test(sport)) return null;

  const precise = inRange(toFiniteNumber(generic.vo2MaxPreciseValue), 20, 90);
  const val = inRange(toFiniteNumber(generic.vo2MaxValue), 20, 90);
  if (precise === null && val === null) return null;

  const date =
    (typeof generic.calendarDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(generic.calendarDate)
      ? generic.calendarDate.slice(0, 10)
      : null) ??
    rowDate(generic) ??
    rowDate(rec) ??
    fallbackDate;

  return {
    value: val !== null ? Math.round(val) : Math.round(precise!),
    precise: precise !== null ? Number(precise.toFixed(1)) : null,
    date,
    source,
  };
}

function extractTrainingStatusVo2Readings(raw: unknown): Vo2MaxReading[] {
  const unwrapped = unwrapMcpToolResult(raw);
  if (!unwrapped || typeof unwrapped !== 'object') return [];

  const rows: Record<string, unknown>[] = [];
  if (Array.isArray(unwrapped)) {
    for (const item of unwrapped) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        rows.push(item as Record<string, unknown>);
      }
    }
  } else {
    const rec = unwrapped as Record<string, unknown>;
    if (Array.isArray(rec.snapshots)) {
      for (const item of rec.snapshots) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          rows.push(item as Record<string, unknown>);
        }
      }
    } else if (Array.isArray(rec.data)) {
      for (const item of rec.data) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          rows.push(item as Record<string, unknown>);
        }
      }
    } else {
      rows.push(rec);
    }
  }

  const sorted = sortRowsDesc(rows);
  const out: Vo2MaxReading[] = [];
  for (const row of sorted) {
    const fallbackDate =
      rowDate(row) ??
      (typeof row.captured_on === 'string' && /^\d{4}-\d{2}-\d{2}/.test(row.captured_on)
        ? row.captured_on.slice(0, 10)
        : null);
    const dataObj =
      row.data && typeof row.data === 'object' && !Array.isArray(row.data)
        ? (row.data as Record<string, unknown>)
        : row;
    const mostRecent = dataObj.mostRecentVO2Max ?? row.mostRecentVO2Max;
    const reading = readGenericVo2(mostRecent, fallbackDate, 'training_status');
    if (reading) out.push(reading);
  }
  return out;
}

/**
 * Read running VO2max from the newest non-null `training_status` snapshot:
 * `data.mostRecentVO2Max.generic.vo2MaxValue` and `vo2MaxPreciseValue`.
 */
export function extractVo2MaxFromTrainingStatus(raw: unknown): Vo2MaxReading | null {
  return extractTrainingStatusVo2Readings(raw)[0] ?? null;
}

function extractMaxMetricsVo2Readings(raw: unknown): Vo2MaxReading[] {
  const unwrapped = unwrapMcpToolResult(raw);
  if (!unwrapped || typeof unwrapped !== 'object') return [];

  const out: Vo2MaxReading[] = [];
  const pushRow = (entry: unknown, fallbackDate: string | null) => {
    const r = readGenericVo2(entry, fallbackDate, 'max_metrics');
    if (r) out.push(r);
  };

  if (Array.isArray(unwrapped)) {
    const sorted = sortRowsDesc(
      unwrapped.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r))
    );
    for (const row of sorted) {
      const fallbackDate =
        rowDate(row) ??
        (typeof row.captured_on === 'string' && /^\d{4}-\d{2}-\d{2}/.test(row.captured_on)
          ? row.captured_on.slice(0, 10)
          : null);
      if (Array.isArray(row.data) && row.data.length > 0) {
        const innerRows = sortRowsDesc(
          row.data.filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object' && !Array.isArray(d))
        );
        for (const inner of innerRows) pushRow(inner, fallbackDate);
      } else {
        pushRow(row, fallbackDate);
      }
    }
    return out;
  }

  const obj = unwrapped as Record<string, unknown>;
  const objDate =
    rowDate(obj) ??
    (typeof obj.captured_on === 'string' && /^\d{4}-\d{2}-\d{2}/.test(obj.captured_on)
      ? obj.captured_on.slice(0, 10)
      : null);
  if (Array.isArray(obj.data) && obj.data.length > 0) {
    const innerRows = sortRowsDesc(
      obj.data.filter((d): d is Record<string, unknown> => Boolean(d) && typeof d === 'object' && !Array.isArray(d))
    );
    for (const inner of innerRows) pushRow(inner, objDate);
  } else {
    pushRow(obj, objDate);
  }
  return out;
}

/**
 * Read running VO2max strictly from the latest non-null Garmlink `max_metrics` snapshot:
 * `data[0].generic.vo2MaxPreciseValue` (fallback `data[0].generic.vo2MaxValue`).
 * Never reads cycling metrics or estimates from race predictions.
 */
export function extractVo2MaxFromMaxMetrics(raw: unknown): number | null {
  const first = extractMaxMetricsVo2Readings(raw)[0];
  if (!first) return null;
  return first.precise ?? first.value;
}

/** Extract dated running VO2max readings from synced running activities (`brief.vo2max`). */
function extractActivityVo2Readings(activities: WatchActivity[]): Vo2MaxReading[] {
  const runs = [...activities]
    .filter((a) => isRunningActivityType(a.activity_type))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const out: Vo2MaxReading[] = [];
  for (const act of runs) {
    const v = inRange(toFiniteNumber((act as WatchActivity & { vo2max?: number | null }).vo2max), 20, 90);
    if (v !== null) {
      out.push({
        value: Math.round(v),
        precise: Number(v.toFixed(1)),
        date: act.date ? act.date.slice(0, 10) : null,
        source: 'activity',
      });
    }
  }
  return out;
}

/**
 * Build a deduplicated, newest-first dated VO2max history combining
 * `training_status`, `max_metrics`, and running activity `brief.vo2max`.
 */
export function buildVo2MaxHistory(payloads: {
  trainingRaw?: unknown;
  maxMetricsRaw?: unknown;
  vo2maxRaw?: unknown;
  activities?: WatchActivity[];
}): Vo2MaxReading[] {
  const byDate = new Map<string, Vo2MaxReading>();
  const rank: Record<Vo2MaxReading['source'], number> = {
    training_status: 3,
    max_metrics: 2,
    activity: 1,
  };

  const add = (r: Vo2MaxReading) => {
    if (!r.date) return;
    const prev = byDate.get(r.date);
    if (!prev) {
      byDate.set(r.date, r);
      return;
    }
    const prevRank = rank[prev.source];
    const nextRank = rank[r.source];
    if (nextRank > prevRank) {
      byDate.set(r.date, r);
    } else if (nextRank === prevRank && prev.precise === null && r.precise !== null) {
      byDate.set(r.date, r);
    }
  };

  for (const r of extractTrainingStatusVo2Readings(payloads.trainingRaw)) add(r);
  for (const r of extractMaxMetricsVo2Readings(payloads.maxMetricsRaw ?? payloads.vo2maxRaw)) add(r);
  for (const r of extractActivityVo2Readings(payloads.activities ?? [])) add(r);

  return [...byDate.values()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}

function extractRunningVo2Max(obj: unknown): number | null {
  const fromMaxMetrics = extractVo2MaxFromMaxMetrics(obj);
  if (fromMaxMetrics !== null) return fromMaxMetrics;
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj)) {
    const sorted = sortRowsDesc(
      obj.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r))
    );
    for (const row of sorted) {
      const found = extractRunningVo2Max(row);
      if (found !== null) return found;
    }
    return null;
  }
  const rec = obj as Record<string, unknown>;
  if (rec.data !== undefined) {
    const inner = extractRunningVo2Max(rec.data);
    if (inner !== null) return inner;
  }
  if (rec.mostRecentVO2Max !== undefined) {
    const inner = extractRunningVo2Max(rec.mostRecentVO2Max);
    if (inner !== null) return inner;
  }
  // Prefer `generic` (RUNNING) explicitly and NEVER read `cycling`.
  if (rec.generic && typeof rec.generic === 'object') {
    const gen = rec.generic as Record<string, unknown>;
    const sport = String(gen.sport ?? 'RUNNING').toUpperCase();
    if (!/CYCL|BIK/.test(sport)) {
      const val = toFiniteNumber(gen.vo2MaxPreciseValue ?? gen.vo2MaxValue ?? gen.vo2_max ?? gen.vo2max);
      if (val !== null) return val;
    }
  }
  // Legacy flat objects (without cycling/generic wrappers)
  if (!('cycling' in rec) && !('generic' in rec)) {
    const sport = String(rec.sport ?? '').toUpperCase();
    if (!/CYCL|BIK/.test(sport)) {
      const val = toFiniteNumber(
        rec.vo2MaxPreciseValue ??
          rec.vo2max_running ??
          rec.vo2_max_running ??
          rec.running_vo2max ??
          rec.vo2max_precise ??
          rec.vo2MaxValue ??
          rec.vo2_max ??
          rec.vo2max
      );
      if (val !== null) return val;
    }
  }
  return null;
}

/**
 * Normalize activities returned from Garmlink MCP tools into RaceKit WatchActivity records.
 */
export function normalizeGarmlinkActivities(raw: unknown): WatchActivity[] {
  const payload = unwrapMcpToolResult(raw);
  let rows: unknown[] = [];

  if (Array.isArray(payload)) {
    rows = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    const candidate = obj.activities ?? obj.items ?? obj.data ?? obj.results;
    if (Array.isArray(candidate)) {
      rows = candidate;
    }
  }

  const out: WatchActivity[] = [];
  for (let i = 0; i < rows.length; i++) {
    const item = rows[i];
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const summary = (r.summaryDTO && typeof r.summaryDTO === 'object')
      ? (r.summaryDTO as Record<string, unknown>)
      : {};

    // Handle distance in meters or km/miles depending on Garmlink field names
    let distanceM =
      toFiniteNumber(r.distance_m) ??
      toFiniteNumber(r.distanceMeters) ??
      toFiniteNumber(r.distance) ??
      toFiniteNumber(summary.distance) ??
      toFiniteNumber(summary.distanceMeters) ??
      0;
    const distKm = toFiniteNumber(r.distance_km ?? r.distanceKm ?? summary.distanceKm);
    const distMi = toFiniteNumber(r.distance_miles ?? r.distanceMiles ?? summary.distanceMiles);
    if (distanceM === 0 && distKm) distanceM = distKm * 1000;
    if (distanceM === 0 && distMi) distanceM = distMi * 1609.344;

    const durationS =
      toFiniteNumber(r.duration_s) ??
      toFiniteNumber(r.durationSeconds) ??
      toFiniteNumber(r.duration) ??
      toFiniteNumber(summary.duration) ??
      toFiniteNumber(r.movingDuration) ??
      toFiniteNumber(summary.movingDuration) ??
      (toFiniteNumber(r.duration_min) ? toFiniteNumber(r.duration_min)! * 60 : 0);

    const rawType = r.activityType ?? summary.activityType ?? r.activity_type ?? r.type ?? r.sport;
    const typeKey =
      rawType && typeof rawType === 'object'
        ? String((rawType as Record<string, unknown>).typeKey ?? (rawType as Record<string, unknown>).name ?? 'running')
        : String(rawType ?? 'running');

    // garmlink_activities_list nests elevation in activity.brief.elevation_gain_m (meters)
    const brief = (r.brief && typeof r.brief === 'object' ? r.brief : {}) as Record<string, unknown>;
    const elevM = toFiniteNumber(
      brief.elevation_gain_m ??
      brief.elevation_gain ??
      brief.elevationGain ??
      r.elevationGain ??
      summary.elevationGain ??
      r.elevation_gain_m ??
      summary.elevation_gain_m ??
      r.elevation_gain ??
      summary.elevation_gain ??
      r.totalElevationGain ??
      summary.totalElevationGain ??
      r.totalAscent ??
      summary.totalAscent ??
      r.elevationGainMeters ??
      summary.elevationGainMeters ??
      r.ascent ??
      summary.ascent ??
      r.gain ??
      summary.gain
    );
    const elevFt = toFiniteNumber(
      r.elevation_gain_ft ??
      summary.elevation_gain_ft ??
      r.elevationGainFt ??
      summary.elevationGainFt ??
      r.elevationGainInFeet ??
      summary.elevationGainInFeet ??
      r.totalElevationGainInFeet
    );

    const dateRaw = String(
      [
        r.local_date,
        r.startTimeLocal,
        summary.startTimeLocal,
        r.start_time_local,
        r.startTimeGMT,
        summary.startTimeGMT,
        r.start_time,
        r.date,
      ].find((v) => typeof v === 'string' && v.trim().length > 0) ?? ''
    );

    const idVal =
      r.garmin_activity_id ??
      r.activityId ??
      summary.activityId ??
      r.activity_id ??
      r.garmin_id ??
      r.id ??
      `gm-${i}-${dateRaw}`;

    const computedElevFt = elevFt != null
      ? Math.round(elevFt)
      : elevM != null
        ? Math.round(elevM * 3.28084)
        : null;

    const avgHr = toFiniteNumber(
      r.averageHR ?? summary.averageHR ?? r.average_hr ?? r.avg_hr ?? r.avgHr ?? brief.avg_hr
    );
    const maxHr = toFiniteNumber(
      r.maxHR ?? summary.maxHR ?? r.max_hr ?? r.maxHr ?? brief.max_hr ?? brief.maxHR
    );
    const avgCadence = toFiniteNumber(
      r.averageRunningCadenceInStepsPerMinute ??
        summary.averageRunningCadenceInStepsPerMinute ??
        r.avg_cadence ??
        r.averageCadence ??
        r.cadence ??
        brief.avg_run_cadence_spm ??
        brief.avg_cadence ??
        brief.cadence
    );

    const actVo2 = inRange(
      toFiniteNumber(brief.vo2max ?? r.vo2max ?? r.vO2MaxValue ?? summary.vO2MaxValue),
      20,
      90
    );

    const normalizedAct: WatchActivity & { vo2max?: number | null } = {
      id: `garmin-${String(idVal).replace(/^garmin-/, '')}`,
      name: String(r.activityName ?? summary.activityName ?? r.activity_name ?? r.name ?? r.title ?? 'Garmin Activity'),
      date: dateRaw ? dateRaw.slice(0, 10) : new Date().toISOString().slice(0, 10),
      activity_type: typeKey,
      distance_m: Math.round(distanceM),
      duration_s: Math.round(durationS),
      avg_hr: avgHr != null ? Math.round(avgHr) : null,
      max_hr: maxHr != null ? Math.round(maxHr) : null,
      elevation_gain_ft: computedElevFt ?? 0,
      avg_cadence: avgCadence != null ? Math.round(avgCadence) : null,
      source: 'garmlink_mcp',
      source_label: 'Garmlink MCP',
      ...(actVo2 !== null ? { vo2max: Number(actVo2.toFixed(1)) } : {}),
    };
    out.push(normalizedAct);
  }

  return out
    .filter((a) => a.distance_m > 0 || a.duration_s > 0)
    .sort((a, b) => b.date.localeCompare(a.date));
}

function normalizeHrvStatus(raw: unknown): HrvStatus {
  const s = String(raw ?? 'BALANCED').toUpperCase();
  if (s.includes('POOR')) return 'POOR';
  if (s.includes('UNBALANCED')) return 'UNBALANCED';
  if (s.includes('LOW')) return 'LOW';
  return 'BALANCED';
}

function findFirstNumberDeep(obj: unknown, keys: string[], depth = 0): number | null {
  if (!obj || typeof obj !== 'object' || depth > 7) return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findFirstNumberDeep(item, keys, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    if (rec[k] !== undefined && rec[k] !== null) {
      const n = toFiniteNumber(rec[k]);
      if (n !== null) return n;
    }
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      const found = findFirstNumberDeep(val, keys, depth + 1);
      if (found !== null) return found;
    }
  }
  return null;
}

function findFirstStringDeep(obj: unknown, keys: string[], depth = 0): string | null {
  if (!obj || typeof obj !== 'object' || depth > 7) return null;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findFirstStringDeep(item, keys, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const rec = obj as Record<string, unknown>;
  for (const k of keys) {
    if (typeof rec[k] === 'string' && rec[k].trim()) return rec[k].trim();
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      const found = findFirstStringDeep(val, keys, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Combine multiple Garmlink MCP health/physiology tool results into one clean HealthSnapshot.
 * Sorts every dated array newest-first, scopes current-day fields strictly to `snapshotDate`
 * (never stealing yesterday's HRV/sleep/resting HR onto today), keeps unknown baselines null,
 * and falls back to the legacy pool only for undated single-object payloads.
 */
export function normalizeGarmlinkHealth(
  payloads: Record<string, unknown>,
  activities: WatchActivity[] = [],
  anchorDate?: string
): (HealthSnapshot & {
  vo2max_display?: number | null;
  vo2max_precise?: number | null;
  vo2max_date?: string | null;
  vo2max_history?: Vo2MaxReading[];
}) | null {
  const unwrapped = Object.values(payloads)
    .map((p) => unwrapMcpToolResult(p))
    .filter((p) => p !== null && p !== undefined);

  if (unwrapped.length === 0) return null;

  const hrvRows = sortRowsDesc(rowsOf(payloads.hrvRaw ?? payloads.hrv));
  const sleepRows = sortRowsDesc(rowsOf(payloads.sleepRaw ?? payloads.sleep));
  const summaryRows = sortRowsDesc(rowsOf(payloads.summaryRaw ?? payloads.daily));
  const batteryRows = sortRowsDesc(rowsOf(payloads.batteryRaw ?? payloads.battery));
  const trainingRawUnwrapped = unwrapMcpToolResult(payloads.trainingRaw ?? payloads.training);
  const trainingRows = Array.isArray(trainingRawUnwrapped)
    ? sortRowsDesc(
        trainingRawUnwrapped.filter(
          (r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r)
        )
      )
    : [];
  const trainingObj = trainingRows.length > 0 ? trainingRows[0] : trainingRawUnwrapped;

  const hasPos = (r: Record<string, unknown>, keys: string[]): boolean => {
    const v = rowNum(r, keys);
    return v !== null && v > 0;
  };
  const hasSummarySignal = (r: Record<string, unknown>): boolean =>
    hasPos(r, [
      'bodyBatteryMostRecentValue', 'body_battery', 'bodyBattery',
      'bodyBatteryHighestValue', 'bb_highest', 'bodyBatteryAtWakeTime', 'bb_at_wake',
      'bodyBatteryChargedValue', 'bb_charged',
      'restingHeartRate', 'resting_hr', 'restingHr', 'minAvgHeartRate',
      'totalSteps', 'steps', 'activeKilocalories', 'active_calories',
    ]) ||
    inRange(rowNum(r, ['averageStressLevel', 'stress_avg', 'avgStressLevel']), 1, 100) !== null;
  const hasSleepSignal = (r: Record<string, unknown>): boolean =>
    hasPos(r, [
      'sleepTimeSeconds', 'sleep_seconds', 'totalSleepSeconds', 'durationInSeconds',
      'total_min', 'total_sleep_min', 'sleep_hours', 'sleepHours',
      'sleepScore', 'sleep_score', 'overallScore', 'score', 'overnight_hrv',
    ]);
  const hasHrvSignal = (r: Record<string, unknown>): boolean =>
    hasPos(r, ['lastNightAvg', 'last_night_avg', 'hrv_last_night', 'lastNight', 'overnightAvg']);
  const hasBatterySignal = (r: Record<string, unknown>): boolean =>
    hasPos(r, [
      'body_battery', 'bodyBattery', 'bodyBatteryMostRecentValue',
      'bodyBatteryHighestValue', 'bb_highest', 'bodyBatteryAtWakeTime', 'bb_at_wake',
      'charged', 'drained', 'bb_charged', 'bb_drained', 'chargedValue', 'drainedValue',
    ]);

  const firstMeasuredDate = (
    rows: Record<string, unknown>[],
    pred: (r: Record<string, unknown>) => boolean
  ): string | null => {
    const hit = rows.find((r) => rowDate(r) !== null && pred(r));
    return hit ? rowDate(hit) : null;
  };

  const measuredDates = [
    firstMeasuredDate(summaryRows, hasSummarySignal),
    firstMeasuredDate(sleepRows, hasSleepSignal),
    firstMeasuredDate(hrvRows, hasHrvSignal),
    firstMeasuredDate(batteryRows, hasBatterySignal),
  ].filter((d): d is string => Boolean(d));
  measuredDates.sort((a, b) => b.localeCompare(a));

  const fallbackDates = [
    summaryRows[0] ? rowDate(summaryRows[0]) : null,
    sleepRows[0] ? rowDate(sleepRows[0]) : null,
    hrvRows[0] ? rowDate(hrvRows[0]) : null,
    batteryRows[0] ? rowDate(batteryRows[0]) : null,
  ].filter((d): d is string => Boolean(d));
  fallbackDates.sort((a, b) => b.localeCompare(a));

  const snapshotDate =
    measuredDates[0] ?? fallbackDates[0] ?? anchorDate ?? new Date().toISOString().slice(0, 10);

  const pickForDate = (rows: Record<string, unknown>[]): Record<string, unknown> | null => {
    if (rows.length === 0) return null;
    const dated = rows.some((r) => rowDate(r) !== null);
    if (!dated) return rows[0];
    return rows.find((r) => rowDate(r) === snapshotDate) ?? null;
  };

  const summaryToday = pickForDate(summaryRows);
  const sleepToday = pickForDate(sleepRows);
  const hrvToday = pickForDate(hrvRows);
  const batteryToday = pickForDate(batteryRows);

  const maxMetricsRaw =
    payloads.maxMetricsRaw ?? payloads.max_metrics ?? payloads.vo2maxRaw ?? payloads.vo2max;
  const tsVo2Reading = extractVo2MaxFromTrainingStatus(payloads.trainingRaw ?? payloads.training);
  const mmVo2Reading = extractMaxMetricsVo2Readings(maxMetricsRaw)[0] ?? null;
  const actVo2Reading = extractActivityVo2Readings(activities)[0] ?? null;
  const vo2Reading = tsVo2Reading ?? mmVo2Reading ?? actVo2Reading;
  const vo2max =
    vo2Reading !== null
      ? (vo2Reading.precise ?? vo2Reading.value)
      : extractRunningVo2Max(summaryToday) ?? extractRunningVo2Max(unwrapped);
  const vo2maxHistory = buildVo2MaxHistory({
    trainingRaw: payloads.trainingRaw ?? payloads.training,
    maxMetricsRaw,
    activities,
  });

  // Never steal yesterday's HRV when today's row omits `last_night_avg` or today wasn't worn.
  const hrvLastNight = hrvToday
    ? rowNum(hrvToday, ['lastNightAvg', 'last_night_avg', 'hrv_last_night', 'lastNight', 'overnightAvg']) ??
      (sleepToday ? rowNum(sleepToday, ['overnight_hrv']) : null)
    : sleepToday
      ? rowNum(sleepToday, ['overnight_hrv'])
      : null;

  const hrvWeekly =
    (hrvToday ? rowNum(hrvToday, ['weeklyAvg', 'weekly_avg', 'hrv_weekly_avg']) : null) ??
    (!hrvRows.some((r) => rowDate(r) !== null)
      ? findFirstNumberDeep(hrvRows, ['weeklyAvg', 'weekly_avg', 'hrv_weekly_avg'])
      : null);
  const hrvLow =
    (hrvToday ? rowNum(hrvToday, ['balancedLow', 'baseline_low', 'hrv_baseline_low']) : null) ??
    (hrvRows[0] ? rowNum(hrvRows[0], ['balancedLow', 'baseline_low', 'hrv_baseline_low']) : null);
  const hrvHigh =
    (hrvToday ? rowNum(hrvToday, ['balancedUpper', 'baseline_high', 'hrv_baseline_high']) : null) ??
    (hrvRows[0] ? rowNum(hrvRows[0], ['balancedUpper', 'baseline_high', 'hrv_baseline_high']) : null);
  const hrvStatusStr =
    (hrvToday ? findFirstStringDeep(hrvToday, ['hrvStatus', 'hrv_status', 'status']) : null) ??
    (sleepToday ? findFirstStringDeep(sleepToday, ['hrvStatus', 'hrv_status']) : null);

  const sleepScore = sleepToday
    ? rowNum(sleepToday, ['sleepScore', 'sleep_score', 'overallScore', 'score'])
    : null;

  const totalSleepMinRaw = sleepToday ? rowNum(sleepToday, ['total_min', 'total_sleep_min']) : null;
  const sleepSeconds = sleepToday
    ? rowNum(sleepToday, ['sleepTimeSeconds', 'sleep_seconds', 'totalSleepSeconds', 'durationInSeconds']) ??
      (totalSleepMinRaw !== null && totalSleepMinRaw > 0 ? Math.round(totalSleepMinRaw * 60) : null)
    : null;
  const sleepHoursRaw = sleepToday ? rowNum(sleepToday, ['sleep_hours', 'sleepHours']) : null;
  const sleepHours =
    sleepHoursRaw !== null
      ? Number(sleepHoursRaw.toFixed(1))
      : sleepSeconds !== null
        ? Number((sleepSeconds / 3600).toFixed(1))
        : null;

  const bbHighest = summaryToday ? rowNum(summaryToday, ['bodyBatteryHighestValue', 'bb_highest']) : null;
  const bbWake = summaryToday ? rowNum(summaryToday, ['bodyBatteryAtWakeTime', 'bb_at_wake']) : null;
  const bbCharged =
    (summaryToday ? rowNum(summaryToday, ['bodyBatteryChargedValue', 'bb_charged']) : null) ??
    (batteryToday ? rowNum(batteryToday, ['charged']) : null);
  const bbDrained =
    (summaryToday ? rowNum(summaryToday, ['bodyBatteryDrainedValue', 'bb_drained']) : null) ??
    (batteryToday ? rowNum(batteryToday, ['drained']) : null);
  const bodyBattery =
    (summaryToday
      ? rowNum(summaryToday, ['bodyBatteryMostRecentValue', 'body_battery', 'bodyBattery', 'chargedValue'])
      : null) ??
    bbHighest ??
    bbWake;

  const restingHr =
    (summaryToday ? rowNum(summaryToday, ['restingHeartRate', 'resting_hr', 'restingHr', 'minAvgHeartRate']) : null) ??
    (sleepToday ? rowNum(sleepToday, ['restingHeartRate', 'resting_hr', 'restingHr']) : null);
  const restingHr7d = summaryToday
    ? rowNum(summaryToday, ['lastSevenDaysAvgRestingHeartRate', 'resting_hr_avg_7d', 'avgRestingHeartRate'])
    : null;
  // Guard Garmin stress sentinel values (-1 / -2 = not measured)
  const stressAvg = inRange(
    summaryToday ? rowNum(summaryToday, ['averageStressLevel', 'stress_avg', 'avgStressLevel']) : null,
    0,
    100
  );

  const loadLow = findFirstNumberDeep(trainingObj, ['monthlyLoadAerobicLow', 'load_aerobic_low', 'aerobicLow']);
  const loadHigh = findFirstNumberDeep(trainingObj, ['monthlyLoadAerobicHigh', 'load_aerobic_high', 'aerobicHigh']);
  const loadAnaerobic = findFirstNumberDeep(trainingObj, ['monthlyLoadAnaerobic', 'load_anaerobic', 'anaerobic']);
  const loadLowMin = findFirstNumberDeep(trainingObj, ['monthlyLoadAerobicLowTargetMin', 'load_aerobic_low_min']);
  const loadLowMax = findFirstNumberDeep(trainingObj, ['monthlyLoadAerobicLowTargetMax', 'load_aerobic_low_max']);
  const loadHighMin = findFirstNumberDeep(trainingObj, ['monthlyLoadAerobicHighTargetMin', 'load_aerobic_high_min']);
  const loadHighMax = findFirstNumberDeep(trainingObj, ['monthlyLoadAerobicHighTargetMax', 'load_aerobic_high_max']);
  const loadAnaMin = findFirstNumberDeep(trainingObj, ['monthlyLoadAnaerobicTargetMin', 'load_anaerobic_min']);
  const loadAnaMax = findFirstNumberDeep(trainingObj, ['monthlyLoadAnaerobicTargetMax', 'load_anaerobic_max']);
  const trainingStatusPhrase = findFirstStringDeep(trainingObj, ['trainingStatusFeedbackPhrase', 'training_status_phrase']);
  const trainingBalanceFeedback = findFirstStringDeep(trainingObj, ['trainingBalanceFeedbackPhrase', 'training_balance_feedback']);
  const acwrStatus = findFirstStringDeep(trainingObj, ['acwrStatus', 'acwr_status']);
  const acuteLoad = findFirstNumberDeep(trainingObj, ['dailyTrainingLoadAcute', 'acute_load', 'acuteTrainingLoad']);
  const chronicLoad = findFirstNumberDeep(trainingObj, ['dailyTrainingLoadChronic', 'chronic_load', 'chronicTrainingLoad']);
  const acwrRatio = findFirstNumberDeep(trainingObj, ['dailyAcuteChronicWorkloadRatio', 'acwr_ratio', 'acwr']);

  const deepMinRaw = sleepToday ? rowNum(sleepToday, ['deep_min']) : null;
  const lightMinRaw = sleepToday ? rowNum(sleepToday, ['light_min']) : null;
  const remMinRaw = sleepToday ? rowNum(sleepToday, ['rem_min']) : null;
  const awakeMinRaw = sleepToday ? rowNum(sleepToday, ['awake_min']) : null;
  const deepS = sleepToday
    ? rowNum(sleepToday, ['deepSleepSeconds', 'deep_sleep_s']) ?? (deepMinRaw !== null ? Math.round(deepMinRaw * 60) : null)
    : null;
  const lightS = sleepToday
    ? rowNum(sleepToday, ['lightSleepSeconds', 'light_sleep_s']) ?? (lightMinRaw !== null ? Math.round(lightMinRaw * 60) : null)
    : null;
  const remS = sleepToday
    ? rowNum(sleepToday, ['remSleepSeconds', 'rem_sleep_s']) ?? (remMinRaw !== null ? Math.round(remMinRaw * 60) : null)
    : null;
  const awakeS = sleepToday
    ? rowNum(sleepToday, ['awakeSleepSeconds', 'awake_sleep_s']) ?? (awakeMinRaw !== null ? Math.round(awakeMinRaw * 60) : null)
    : null;

  const totSleepSec = sleepSeconds ?? (sleepHours ? Math.round(sleepHours * 3600) : null);
  const sleepTimeFmt = totSleepSec ? formatDurationHm(totSleepSec) : undefined;

  // Compute consecutive run days anchored to snapshotDate (never drifting with UTC clock).
  const runDates = new Set(
    activities
      .filter((a) => isRunningActivityType(a.activity_type) && a.distance_m >= 500)
      .map((a) => a.date)
  );
  let consecutiveRunDays = 0;
  const [y, m, d] = snapshotDate.split('-').map(Number);
  const cursor = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
  for (let i = 0; i < 14; i++) {
    const key = cursor.toISOString().slice(0, 10);
    if (runDates.has(key)) {
      consecutiveRunDays += 1;
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    } else if (i === 0) {
      cursor.setUTCDate(cursor.getUTCDate() - 1);
    } else {
      break;
    }
  }

  const hasAnyMetric =
    vo2max !== null ||
    hrvLastNight !== null ||
    hrvWeekly !== null ||
    sleepScore !== null ||
    totSleepSec !== null ||
    bodyBattery !== null ||
    restingHr !== null ||
    loadLow !== null;

  if (!hasAnyMetric) return null;

  return {
    date: snapshotDate,
    vo2max: vo2max !== null ? Number(vo2max.toFixed(1)) : null,
    ...(vo2Reading
      ? {
          vo2max_display: vo2Reading.value,
          vo2max_precise: vo2Reading.precise,
          vo2max_date: vo2Reading.date,
        }
      : {}),
    ...(vo2maxHistory.length > 0 ? { vo2max_history: vo2maxHistory } : {}),
    hrv_last_night: hrvLastNight !== null ? Math.round(hrvLastNight) : null,
    hrv_weekly_avg: hrvWeekly !== null ? Math.round(hrvWeekly) : null,
    hrv_status: normalizeHrvStatus(hrvStatusStr),
    hrv_baseline_low: hrvLow !== null ? Math.round(hrvLow) : null,
    hrv_baseline_high: hrvHigh !== null ? Math.round(hrvHigh) : null,
    sleep_score: sleepScore !== null ? Math.round(sleepScore) : null,
    sleep_hours: sleepHours,
    sleep_seconds: totSleepSec,
    sleep_time_fmt: sleepTimeFmt,
    deep_sleep_s: deepS,
    light_sleep_s: lightS,
    rem_sleep_s: remS,
    awake_sleep_s: awakeS,
    deep_min: deepS !== null ? Math.round(deepS / 60) : undefined,
    light_min: lightS !== null ? Math.round(lightS / 60) : undefined,
    rem_min: remS !== null ? Math.round(remS / 60) : undefined,
    awake_min: awakeS !== null ? Math.round(awakeS / 60) : undefined,
    body_battery: bodyBattery !== null ? Math.round(bodyBattery) : null,
    bb_highest: bbHighest !== null ? Math.round(bbHighest) : null,
    bb_at_wake: bbWake !== null ? Math.round(bbWake) : null,
    bb_charged: bbCharged !== null ? Math.round(bbCharged) : null,
    bb_drained: bbDrained !== null ? Math.round(bbDrained) : null,
    resting_hr: restingHr !== null ? Math.round(restingHr) : null,
    resting_hr_avg_7d: restingHr7d !== null ? Math.round(restingHr7d) : null,
    stress_avg: stressAvg !== null ? Math.round(stressAvg) : null,
    load_anaerobic: loadAnaerobic !== null ? Math.round(loadAnaerobic) : null,
    load_aerobic_low: loadLow !== null ? Math.round(loadLow) : null,
    load_aerobic_high: loadHigh !== null ? Math.round(loadHigh) : null,
    load_aerobic_low_min: loadLowMin !== null ? Math.round(loadLowMin) : undefined,
    load_aerobic_low_max: loadLowMax !== null ? Math.round(loadLowMax) : undefined,
    load_aerobic_high_min: loadHighMin !== null ? Math.round(loadHighMin) : undefined,
    load_aerobic_high_max: loadHighMax !== null ? Math.round(loadHighMax) : undefined,
    load_anaerobic_min: loadAnaMin !== null ? Math.round(loadAnaMin) : undefined,
    load_anaerobic_max: loadAnaMax !== null ? Math.round(loadAnaMax) : undefined,
    training_status_phrase: trainingStatusPhrase ?? undefined,
    training_balance_feedback: trainingBalanceFeedback ?? undefined,
    acwr_status: acwrStatus ?? undefined,
    acute_load: acuteLoad !== null ? Math.round(acuteLoad) : null,
    chronic_load: chronicLoad !== null ? Math.round(chronicLoad) : null,
    acwr_ratio: acwrRatio !== null ? Number(acwrRatio.toFixed(2)) : null,
    consecutive_run_days: consecutiveRunDays,
    source: 'garmlink_mcp',
    synced_at: new Date().toISOString(),
  };
}

const GARMIN_PR_DIST_MAP: Record<number, { distance_m: number; label: string }> = {
  1: { distance_m: 1000, label: '1K' },
  2: { distance_m: 1609.344, label: '1 Mile' },
  3: { distance_m: 5000, label: '5K' },
  4: { distance_m: 10000, label: '10K' },
  5: { distance_m: 21097.5, label: 'Half Marathon' },
  6: { distance_m: 42195, label: 'Marathon' },
};

function findPrRows(obj: unknown, depth = 0): unknown[] | null {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  if (Array.isArray(obj)) {
    const isPrArray = obj.some(
      (it) =>
        it &&
        typeof it === 'object' &&
        !Array.isArray(it) &&
        ((it as Record<string, unknown>).typeId !== undefined ||
          (it as Record<string, unknown>).type_id !== undefined)
    );
    if (isPrArray) return obj;
    // Sort dated snapshot arrays descending so the newest snapshot wins
    const sorted = sortRowsDesc(
      obj.filter((it): it is Record<string, unknown> => Boolean(it) && typeof it === 'object' && !Array.isArray(it))
    );
    const list = sorted.length === obj.length ? sorted : obj;
    for (const item of list) {
      const found = findPrRows(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const rec = obj as Record<string, unknown>;
  if (Array.isArray(rec.snapshots) && rec.snapshots.length > 0) {
    const snaps = sortRowsDesc(
      rec.snapshots.filter(
        (s): s is Record<string, unknown> => Boolean(s) && typeof s === 'object' && !Array.isArray(s)
      )
    );
    const first = snaps[0] ?? rec.snapshots[0];
    if (first && typeof first === 'object' && Array.isArray((first as Record<string, unknown>).data)) {
      return (first as Record<string, unknown>).data as unknown[];
    }
  }
  for (const val of Object.values(rec)) {
    if (val && typeof val === 'object') {
      const found = findPrRows(val, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Garmin "Longest Run" personal record (typeId 7, value in meters) from the latest PR snapshot.
 */
export function extractLongestRunPr(raw: unknown): { distance_m: number; date: string | null } | null {
  const rows = findPrRows(unwrapMcpToolResult(raw)) ?? [];
  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (toFiniteNumber(r.typeId ?? r.type_id) !== 7) continue;
    const meters = toFiniteNumber(r.value ?? r.value_raw ?? r.prValue ?? r.distance_m);
    if (meters && meters > 100) {
      const dateRaw = String(
        r.actStartDateTimeInGMTFormatted ?? r.prStartTimeGmtFormatted ?? r.date_gmt ?? r.date ?? ''
      );
      return { distance_m: meters, date: dateRaw ? dateRaw.slice(0, 10) : null };
    }
  }
  return null;
}

/**
 * Normalize Personal Records returned by Garmlink MCP into RaceKit Effort records.
 */
export function normalizeGarmlinkPrs(raw: unknown): Effort[] {
  const payload = unwrapMcpToolResult(raw);
  // Garmlink returns snapshots (newest first), each holding the PR rows in `data[]`.
  // Depth-first search finds the latest snapshot's rows; flat arrays of PR rows also match.
  let rows: unknown[] = findPrRows(payload) ?? [];
  if (rows.length === 0) {
    if (Array.isArray(payload)) {
      rows = payload;
    } else if (payload && typeof payload === 'object') {
      const obj = payload as Record<string, unknown>;
      const candidate = obj.personal_records ?? obj.personalRecords ?? obj.records ?? obj.items ?? obj.data;
      if (Array.isArray(candidate)) rows = candidate;
    }
  }

  const out: Effort[] = [];
  for (let i = 0; i < rows.length; i++) {
    const item = rows[i];
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const rawStatus = r.status;
    if (rawStatus !== undefined && rawStatus !== null && String(rawStatus).trim() !== '') {
      if (String(rawStatus).toUpperCase().trim() !== 'ACCEPTED') continue;
    }
    const rawActType = r.activityType ?? r.activity_type;
    if (rawActType !== undefined && rawActType !== null && String(rawActType).trim() !== '') {
      const typeStr =
        typeof rawActType === 'object'
          ? String((rawActType as Record<string, unknown>).typeKey ?? (rawActType as Record<string, unknown>).name ?? '')
          : String(rawActType);
      if (typeStr && !isRunningActivityType(typeStr)) continue;
    }
    const typeId = toFiniteNumber(r.typeId ?? r.type_id);
    let distM: number | null = null;
    let label = '';

    if (typeId && GARMIN_PR_DIST_MAP[typeId]) {
      distM = GARMIN_PR_DIST_MAP[typeId].distance_m;
      label = GARMIN_PR_DIST_MAP[typeId].label;
    } else {
      const nameStr = String(r.pr_name ?? r.typeKey ?? r.personalRecordType ?? r.label ?? '').toLowerCase().trim();
      if (/\b1\s?_?k(m)?\b/.test(nameStr)) {
        distM = 1000;
        label = '1K';
      } else if (/^(?:fastest[\s_-]*)?(?:1[\s_-]*)?mile$/.test(nameStr) || /\b1[\s_-]*mile\b/.test(nameStr)) {
        distM = 1609.344;
        label = '1 Mile';
      } else if (/\b5\s?_?k(m)?\b/.test(nameStr)) {
        distM = 5000;
        label = '5K';
      } else if (/\b10\s?_?k(m)?\b/.test(nameStr)) {
        distM = 10000;
        label = '10K';
      } else if (/\bhalf[\s_-]*marathon\b/.test(nameStr)) {
        distM = 21097.5;
        label = 'Half Marathon';
      } else if (/\bmarathon\b/.test(nameStr) && !/half|ultra|quarter|mini/.test(nameStr)) {
        distM = 42195;
        label = 'Marathon';
      }
    }

    const timeS = toFiniteNumber(r.value ?? r.value_raw ?? r.prValue ?? r.time_s);
    if (distM && timeS && timeS > 30) {
      let dateRaw = String(
        r.activityStartDateTimeLocalFormatted ??
          r.actStartDateTimeInGMTFormatted ??
          r.prStartTimeGmtFormatted ??
          r.date_gmt ??
          r.date ??
          ''
      );
      if (!dateRaw) {
        const tsMs = toFiniteNumber(r.prStartTimeLocal ?? r.prStartTimeGmt);
        if (tsMs !== null && tsMs > 946_684_800_000) {
          dateRaw = new Date(tsMs).toISOString();
        }
      }
      out.push({
        id: `gm-pr-${label.toLowerCase().replace(/\s+/g, '-')}`,
        distance_m: distM,
        time_s: Number(timeS.toFixed(2)),
        date: dateRaw ? dateRaw.slice(0, 10) : new Date().toISOString().slice(0, 10),
        source: 'garmlink_pr',
        label,
      });
    }
  }
  return out;
}

// ── Extended Garmlink metrics (readiness, SpO2, daily rollup, LT, zones, fitness age) ──

function rowsOf(raw: unknown): Record<string, unknown>[] {
  const payload = unwrapMcpToolResult(raw);
  if (!payload || typeof payload !== 'object') return [];
  const asRows = (arr: unknown[]) =>
    arr.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r));
  if (Array.isArray(payload)) return asRows(payload);
  const obj = payload as Record<string, unknown>;
  for (const key of ['days', 'data', 'items', 'rows', 'results', 'records', 'snapshots']) {
    if (Array.isArray(obj[key])) return asRows(obj[key] as unknown[]);
  }
  for (const val of Object.values(obj)) {
    if (Array.isArray(val) && val.length > 0 && val[0] && typeof val[0] === 'object') return asRows(val);
  }
  return [obj];
}

/** First non-null numeric value for any of `keys`, scanning the newest `maxRows` rows. */
function pickNum(rows: Record<string, unknown>[], keys: string[], maxRows = 3): number | null {
  for (const row of rows.slice(0, maxRows)) {
    for (const k of keys) {
      const n = toFiniteNumber(row[k]);
      if (n !== null) return n;
    }
    const deep = findFirstNumberDeep(row, keys);
    if (deep !== null) return deep;
  }
  return null;
}

function pickStr(rows: Record<string, unknown>[], keys: string[], maxRows = 1): string | null {
  for (const row of rows.slice(0, maxRows)) {
    const found = findFirstStringDeep(row, keys);
    if (found) return found;
  }
  return null;
}

interface ZoneCandidate {
  path: string;
  zones: GarminZone[];
  sport: string;
  ftp: number | null;
}

function collectZoneCandidates(obj: unknown, path = '', out: ZoneCandidate[] = [], depth = 0): ZoneCandidate[] {
  if (!obj || typeof obj !== 'object' || depth > 6) return out;
  if (Array.isArray(obj)) {
    // Shape B: [{ zone: 1, low: .., high: .. }, ...]
    const zoneRows = obj.filter(
      (it): it is Record<string, unknown> =>
        Boolean(it) &&
        typeof it === 'object' &&
        toFiniteNumber((it as any).zone ?? (it as any).number ?? (it as any).zoneNumber) !== null
    );
    if (zoneRows.length >= 3 && zoneRows.length === obj.length) {
      const zones = zoneRows
        .map((z) => ({
          zone: Number(z.zone ?? z.number ?? z.zoneNumber),
          low: toFiniteNumber(z.low ?? z.min ?? z.floor ?? z.from ?? z.low_watts ?? z.low_bpm ?? z.zoneLowBoundary),
          high: toFiniteNumber(z.high ?? z.max ?? z.ceiling ?? z.to ?? z.high_watts ?? z.high_bpm ?? z.zoneHighBoundary),
        }))
        .sort((a, b) => a.zone - b.zone);
      out.push({ path, zones, sport: '', ftp: null });
      return out;
    }
    for (const item of obj) collectZoneCandidates(item, path, out, depth + 1);
    return out;
  }
  const rec = obj as Record<string, unknown>;
  // Shape A (raw Garmin): { sport, zone1Floor..zone5Floor, maxHeartRateUsed | functionalThresholdPower }
  const floors = [1, 2, 3, 4, 5].map((i) =>
    toFiniteNumber(rec[`zone${i}Floor`] ?? rec[`zone${i}_floor`] ?? rec[`zone_${i}_floor`])
  );
  if (floors.filter((f) => f !== null).length >= 3) {
    const top = toFiniteNumber(rec.maxHeartRateUsed ?? rec.max_heart_rate_used ?? rec.max_hr);
    const zones: GarminZone[] = floors.map((f, i) => ({
      zone: i + 1,
      low: f,
      high: i < 4 ? (floors[i + 1] !== null ? floors[i + 1]! - 1 : null) : top,
    }));
    const ftp = toFiniteNumber(rec.functionalThresholdPower ?? rec.functional_threshold_power ?? rec.ftp);
    const isPower = ftp !== null || /power/i.test(path);
    out.push({
      path: isPower ? `${path}.power` : `${path}.heart`,
      zones,
      sport: String(rec.sport ?? rec.sport_type ?? ''),
      ftp,
    });
  }
  for (const [key, val] of Object.entries(rec)) {
    if (val && typeof val === 'object') collectZoneCandidates(val, `${path}.${key}`, out, depth + 1);
  }
  return out;
}

function chooseZones(cands: ZoneCandidate[], kind: 'power' | 'heart'): ZoneCandidate | null {
  const pool = cands.filter((c) =>
    kind === 'power' ? /power/i.test(c.path) : /heart|hr/i.test(c.path) && !/power/i.test(c.path)
  );
  const notCycling = pool.filter((c) => !/cycl|bik/i.test(`${c.sport} ${c.path}`));
  return (
    notCycling.find((c) => /run/i.test(`${c.sport} ${c.path}`)) ??
    (kind === 'heart' ? notCycling.find((c) => /default/i.test(c.sport)) : undefined) ??
    notCycling[0] ??
    (kind === 'heart' ? pool[0] : null) ??
    null
  );
}

const inRange = (n: number | null, lo: number, hi: number): number | null =>
  n !== null && n >= lo && n <= hi ? n : null;

/**
 * Normalize the extended Garmlink endpoints into a flat patch that is merged onto HealthSnapshot.
 * Every field stays null/absent when the watch did not report it (no invented values).
 */
export function normalizeGarminExtras(
  payloads: Record<string, unknown>,
  snapshotDate?: string
): GarminExtras &
  Partial<HealthSnapshot> & {
    vo2max_running?: number | null;
    vo2max_display?: number | null;
    vo2max_precise?: number | null;
    vo2max_date?: string | null;
    vo2max_history?: Vo2MaxReading[];
    lt_speed_mps?: number | null;
    lt_pace_s_per_mi?: number | null;
    lt_date?: string | null;
  } {
  const out: GarminExtras &
    Partial<HealthSnapshot> & {
      vo2max_running?: number | null;
      vo2max_display?: number | null;
      vo2max_precise?: number | null;
      vo2max_date?: string | null;
      vo2max_history?: Vo2MaxReading[];
      lt_speed_mps?: number | null;
      lt_pace_s_per_mi?: number | null;
      lt_date?: string | null;
    } = {};
  const r1 = (n: number | null) => (n !== null ? Number(n.toFixed(1)) : null);
  const r0 = (n: number | null) => (n !== null ? Math.round(n) : null);

  // Training Readiness (today = newest row, sorted descending)
  const readinessRows = sortRowsDesc(rowsOf(payloads.readinessRaw));
  if (readinessRows.length > 0) {
    const today = readinessRows.slice(0, 1);
    const score = pickNum(today, ['score', 'readiness_score', 'trainingReadinessScore'], 1);
    const recoveryMin = pickNum(today, ['recovery_min', 'recoveryTime', 'recovery_time_min'], 1);
    if (score !== null) {
      out.readiness = {
        date: pickStr(today, ['day', 'date', 'calendarDate', 'calendar_date']),
        score: r0(score),
        level: pickStr(today, ['level', 'readiness_level']),
        feedback: pickStr(today, ['feedback', 'feedback_short', 'feedbackShort', 'feedbackLong']),
        recovery_hours: recoveryMin !== null ? r1(recoveryMin / 60) : null,
        factors: {
          sleep_score_pct: r0(pickNum(today, ['sleep_score_pct', 'sleepScoreFactorPercent'], 1)),
          recovery_pct: r0(pickNum(today, ['recovery_pct', 'recoveryTimeFactorPercent'], 1)),
          hrv_pct: r0(pickNum(today, ['hrv_pct', 'hrvFactorPercent'], 1)),
          sleep_history_pct: r0(pickNum(today, ['sleep_history_pct', 'sleepHistoryFactorPercent'], 1)),
          stress_history_pct: r0(pickNum(today, ['stress_history_pct', 'stressHistoryFactorPercent'], 1)),
          acwr_pct: r0(pickNum(today, ['acwr_pct', 'acwrFactorPercent', 'acute_load_pct'], 1)),
        },
      };
    }
  }

  // Garmin race predictions (seconds, newest snapshot first)
  const rpRows = sortRowsDesc(rowsOf(payloads.racePredRaw));
  const rp = rpRows[0] ?? unwrapMcpToolResult(payloads.racePredRaw);
  if (rp) {
    const t5 = inRange(findFirstNumberDeep(rp, ['time5K', 'time_5k', 'time_5k_s', 'time5k']), 600, 7200);
    const t10 = inRange(findFirstNumberDeep(rp, ['time10K', 'time_10k', 'time_10k_s', 'time10k']), 1200, 14400);
    const tH = inRange(
      findFirstNumberDeep(rp, ['timeHalfMarathon', 'time_half_marathon', 'time_half_marathon_s', 'time_half']),
      2700,
      28800
    );
    const tM = inRange(findFirstNumberDeep(rp, ['timeMarathon', 'time_marathon', 'time_marathon_s']), 6000, 57600);
    if (t5 !== null || t10 !== null || tH !== null || tM !== null) {
      out.garmin_race_predictions = { time_5k_s: t5, time_10k_s: t10, time_half_s: tH, time_marathon_s: tM };
    }
  }

  // Running VO2max: newest non-null training_status snapshot first, then max_metrics
  const tsVo2 = extractVo2MaxFromTrainingStatus(payloads.trainingRaw ?? payloads.training);
  const mmVo2 =
    extractMaxMetricsVo2Readings(payloads.maxMetricsRaw ?? payloads.max_metrics ?? payloads.vo2maxRaw)[0] ??
    null;
  const chosenVo2 = tsVo2 ?? mmVo2;
  if (chosenVo2) {
    out.vo2max_running = r1(inRange(chosenVo2.precise ?? chosenVo2.value, 20, 90));
    out.vo2max_display = chosenVo2.value;
    out.vo2max_precise = chosenVo2.precise;
    out.vo2max_date = chosenVo2.date;
  } else {
    const vo2 = unwrapMcpToolResult(payloads.maxMetricsRaw ?? payloads.max_metrics ?? payloads.vo2maxRaw);
    if (vo2) {
      out.vo2max_running = r1(
        inRange(extractVo2MaxFromMaxMetrics(vo2) ?? extractRunningVo2Max(vo2), 20, 90)
      );
    }
  }
  const extraVo2Hist = buildVo2MaxHistory({
    trainingRaw: payloads.trainingRaw ?? payloads.training,
    maxMetricsRaw: payloads.maxMetricsRaw ?? payloads.max_metrics,
    vo2maxRaw: payloads.vo2maxRaw,
  });
  if (extraVo2Hist.length > 0) {
    out.vo2max_history = extraVo2Hist;
  }

  // SpO2 (explicitly track date when pulled from a prior night's row)
  const spo2Rows = sortRowsDesc(rowsOf(payloads.spo2Raw));
  const sleepRows = sortRowsDesc(rowsOf(payloads.sleepRaw));
  const spo2SleepRow = spo2Rows.slice(0, 3).find((r) =>
    inRange(rowNum(r, ['avg_sleep', 'avgSleepSpo2', 'averageSpO2Value']), 50, 100) !== null
  );
  const sleepSpo2Row = !spo2SleepRow
    ? sleepRows.slice(0, 1).find((r) =>
        inRange(rowNum(r, ['avg_sleep_spo2', 'avg_spo2', 'averageSpO2Value']), 50, 100) !== null
      )
    : undefined;
  const spo2Sleep = inRange(
    (spo2SleepRow ? rowNum(spo2SleepRow, ['avg_sleep', 'avgSleepSpo2', 'averageSpO2Value']) : null) ??
      (sleepSpo2Row ? rowNum(sleepSpo2Row, ['avg_sleep_spo2', 'avg_spo2', 'averageSpO2Value']) : null),
    50,
    100
  );
  const spo2AvgRow = spo2Rows.slice(0, 3).find((r) =>
    inRange(rowNum(r, ['avg', 'averageSpo2', 'average_spo2']), 50, 100) !== null
  );
  const spo2LatestRow = spo2Rows.slice(0, 3).find((r) =>
    inRange(rowNum(r, ['latest', 'latestSpo2', 'latest_spo2']), 50, 100) !== null
  );
  const spo2Avg = spo2AvgRow ? inRange(rowNum(spo2AvgRow, ['avg', 'averageSpo2', 'average_spo2']), 50, 100) : null;
  const spo2Latest = spo2LatestRow ? inRange(rowNum(spo2LatestRow, ['latest', 'latestSpo2', 'latest_spo2']), 50, 100) : null;
  if (spo2Sleep !== null) out.spo2_avg_sleep = r0(spo2Sleep);
  if (spo2Latest !== null) out.spo2_latest = r0(spo2Latest);
  if (spo2Avg !== null || spo2Sleep !== null) out.spo2_avg = r0(spo2Avg ?? spo2Sleep);
  const chosenSpo2Row = spo2SleepRow ?? spo2AvgRow ?? spo2LatestRow ?? sleepSpo2Row;
  const chosenSpo2Date = chosenSpo2Row ? rowDate(chosenSpo2Row) : null;
  if (chosenSpo2Date) out.spo2_date = chosenSpo2Date;

  // Daily rollup + dedicated getters (sorted descending, scoped to snapshotDate when dated)
  const dayRows = sortRowsDesc(rowsOf(payloads.summaryRaw));
  const stressRows = sortRowsDesc(rowsOf(payloads.stressRaw));
  const respRows = sortRowsDesc(rowsOf(payloads.respirationRaw));
  const stepRows = sortRowsDesc(rowsOf(payloads.stepsRaw));
  const floorRows = sortRowsDesc(rowsOf(payloads.floorsRaw));
  const imRows = sortRowsDesc(rowsOf(payloads.intensityRaw));
  const matchDate = (rows: Record<string, unknown>[]) => {
    if (!snapshotDate || rows.length === 0) return rows;
    if (!rows.some((r) => rowDate(r) !== null)) return rows;
    const hit = rows.filter((r) => rowDate(r) === snapshotDate);
    return hit;
  };
  const dayNow = matchDate(dayRows);
  const stressNow = matchDate(stressRows);
  const respNow = matchDate(respRows);
  const stepNow = matchDate(stepRows);
  const floorNow = matchDate(floorRows);

  const stressAvg = inRange(
    pickNum(stressNow, ['avg', 'stress_avg', 'averageStressLevel'], 1) ?? pickNum(dayNow, ['stress_avg', 'averageStressLevel'], 1),
    0,
    100
  );
  const stressMax = inRange(
    pickNum(stressNow, ['max', 'stress_max', 'maxStressLevel'], 1) ?? pickNum(dayNow, ['stress_max', 'maxStressLevel'], 1),
    0,
    100
  );
  if (stressAvg !== null) out.stress_avg = r0(stressAvg);
  if (stressMax !== null) out.stress_max = r0(stressMax);

  const respSleep = inRange(pickNum(respNow, ['avg_sleep', 'avgSleepRespirationValue'], 1), 4, 40);
  const respWake = inRange(pickNum(respNow, ['avg_waking', 'avgWakingRespirationValue'], 1), 4, 40);
  if (respSleep !== null) {
    out.respiration_avg_sleep = r1(respSleep);
    out.respiration_avg = r1(respSleep);
  }
  if (respWake !== null) out.respiration_avg_waking = r1(respWake);

  const steps = pickNum(dayNow, ['steps', 'totalSteps'], 1) ?? pickNum(stepNow, ['steps', 'total', 'totalSteps'], 1);
  const stepGoal = pickNum(dayNow, ['step_goal', 'dailyStepGoal'], 1);
  if (steps !== null) out.steps = r0(steps);
  if (stepGoal !== null) out.step_goal = r0(stepGoal);

  const bmr = pickNum(dayNow, ['bmr_calories', 'bmrKilocalories'], 1);
  const active = pickNum(dayNow, ['active_calories', 'activeKilocalories'], 1);
  const totalCal = pickNum(dayNow, ['calories', 'total_calories', 'totalKilocalories'], 1);
  if (bmr !== null) out.bmr_calories = r0(bmr);
  if (active !== null) out.active_calories = r0(active);
  if (totalCal !== null || (bmr !== null && active !== null)) {
    out.calories_total = r0(totalCal ?? bmr! + active!);
  }

  const floors =
    pickNum(dayNow, ['floors', 'floors_ascended', 'floorsAscended'], 1) ??
    pickNum(floorNow, ['ascended', 'floors_ascended', 'floors', 'floorsAscended'], 1);
  if (floors !== null) out.floors = r0(floors);

  // Skip hollow UTC-next-day rows that only carry week_goal and no numeric vigorous/total minutes
  const imDataRow =
    imRows.find((r) => pickNum([r], ['weekly_vigorous', 'weeklyVigorous'], 1) !== null) ??
    imRows.find(
      (r) => pickNum([r], ['vigorous_min', 'vigorousMin', 'weekly_total', 'weeklyTotal'], 1) !== null
    ) ??
    null;
  const imVigorous = imDataRow
    ? pickNum([imDataRow], ['weekly_vigorous', 'weeklyVigorous', 'vigorous_min', 'vigorousMin'], 1)
    : null;
  const imTotal = imDataRow
    ? pickNum([imDataRow], ['weekly_total', 'weeklyTotal'], 1)
    : pickNum(imRows, ['weekly_total', 'weeklyTotal'], imRows.length);
  const imGoal =
    (imDataRow ? pickNum([imDataRow], ['week_goal', 'weekGoal'], 1) : null) ??
    pickNum(imRows, ['week_goal', 'weekGoal'], imRows.length) ??
    pickNum(dayNow, ['intensity_minutes_goal'], 1);
  if (imTotal !== null) out.intensity_weekly_total = r0(imTotal);
  if (imGoal !== null) out.intensity_week_goal = r0(imGoal);
  if (imVigorous !== null) {
    const roundedVig = r0(imVigorous);
    if (roundedVig !== null) {
      (out as HealthSnapshot & { intensity_weekly_vigorous?: number }).intensity_weekly_vigorous =
        roundedVig;
    }
  }

  // Sleep stage minutes (Garmlink compact nightly object) — only fills real measured nights for snapshotDate
  const sleepNow = matchDate(sleepRows);
  if (sleepNow.length > 0) {
    const night = sleepNow.slice(0, 1);
    const totalMin = pickNum(night, ['total_min', 'total_sleep_min'], 1);
    if (totalMin !== null && totalMin > 0) {
      out.sleep_seconds = Math.round(totalMin * 60);
      out.sleep_hours = Number((totalMin / 60).toFixed(1));
      out.sleep_time_fmt = formatDurationHm(totalMin * 60);
      for (const k of ['deep_min', 'light_min', 'rem_min', 'awake_min'] as const) {
        const v = pickNum(night, [k], 1);
        if (v !== null) {
          out[k] = Math.round(v);
          if (k === 'deep_min') out.deep_sleep_s = Math.round(v * 60);
          if (k === 'light_min') out.light_sleep_s = Math.round(v * 60);
          if (k === 'rem_min') out.rem_sleep_s = Math.round(v * 60);
          if (k === 'awake_min') out.awake_sleep_s = Math.round(v * 60);
        }
      }
    }
  }

  // Lactate threshold + running power (scoped to speed_and_heart_rate / power, never generic `hr`)
  const lt = unwrapMcpToolResult(payloads.lactateRaw);
  if (lt) {
    const ltRows = sortRowsDesc(rowsOf(lt));
    const ltLatest = ltRows[0] ?? (typeof lt === 'object' ? (lt as Record<string, unknown>) : null);
    const ltData = (ltLatest?.data && typeof ltLatest.data === 'object'
      ? (ltLatest.data as Record<string, unknown>)
      : ltLatest) ?? {};
    const shr = (ltData.speed_and_heart_rate && typeof ltData.speed_and_heart_rate === 'object'
      ? (ltData.speed_and_heart_rate as Record<string, unknown>)
      : ltData) as Record<string, unknown>;
    const pwr = (ltData.power && typeof ltData.power === 'object'
      ? (ltData.power as Record<string, unknown>)
      : ltData) as Record<string, unknown>;

    const lthr = inRange(
      toFiniteNumber(
        shr.lthr_bpm ??
          shr.lactate_threshold_hr ??
          shr.lactateThresholdHeartRate ??
          shr.heartRate ??
          shr.heart_rate ??
          shr.hr_bpm
      ),
      90,
      230
    );
    const pwrSport = String(pwr.sport ?? 'RUNNING').toUpperCase();
    const isRunningPower = !/CYCL|BIK/.test(pwrSport);
    const ftp = isRunningPower
      ? inRange(
          toFiniteNumber(pwr.functionalThresholdPower ?? pwr.running_ftp_w ?? pwr.ftp_w ?? pwr.ftp_watts ?? pwr.ftp ?? pwr.power_w),
          50,
          800
        )
      : null;
    const wkg = isRunningPower
      ? inRange(
          toFiniteNumber(pwr.powerToWeight ?? pwr.power_to_weight ?? pwr.w_per_kg ?? pwr.ftp_w_per_kg ?? pwr.ftp_wkg ?? pwr.wkg),
          0.5,
          10
        )
      : null;
    if (lthr !== null) out.lthr_bpm = r0(lthr);
    if (ftp !== null) out.running_ftp_w = r0(ftp);
    if (wkg !== null) out.running_ftp_wkg = Number(wkg.toFixed(2));

    // Lactate threshold speed / pace + measurement date (handles m/s, Garmin 0.1*m/s, sec/km, sec/mi, or "M:SS")
    let ltSpeedMps: number | null = null;
    const rawSpeedDirect = toFiniteNumber(
      shr.lt_speed_mps ?? shr.speed_mps ?? shr.lactate_threshold_speed_mps
    );
    if (rawSpeedDirect !== null) {
      ltSpeedMps = inRange(rawSpeedDirect, 2.0, 6.8);
    }
    if (ltSpeedMps === null) {
      const rawSpeed = toFiniteNumber(
        shr.lactateThresholdSpeed ?? shr.lactate_threshold_speed ?? shr.speed ?? shr.lt_speed
      );
      if (rawSpeed !== null) {
        if (rawSpeed >= 2.0 && rawSpeed <= 6.8) ltSpeedMps = rawSpeed;
        else if (rawSpeed >= 0.2 && rawSpeed <= 0.68) ltSpeedMps = rawSpeed * 10;
      }
    }
    if (ltSpeedMps === null) {
      const secPerKm = inRange(
        toFiniteNumber(shr.pace_sec_per_km ?? shr.lt_pace_s_km ?? shr.pace_s_per_km),
        150,
        500
      );
      if (secPerKm !== null) ltSpeedMps = 1000 / secPerKm;
    }
    if (ltSpeedMps === null) {
      const secPerMi = inRange(
        toFiniteNumber(shr.lt_pace_sec_per_mi ?? shr.lt_pace_s_mi ?? shr.pace_s_per_mi),
        240,
        800
      );
      if (secPerMi !== null) ltSpeedMps = 1609.344 / secPerMi;
    }
    if (ltSpeedMps === null) {
      const paceStr = pickStr([shr, ltData], ['lt_pace', 'lactate_threshold_pace', 'lactateThresholdPace', 'pace']);
      if (paceStr) {
        const m = paceStr.trim().match(/^(\d{1,2}):(\d{2}(?:\.\d+)?)\s*(?:\/\s*(km|k|mi|mile))?$/i);
        if (m) {
          const secs = Number(m[1]) * 60 + Number(m[2]);
          const unit = (m[3] ?? 'mi').toLowerCase();
          const dist = unit.startsWith('k') ? 1000 : 1609.344;
          if (Number.isFinite(secs) && secs > 0) {
            ltSpeedMps = inRange(dist / secs, 2.0, 6.8);
          }
        }
      }
    }
    const ltDateRaw =
      pickStr([shr], ['calendarDate', 'calendar_date', 'date', 'day', 'measured_at', 'timestamp']) ??
      pickStr([ltData], ['calendarDate', 'calendar_date', 'date', 'day', 'measured_at', 'timestamp']) ??
      (ltLatest ? rowDate(ltLatest) : null);
    if (ltSpeedMps !== null) {
      out.lt_speed_mps = Number(ltSpeedMps.toFixed(4));
      out.lt_pace_s_per_mi = Number((1609.344 / ltSpeedMps).toFixed(1));
    }
    if (ltDateRaw) {
      out.lt_date = ltDateRaw.slice(0, 10);
    }
  }

  // HR + running power zones
  const zonesPayload = unwrapMcpToolResult(payloads.zonesRaw);
  if (zonesPayload) {
    const cands = collectZoneCandidates(zonesPayload);
    const power = chooseZones(cands, 'power');
    const heart = chooseZones(cands, 'heart');
    if (power) {
      out.power_zones = power.zones;
      if (out.running_ftp_w == null && power.ftp !== null) out.running_ftp_w = Math.round(power.ftp);
    }
    if (heart) out.hr_zones = heart.zones;
  }

  // Fitness age (newest snapshot first)
  const faRows = sortRowsDesc(rowsOf(payloads.fitnessAgeRaw));
  const fa = faRows[0] ?? unwrapMcpToolResult(payloads.fitnessAgeRaw);
  if (fa) {
    const age = inRange(findFirstNumberDeep(fa, ['fitnessAge', 'fitness_age']), 10, 100);
    const vig = findFirstNumberDeep(fa, ['vigorousMinutesAvg', 'vigorous_minutes_avg']);
    if (age !== null) out.fitness_age = r1(age);
    if (vig !== null) out.vigorous_minutes_avg = r0(vig);
  }

  // Longest-run PR
  const longest = extractLongestRunPr(payloads.prRaw);
  if (longest) {
    out.longest_run_m = Math.round(longest.distance_m);
    out.longest_run_date = longest.date;
  }

  return out;
}

/** One night/day of live Garmlink history for the 30-day Sleep + HRV charts. */
export interface GarmlinkHistoryDay {
  date: string;
  sleep_score: number | null;
  sleep_seconds: number | null;
  sleep_hours: number | null;
  sleep_time_fmt: string | null;
  deep_sleep_s: number | null;
  light_sleep_s: number | null;
  rem_sleep_s: number | null;
  awake_sleep_s: number | null;
  deep_min: number | null;
  light_min: number | null;
  rem_min: number | null;
  awake_min: number | null;
  spo2_avg: number | null;
  respiration_avg: number | null;
  sleep_stress_avg: number | null;
  hrv_last_night: number | null;
  hrv_weekly_avg: number | null;
  hrv_status: string | null;
  hrv_baseline_low: number | null;
  hrv_baseline_high: number | null;
  resting_hr: number | null;
  source: 'garmlink_mcp';
}

const HISTORY_DATE_KEYS = ['date', 'calendar_date', 'calendarDate', 'day', 'sleep_date'];

function rowDate(row: Record<string, unknown>): string | null {
  for (const k of HISTORY_DATE_KEYS) {
    const v = row[k];
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  }
  return null;
}

function rowNum(row: Record<string, unknown> | undefined, keys: string[]): number | null {
  if (!row) return null;
  for (const k of keys) {
    const n = toFiniteNumber(row[k]);
    if (n !== null) return n;
  }
  return null;
}

/**
 * Build per-day history from the nightly rows of garmlink_sleep_get / garmlink_hrv_get
 * (+ daily summary for resting HR). Every measured night returned by Garmlink gets a record;
 * unmeasured nights simply have no record / null fields (never invented). Newest first.
 */
export function buildGarmlinkHealthHistory(payloads: {
  sleepRaw?: unknown;
  hrvRaw?: unknown;
  summaryRaw?: unknown;
}): GarmlinkHistoryDay[] {
  const index = (raw: unknown) => {
    const map = new Map<string, Record<string, unknown>>();
    if (raw == null) return map;
    for (const row of sortRowsDesc(rowsOf(raw))) {
      const d = rowDate(row);
      if (d && !map.has(d)) map.set(d, row);
    }
    return map;
  };
  const sleepByDate = index(payloads.sleepRaw);
  const hrvByDate = index(payloads.hrvRaw);
  const dayByDate = index(payloads.summaryRaw);

  const dates = new Set<string>([...sleepByDate.keys(), ...hrvByDate.keys()]);
  const out: GarmlinkHistoryDay[] = [];
  const round = (n: number | null) => (n !== null ? Math.round(n) : null);

  for (const date of dates) {
    const s = sleepByDate.get(date);
    const h = hrvByDate.get(date);
    const d = dayByDate.get(date);

    const totalMinRaw = rowNum(s, ['total_min', 'total_sleep_min']);
    const totalSecRaw = rowNum(s, ['sleep_seconds', 'sleepTimeSeconds', 'total_sleep_s']);
    const totalMin =
      totalMinRaw !== null && totalMinRaw > 0
        ? totalMinRaw
        : totalSecRaw !== null && totalSecRaw > 0
          ? totalSecRaw / 60
          : null;
    const stage = (k: string) => (totalMin !== null ? round(rowNum(s, [k])) : null);
    const deep = stage('deep_min');
    const light = stage('light_min');
    const rem = stage('rem_min');
    const awake = stage('awake_min');

    const hrv = rowNum(h, ['last_night_avg', 'lastNightAvg', 'hrv_last_night']) ?? rowNum(s, ['overnight_hrv']);
    const hrvStatus = (h?.status ?? h?.hrv_status ?? s?.hrv_status ?? null) as unknown;

    if (totalMin === null && hrv === null) continue;

    out.push({
      date,
      sleep_score: totalMin !== null ? round(rowNum(s, ['score', 'sleep_score', 'overall_score', 'sleepScore'])) : null,
      sleep_seconds: totalMin !== null ? Math.round(totalMin * 60) : null,
      sleep_hours: totalMin !== null ? Number((totalMin / 60).toFixed(2)) : null,
      sleep_time_fmt: totalMin !== null ? formatDurationHm(totalMin * 60) : null,
      deep_sleep_s: deep !== null ? deep * 60 : null,
      light_sleep_s: light !== null ? light * 60 : null,
      rem_sleep_s: rem !== null ? rem * 60 : null,
      awake_sleep_s: awake !== null ? awake * 60 : null,
      deep_min: deep,
      light_min: light,
      rem_min: rem,
      awake_min: awake,
      spo2_avg: inRange(rowNum(s, ['avg_sleep_spo2', 'avg_spo2', 'averageSpO2Value']), 50, 100),
      respiration_avg: inRange(rowNum(s, ['avg_respiration', 'averageRespirationValue']), 4, 40),
      sleep_stress_avg: rowNum(s, ['avg_sleep_stress', 'avg_stress', 'avgSleepStress']),
      hrv_last_night: hrv !== null ? Number(hrv.toFixed(1)) : null,
      hrv_weekly_avg: round(rowNum(h, ['weekly_avg', 'weeklyAvg', 'hrv_weekly_avg'])),
      hrv_status: typeof hrvStatus === 'string' && hrvStatus ? hrvStatus.toUpperCase() : null,
      hrv_baseline_low: round(rowNum(h, ['baseline_low', 'balancedLow', 'hrv_baseline_low'])),
      hrv_baseline_high: round(rowNum(h, ['baseline_high', 'balancedUpper', 'hrv_baseline_high'])),
      resting_hr: round(
        rowNum(d, ['resting_hr', 'restingHeartRate', 'rhr']) ?? rowNum(s, ['resting_hr', 'restingHeartRate'])
      ),
      source: 'garmlink_mcp',
    });
  }

  return out.sort((a, b) => b.date.localeCompare(a.date));
}

export interface GarmlinkGearItem {
  gear_id: string;
  name: string;
  brand: string;
  model: string;
  type: string;
  category: string;
  distance_m: number;
  distance_miles: number;
  max_distance_miles: number;
  percent_worn: number;
  status: string;
  date_added: string;
  activities_count?: number;
}

/** Compute remaining shoe/gear mileage (clamped >= 0). */
export function computeGearRemainingMiles(usedMi: number, limitMi: number): number {
  const used = Number.isFinite(usedMi) ? Math.max(0, usedMi) : 0;
  const limit = Number.isFinite(limitMi) && limitMi > 0 ? limitMi : 400;
  return Math.max(0, limit - used);
}

/** Return true when a shoe make/model/status string is a placeholder "Unknown" label. */
export function isUnknownGearLabel(value: string | null | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return !trimmed || /^unknown(?:\s+shoes?)?$/i.test(trimmed);
}

/**
 * Normalize gear returned from `garmlink_gear_list` into RaceKit's Shoe Rotation format.
 */
export function normalizeGarmlinkGear(raw: unknown): GarmlinkGearItem[] {
  const payload = unwrapMcpToolResult(raw);
  if (!payload || typeof payload !== 'object') return [];
  const rows = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as Record<string, unknown>).gear)
      ? ((payload as Record<string, unknown>).gear as unknown[])
      : [];

  const out: GarmlinkGearItem[] = [];
  for (let i = 0; i < rows.length; i++) {
    const item = rows[i];
    if (!item || typeof item !== 'object') continue;
    const g = item as Record<string, unknown>;
    const uuid = String(g.uuid ?? g.gearPk ?? g.gear_id ?? `gear-${i}`);
    const name = String(g.name ?? g.displayName ?? g.model ?? 'Garmin Gear').trim();
    const type = String(g.type ?? g.gearTypeName ?? 'Shoes').trim();
    const distKm =
      toFiniteNumber(g.distance_km) ??
      toFiniteNumber(g.garmin_total_distance_km) ??
      (toFiniteNumber(g.distance_m) != null ? toFiniteNumber(g.distance_m)! / 1000 : 0);
    const limitKm = toFiniteNumber(g.garmin_limit_km);
    const distM = Math.max(0, Math.round(distKm * 1000));
    const distMi = Number((distKm / 1.609344).toFixed(1));
    const maxMi = limitKm && limitKm > 0 ? Number((limitKm / 1.609344).toFixed(0)) : 400;
    const pct = Math.min(100, Math.max(0, Math.round((distMi / Math.max(1, maxMi)) * 100)));
    const firstAct = typeof g.first_activity === 'string' ? g.first_activity.slice(0, 10) : '';
    const rawBrand = String(g.make ?? g.brand ?? '').trim();
    const rawModel = String(g.model ?? '').trim();
    const rawStatus = typeof g.status === 'string' ? g.status.trim() : '';
    out.push({
      gear_id: uuid,
      name,
      brand: isUnknownGearLabel(rawBrand) ? '' : rawBrand,
      model: isUnknownGearLabel(rawModel) ? '' : rawModel,
      type,
      category: type.toLowerCase().includes('shoe') ? 'Running Shoes' : type,
      distance_m: distM,
      distance_miles: distMi,
      max_distance_miles: maxMi,
      percent_worn: pct,
      status: rawStatus || 'Unknown',
      date_added: firstAct,
      activities_count: toFiniteNumber(g.activities) ?? undefined,
    });
  }
  return out.sort((a, b) => b.distance_m - a.distance_m);
}

/**
 * Translate Open-Meteo WMO weather code into a concise label.
 */
export function describeWmoWeather(code: number): string {
  if (code === 0) return 'Clear Sky';
  if (code === 1) return 'Mainly Clear';
  if (code === 2) return 'Partly Cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain Showers';
  if (code >= 85 && code <= 86) return 'Snow Showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Fair';
}

/**
 * Convert meteorological wind degrees (0-360) to 16-point compass string.
 */
export function degreesToCompass(deg: number | null | undefined): string {
  if (deg === null || deg === undefined || !Number.isFinite(deg)) return 'Var';
  const dirs = [
    'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
    'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
  ];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return dirs[idx];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractHrCapNumber(hrCapStr: string): number {
  const m = hrCapStr.match(/(\d{3})/);
  return m ? Math.min(205, Math.max(115, Number(m[1]))) : 145;
}

/**
 * Generate Garmin Connect-compatible JSON workout payload for pushing AI workouts to a watch.
 */
export function buildGarminWorkoutJson(workout: DailyWorkout): string {
  const cap = extractHrCapNumber(workout.hr_cap);
  const meters = Math.round(Math.max(workout.distance_miles, 0.5) * 1609.344);
  const payload = {
    workoutName: `RaceKit: ${workout.name}`,
    description: `${workout.description} | Guardrail: ${workout.injury_prevention_note}`,
    sportType: { sportTypeId: 1, sportTypeKey: 'running' },
    workoutSegments: [
      {
        segmentOrder: 1,
        sportType: { sportTypeId: 1, sportTypeKey: 'running' },
        workoutSteps: [
          {
            type: 'ExecutableStepDTO',
            stepOrder: 1,
            stepType: { stepTypeId: 3, stepTypeKey: 'interval' },
            endCondition: { conditionTypeId: 3, conditionTypeKey: 'distance' },
            endConditionValue: meters,
            targetType: { workoutTargetTypeId: 4, workoutTargetTypeKey: 'heart.rate.zone' },
            targetValueOne: Math.max(110, cap - 20),
            targetValueTwo: cap,
            description: `${workout.pace_target} · HR ${workout.hr_cap}`,
          },
        ],
      },
    ],
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Generate Garmin Training Center XML (.TCX) workout file for direct watch import.
 */
export function buildGarminWorkoutTcx(workout: DailyWorkout): string {
  const cap = extractHrCapNumber(workout.hr_cap);
  const lowHr = Math.max(110, cap - 20);
  const meters = Math.round(Math.max(workout.distance_miles, 0.5) * 1609.344);
  const safeName = escapeXml(`RaceKit - ${workout.name}`.slice(0, 60));
  const safeNotes = escapeXml(
    `${workout.pace_target} | HR ${workout.hr_cap} | ${workout.description}`
  );

  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Workouts>
    <Workout Sport="Running">
      <Name>${safeName}</Name>
      <Step xsi:type="Step_t">
        <StepId>1</StepId>
        <Name>${escapeXml(workout.name.slice(0, 40))}</Name>
        <Duration xsi:type="Distance_t">
          <Meters>${meters}</Meters>
        </Duration>
        <Intensity>Active</Intensity>
        <Target xsi:type="HeartRate_t">
          <HeartRateZone xsi:type="CustomHeartRateZone_t">
            <Low xsi:type="HeartRateInBeatsPerMinute_t"><Value>${lowHr}</Value></Low>
            <High xsi:type="HeartRateInBeatsPerMinute_t"><Value>${cap}</Value></High>
          </HeartRateZone>
        </Target>
      </Step>
      <Notes>${safeNotes}</Notes>
    </Workout>
  </Workouts>
</TrainingCenterDatabase>`;
}
