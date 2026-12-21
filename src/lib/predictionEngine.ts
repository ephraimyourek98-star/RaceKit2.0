import type {
  Effort,
  FitnessMetrics,
  ModelContribution,
  RacePrediction,
  TrainingZones,
  VolumeProfile,
  WatchActivity,
} from './types';

export const STANDARD_DISTANCES: Record<string, number> = {
  '400m': 400,
  '800m': 800,
  '1000m': 1000,
  '1500m': 1500,
  '1600m': 1600,
  '1 Mile': 1609.344,
  Mile: 1609.344,
  '3000m': 3000,
  '3200m': 3200,
  '2 Mile': 3218.688,
  '5K': 5000,
  '10K': 10000,
  '15K': 15000,
  'Half Marathon': 21097.5,
  Marathon: 42195,
};

export const PRIMARY_DISTANCES = [
  '800m',
  'Mile',
  '3200m',
  '5K',
  '10K',
  'Half Marathon',
  'Marathon',
];

const D_PRIME_MIN_M = 120;
const D_PRIME_MAX_M = 300;
const D_PRIME_PRIOR_M = 200;
const MIN_800M_TIME_S = 100;
const RATIO_10K_5K_MIN = 2.05;
const RATIO_10K_5K_MAX = 2.20;
const RIEGEL_K_MIN = 1.05;
const RIEGEL_K_MAX = 1.11;

export interface LactateThresholdInput {
  speed_mps?: number | null;
  pace_s_per_mi?: number | null;
  hr_bpm?: number | null;
  date?: string | null;
}

export interface GarminRacePredictionsRef {
  time_5k_s?: number | null;
  time_10k_s?: number | null;
  time_half_s?: number | null;
  time_marathon_s?: number | null;
}

export interface AnchorEffort extends Effort {
  time_fmt: string;
  kind: 'pr' | 'race' | 'sustained' | 'lt';
  weight_multiplier: number;
  avg_hr?: number | null;
}

export interface GarmlinkPredictorInput {
  activities: WatchActivity[];
  personalRecords?: Effort[];
  lactateThreshold?: LactateThresholdInput | null;
  vo2max?: number | null;
  volume4w?: VolumeProfile | null;
  garminPredictions?: GarminRacePredictionsRef | null;
  recencyHalflifeDays?: number;
  nowMs?: number;
}

export interface PredictorSummary {
  hasData: boolean;
  cs_mps: number | null;
  cs_pace_s_per_mi: number | null;
  cs_pace_fmt: string;
  d_prime_m: number | null;
  cs_r2: number | null;
  cs_used: boolean;
  riegel_k: number;
  avg_weekly_miles_4w: number | null;
  longest_run_miles_4w: number | null;
  anchors: AnchorEffort[];
  lt_included: boolean;
  lt_excluded_reason: string | null;
  vo2max: number | null;
  garmin_predictions: GarminRacePredictionsRef | null;
}

/** Parse any standard label or numeric distance string (m, km/k, mi/miles) into meters. */
export function parseDistanceMeters(distanceInput: string | number | null | undefined): number {
  if (typeof distanceInput === 'number') {
    return Number.isFinite(distanceInput) && distanceInput > 0 ? distanceInput : 5000;
  }
  const raw = String(distanceInput ?? '').trim();
  if (!raw) return 5000;

  for (const [label, meters] of Object.entries(STANDARD_DISTANCES)) {
    if (label.toLowerCase() === raw.toLowerCase()) return meters;
  }

  const lower = raw.toLowerCase();
  if (lower === 'half' || lower === '13.1' || lower === '13.1mi' || lower === '13.1 mi') return 21097.5;
  if (lower === 'full' || lower === '26.2' || lower === '26.2mi' || lower === '26.2 mi') return 42195;

  const numMatch = lower.match(/^(\d+(?:\.\d+)?)\s*(meters?|m|kilometers?|kms?|km|k|miles?|mi)?$/i);
  if (numMatch) {
    const val = Number.parseFloat(numMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      const unit = (numMatch[2] || 'm').toLowerCase();
      if (unit.startsWith('mi') || (unit === 'm' && val < 50)) return val * 1609.344;
      if (unit.startsWith('k')) return val * 1000;
      return val;
    }
  }
  return 5000;
}

export function formatTime(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '—';
  if (seconds >= 3600) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
  }
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

export function formatPace(secPerMile: number | null | undefined): string {
  if (secPerMile == null || !Number.isFinite(secPerMile) || secPerMile <= 0) return '—';
  let m = Math.floor(secPerMile / 60);
  let s = Math.round(secPerMile % 60);
  if (s === 60) {
    m += 1;
    s = 0;
  }
  return `${m}:${String(s).padStart(2, '0')}/mi`;
}

/**
 * Dynamic Riegel exponent k scaled from 4-week rolling Garmlink weekly running mileage.
 * Higher volume yields a lower exponent (better aerobic durability), clamped to [1.05, 1.11].
 */
export function computeRiegelExponent(avgWeeklyMiles4w: number | null | undefined): number {
  if (avgWeeklyMiles4w == null || !Number.isFinite(avgWeeklyMiles4w) || avgWeeklyMiles4w <= 0) {
    return 1.08;
  }
  const raw = RIEGEL_K_MAX - ((avgWeeklyMiles4w - 10) / 60) * (RIEGEL_K_MAX - RIEGEL_K_MIN);
  return Math.max(RIEGEL_K_MIN, Math.min(RIEGEL_K_MAX, Number(raw.toFixed(4))));
}

function isRunningActivity(activityType: string | null | undefined): boolean {
  const t = String(activityType ?? '').toLowerCase();
  if (!t) return false;
  if (/walk|hik|cycl|bik|swim|strength|yoga|ellip|row|stair|pilates|breath|medit|golf|ski|snow/.test(t)) {
    return false;
  }
  return /run|track|trail|treadmill|marathon|race/.test(t);
}

const EXCLUDED_NAME_RE =
  /\b(warm\s*-?\s*up|w\/?u|wu|cool\s*-?\s*down|c\/?d|cd|easy|recovery|recov|shake\s*-?\s*out|jog|walk|hike|strides?|drills?|commute|base\s+run|aerobic\s+easy|long\s+easy)\b/i;

const RACE_OR_TT_NAME_RE =
  /\b(race|time\s*trial|tt|pr|pb|parkrun|invitational|meet|championship|classic|qualifier|open\s+meet|relay|5k\s*race|10k\s*race|half\s*marathon|marathon|1600m?\s*tt|3200m?\s*tt|mile\s*tt|1k\s*tt)\b/i;

const ALLOWED_PR_DIST_RANGES: Array<[number, number]> = [
  [950, 1050], // 1K (typeId 1)
  [1580, 1640], // 1 Mile (typeId 2)
  [4900, 5100], // 5K (typeId 3)
  [9850, 10150], // 10K (typeId 4)
];

function isValidAnchorEffort(distanceM: number, durationS: number): boolean {
  if (!Number.isFinite(distanceM) || !Number.isFinite(durationS)) return false;
  // Strict hard floor blocks 350m reps, strides, and warmups
  if (distanceM < 1000 || distanceM > 100_000 || durationS < 180 || durationS > 43_200) {
    return false;
  }
  const speed = distanceM / durationS;
  if (!Number.isFinite(speed) || speed <= 0) return false;
  // Minimum running speed (~12:11/mi) excludes walks & stops
  if (speed < 2.2) return false;
  // Upper bounds block GPS spikes by distance class
  if (distanceM < 1200) return speed <= 7.0;
  if (distanceM < 3500) return speed <= 6.8;
  if (distanceM < 12_000) return speed <= 6.4;
  return speed <= 5.9;
}

function distanceBucket(distanceM: number): string {
  if (distanceM < 1200) return '1k';
  if (distanceM < 2400) return 'mile';
  if (distanceM < 4000) return '3200m';
  if (distanceM < 7500) return '5k';
  if (distanceM < 15_000) return '10k';
  if (distanceM < 30_000) return 'half';
  return 'marathon';
}

/** Remove any effort dominated by a strictly longer effort with equal or faster average speed. */
function applyParetoEnvelope(efforts: AnchorEffort[]): AnchorEffort[] {
  const kept: AnchorEffort[] = [];
  for (let i = 0; i < efforts.length; i++) {
    const a = efforts[i];
    const speedA = a.distance_m / a.time_s;
    const dominated = efforts.some((b, j) => {
      if (i === j) return false;
      const speedB = b.distance_m / b.time_s;
      return b.distance_m > a.distance_m + 50 && speedB >= speedA;
    });
    if (!dominated) kept.push(a);
  }
  return kept;
}

/**
 * Filter Garmlink Personal Records (180d, 1K/Mile/5K/10K), recent running activities (90d, >=1000m, >=180s),
 * and Garmin Lactate Threshold (60d) into a clean Pareto-optimal performance envelope.
 * Drops dominated efforts, easy runs, WU/CD, walks, reps (<1000m / <180s), and GPS spikes.
 */
export function extractAnchorEfforts(
  activities: WatchActivity[],
  lactateThreshold?: LactateThresholdInput | null,
  options?: { nowMs?: number; personalRecords?: Effort[] }
): {
  anchors: AnchorEffort[];
  ltIncluded: boolean;
  ltExcludedReason: string | null;
} {
  const nowMs = options?.nowMs ?? Date.now();
  const validRuns = activities.filter(
    (a) =>
      isRunningActivity(a.activity_type) &&
      Number.isFinite(a.distance_m) &&
      Number.isFinite(a.duration_s) &&
      a.distance_m > 0 &&
      a.duration_s > 0
  );

  // Derive observed max HR from synced Garmlink running activities
  let observedMaxHr: number | null = null;
  for (const run of validRuns) {
    if (run.max_hr != null && Number.isFinite(run.max_hr) && run.max_hr >= 150 && run.max_hr <= 230) {
      if (observedMaxHr === null || run.max_hr > observedMaxHr) {
        observedMaxHr = run.max_hr;
      }
    }
  }

  const ltHr =
    lactateThreshold?.hr_bpm != null &&
    Number.isFinite(lactateThreshold.hr_bpm) &&
    lactateThreshold.hr_bpm >= 120 &&
    lactateThreshold.hr_bpm <= 220
      ? lactateThreshold.hr_bpm
      : null;

  const candidates: AnchorEffort[] = [];

  // 1. Recent Garmlink Personal Records (typeId 1=1K, 2=Mile, 3=5K, 4=10K within 180 days)
  const prs = options?.personalRecords ?? [];
  for (const pr of prs) {
    if (pr.source !== 'garmlink_pr' && pr.source !== 'garmlink_mcp') continue;
    const inAllowedPrRange = ALLOWED_PR_DIST_RANGES.some(
      ([lo, hi]) => pr.distance_m >= lo && pr.distance_m <= hi
    );
    if (!inAllowedPrRange) continue;
    if (!isValidAnchorEffort(pr.distance_m, pr.time_s)) continue;

    const parsedDate = Date.parse(pr.date);
    if (!Number.isFinite(parsedDate)) continue;
    const daysAgo = (nowMs - parsedDate) / 86_400_000;
    if (daysAgo < -1 || daysAgo > 180) continue;

    candidates.push({
      id: pr.id,
      label: pr.label || 'Garmlink PR',
      distance_m: pr.distance_m,
      time_s: pr.time_s,
      time_fmt: formatTime(pr.time_s),
      date: pr.date.slice(0, 10),
      source: 'garmlink_pr',
      kind: 'pr',
      weight_multiplier: 1.0,
      avg_hr: pr.hr_avg ?? null,
    });
  }

  // Track fastest >=5K anchor speed to filter unlabelled easy runs & stale LT
  let fastest5kPlusSpeed = 0;
  for (const c of candidates) {
    if (c.distance_m >= 4900) {
      fastest5kPlusSpeed = Math.max(fastest5kPlusSpeed, c.distance_m / c.time_s);
    }
  }

  // 2. Recent running activities (last 90 days, distance >= 1000m, duration >= 180s)
  for (const act of validRuns) {
    if (!isValidAnchorEffort(act.distance_m, act.duration_s)) continue;

    const name = String(act.name ?? '').trim();
    if (EXCLUDED_NAME_RE.test(name)) continue;

    const parsedDate = Date.parse(act.date);
    if (!Number.isFinite(parsedDate)) continue;
    const daysAgo = (nowMs - parsedDate) / 86_400_000;
    if (daysAgo < -1 || daysAgo > 90) continue;

    const speed = act.distance_m / act.duration_s;
    const isRaceOrTt = RACE_OR_TT_NAME_RE.test(name);
    const avgHr =
      act.avg_hr != null && Number.isFinite(act.avg_hr) && act.avg_hr >= 80 && act.avg_hr <= 230
        ? act.avg_hr
        : null;

    if (avgHr !== null) {
      if (ltHr !== null) {
        const minHr = isRaceOrTt ? ltHr * 0.88 : ltHr * 0.91;
        if (avgHr < minHr) continue;
      } else if (observedMaxHr !== null) {
        const minHr = isRaceOrTt ? observedMaxHr * 0.80 : observedMaxHr * 0.83;
        if (avgHr < minHr) continue;
      } else if (!isRaceOrTt && avgHr < 155) {
        continue;
      }
    } else if (!isRaceOrTt && fastest5kPlusSpeed > 0 && speed < fastest5kPlusSpeed * 0.85) {
      // Unlabelled run with no HR that is markedly slower than known >=5K race pace
      continue;
    }

    candidates.push({
      id: act.id,
      label: name || 'Run effort',
      distance_m: act.distance_m,
      time_s: act.duration_s,
      time_fmt: formatTime(act.duration_s),
      date: act.date.slice(0, 10),
      source: 'garmlink_mcp',
      kind: isRaceOrTt ? 'race' : 'sustained',
      weight_multiplier: isRaceOrTt ? 1.0 : 0.8,
      avg_hr: avgHr,
    });
  }

  // Keep only the fastest effort per distance bucket (performance envelope)
  const bestByBucket = new Map<string, AnchorEffort>();
  for (const cand of candidates) {
    const bucket = distanceBucket(cand.distance_m);
    const prev = bestByBucket.get(bucket);
    const candSpeed = cand.distance_m / cand.time_s;
    if (!prev || candSpeed > prev.distance_m / prev.time_s) {
      bestByBucket.set(bucket, cand);
    }
  }

  let envelope = applyParetoEnvelope([...bestByBucket.values()]);

  // Recompute fastest >=5K speed from the surviving Pareto envelope
  fastest5kPlusSpeed = 0;
  for (const a of envelope) {
    if (a.distance_m >= 4900) {
      fastest5kPlusSpeed = Math.max(fastest5kPlusSpeed, a.distance_m / a.time_s);
    }
  }

  // 3. Garmin Lactate Threshold (~60m anchor if measured within 60 days AND never slower than any >=5K anchor)
  let ltIncluded = false;
  let ltExcludedReason: string | null = null;
  if (lactateThreshold) {
    const rawSpeed =
      lactateThreshold.speed_mps != null && Number.isFinite(lactateThreshold.speed_mps)
        ? lactateThreshold.speed_mps
        : lactateThreshold.pace_s_per_mi != null &&
            Number.isFinite(lactateThreshold.pace_s_per_mi) &&
            lactateThreshold.pace_s_per_mi > 0
          ? 1609.344 / lactateThreshold.pace_s_per_mi
          : null;

    if (rawSpeed === null || rawSpeed < 2.0 || rawSpeed > 6.8) {
      ltExcludedReason = 'No valid Garmlink LT pace reported.';
    } else if (!lactateThreshold.date) {
      ltExcludedReason = 'LT pace missing measurement date (60-day window required).';
    } else {
      const ltMs = Date.parse(lactateThreshold.date);
      if (!Number.isFinite(ltMs)) {
        ltExcludedReason = 'LT measurement date is invalid.';
      } else {
        const ltDaysAgo = (nowMs - ltMs) / 86_400_000;
        if (ltDaysAgo > 60) {
          ltExcludedReason = `LT pace excluded (${Math.floor(ltDaysAgo)}d old, >60d limit).`;
        } else if (ltDaysAgo < -1) {
          ltExcludedReason = 'LT measurement date is in the future.';
        } else if (fastest5kPlusSpeed > 0 && fastest5kPlusSpeed >= rawSpeed) {
          ltExcludedReason = `LT pace (${formatPace(1609.344 / rawSpeed)}) dominated by faster ≥5K anchor.`;
        } else {
          const ltDistM = Math.round(rawSpeed * 3600);
          if (Number.isFinite(ltDistM) && ltDistM >= 7200 && ltDistM <= 24_500) {
            const ltAnchor: AnchorEffort = {
              id: 'garmlink_lt_60m',
              label: `LT Pace (~60m · ${formatPace(1609.344 / rawSpeed)})`,
              distance_m: ltDistM,
              time_s: 3600,
              time_fmt: formatTime(3600),
              date: lactateThreshold.date.slice(0, 10),
              source: 'garmlink_lt',
              kind: 'lt',
              weight_multiplier: 0.85,
              avg_hr: ltHr,
            };
            const withLt = applyParetoEnvelope([...envelope, ltAnchor]);
            if (withLt.some((a) => a.id === 'garmlink_lt_60m')) {
              envelope = withLt;
              ltIncluded = true;
            } else {
              ltExcludedReason = 'LT pace dominated by a faster longer anchor.';
            }
          }
        }
      }
    }
  }

  envelope.sort((a, b) => a.distance_m - b.distance_m);
  return { anchors: envelope, ltIncluded, ltExcludedReason };
}

function toAnchorEffort(e: Effort): AnchorEffort {
  const existing = e as Partial<AnchorEffort>;
  return {
    ...e,
    time_fmt: existing.time_fmt ?? formatTime(e.time_s),
    kind: existing.kind ?? (e.source === 'garmlink_lt' ? 'lt' : e.source === 'garmlink_pr' ? 'pr' : 'race'),
    weight_multiplier:
      existing.weight_multiplier != null &&
      Number.isFinite(existing.weight_multiplier) &&
      existing.weight_multiplier > 0
        ? existing.weight_multiplier
        : 1.0,
    avg_hr: existing.avg_hr ?? null,
  };
}

// ── Garmlink Physiology Prediction Engine ──────────────────────────────────

export class PredictionEngine {
  efforts: AnchorEffort[];
  vo2max: number | null;
  recencyHalflifeDays: number;
  volume: VolumeProfile | null;
  nowMs: number;

  cs: number | null = null;
  dPrime: number | null = null;
  csR2: number | null = null;
  riegelK: number;
  effectiveVdot: number | null = null;
  ltIncluded = false;
  ltExcludedReason: string | null = null;
  lactateThreshold: LactateThresholdInput | null = null;
  garminPredictions: GarminRacePredictionsRef | null = null;
  private cachedPredictions: Map<string, RacePrediction> | null = null;

  constructor(
    efforts: Array<Effort | AnchorEffort>,
    vo2max: number | null = null,
    volume: VolumeProfile | null = null,
    recencyHalflifeDays = 60,
    options?: {
      lactateThreshold?: LactateThresholdInput | null;
      garminPredictions?: GarminRacePredictionsRef | null;
      ltIncluded?: boolean;
      ltExcludedReason?: string | null;
      nowMs?: number;
    }
  ) {
    this.nowMs = options?.nowMs ?? Date.now();
    this.lactateThreshold = options?.lactateThreshold ?? null;
    this.garminPredictions = options?.garminPredictions ?? null;
    this.ltIncluded = options?.ltIncluded ?? false;
    this.ltExcludedReason = options?.ltExcludedReason ?? null;
    this.vo2max =
      vo2max != null && Number.isFinite(vo2max) && vo2max >= 20 && vo2max <= 90
        ? Number(vo2max.toFixed(1))
        : null;
    this.volume =
      volume && Number.isFinite(volume.avg_weekly_miles) && volume.avg_weekly_miles > 0
        ? {
            avg_weekly_miles: volume.avg_weekly_miles,
            longest_run_miles: Number.isFinite(volume.longest_run_miles)
              ? Math.max(0, volume.longest_run_miles)
              : 0,
          }
        : null;
    this.recencyHalflifeDays =
      Number.isFinite(recencyHalflifeDays) && recencyHalflifeDays > 0 ? recencyHalflifeDays : 60;
    this.riegelK = computeRiegelExponent(this.volume?.avg_weekly_miles ?? null);

    this.efforts = efforts
      .filter(
        (e) =>
          Number.isFinite(e.distance_m) &&
          e.distance_m >= 1000 &&
          Number.isFinite(e.time_s) &&
          e.time_s >= 180
      )
      .map(toAnchorEffort)
      .sort((a, b) => a.distance_m - b.distance_m);

    this.fitConstrainedCriticalSpeed();
    this.resolveZoneVdot();
  }

  static fromGarmlink(input: GarmlinkPredictorInput): PredictionEngine {
    const nowMs = input.nowMs ?? Date.now();
    const { anchors, ltIncluded, ltExcludedReason } = extractAnchorEfforts(
      input.activities,
      input.lactateThreshold ?? null,
      { nowMs, personalRecords: input.personalRecords ?? [] }
    );
    return new PredictionEngine(
      anchors,
      input.vo2max ?? null,
      input.volume4w ?? null,
      input.recencyHalflifeDays ?? 60,
      {
        lactateThreshold: input.lactateThreshold ?? null,
        garminPredictions: input.garminPredictions ?? null,
        ltIncluded,
        ltExcludedReason,
        nowMs,
      }
    );
  }

  get hasData(): boolean {
    return this.efforts.length > 0;
  }

  private recencyWeight(dateStr: string): number {
    const parsed = Date.parse(dateStr);
    if (!Number.isFinite(parsed)) return 0.5;
    const daysAgo = Math.max(0, (this.nowMs - parsed) / 86_400_000);
    const w = Math.pow(2, -daysAgo / this.recencyHalflifeDays);
    return Number.isFinite(w) && w > 0 ? w : 0.1;
  }

  /**
   * Constrained weighted least-squares fit of t(d) = (d - D') / CS:
   * - D' clamped strictly to [120, 300] meters
   * - When only long aerobic anchors (>=3500m) exist, floor CS at the fastest >=5K anchor speed
   *   and pin D' to the distance-runner median (200m) when unconstrained CS hits the floor.
   * - Recent PR Ceiling Rule: never allow the fitted CS+D' curve to predict slower than any
   *   accepted PR anchor within the last 180 days.
   */
  private fitConstrainedCriticalSpeed() {
    const csEfforts = this.efforts.filter(
      (e) => e.distance_m >= 1000 && e.distance_m <= 22_000 && e.time_s >= 180 && e.time_s <= 6000
    );
    if (csEfforts.length < 2) return;

    const minD = Math.min(...csEfforts.map((e) => e.distance_m));
    const maxD = Math.max(...csEfforts.map((e) => e.distance_m));
    if (!Number.isFinite(minD) || !Number.isFinite(maxD) || minD <= 0 || maxD / minD < 1.15) {
      return;
    }

    const weights = csEfforts.map((e) => this.recencyWeight(e.date) * e.weight_multiplier);
    const wSum = weights.reduce((acc, w) => acc + w, 0);
    if (!Number.isFinite(wSum) || wSum <= 0) return;

    // Only enforce the >=5K speed floor during fitting when no short (<3500m) anchor identifies D'
    let minCs = 2.2;
    if (minD >= 3500) {
      for (const e of this.efforts) {
        if (e.distance_m >= 4900) {
          const v = e.distance_m / e.time_s;
          if (Number.isFinite(v) && v > minCs) minCs = v;
        }
      }
    }
    const maxCs = 6.8;

    let bestDPrime = D_PRIME_PRIOR_M;
    let bestCs = minCs;
    let bestSse = Infinity;
    let hitFloor = false;

    for (let dPrime = D_PRIME_MIN_M; dPrime <= D_PRIME_MAX_M; dPrime += 1) {
      let num = 0;
      let den = 0;
      let valid = true;
      for (let i = 0; i < csEfforts.length; i++) {
        const x = csEfforts[i].distance_m - dPrime;
        if (x <= 0) {
          valid = false;
          break;
        }
        num += weights[i] * x * csEfforts[i].time_s;
        den += weights[i] * x * x;
      }
      if (!valid || !Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) {
        continue;
      }
      const rawCs = den / num;
      const clampedCs = Math.max(minCs, Math.min(maxCs, rawCs));
      if (!Number.isFinite(clampedCs) || clampedCs <= 0) continue;

      let sse = 0;
      for (let i = 0; i < csEfforts.length; i++) {
        const predT = (csEfforts[i].distance_m - dPrime) / clampedCs;
        const err = csEfforts[i].time_s - predT;
        sse += weights[i] * err * err;
      }
      if (Number.isFinite(sse) && sse < bestSse) {
        bestSse = sse;
        bestDPrime = dPrime;
        bestCs = clampedCs;
        hitFloor = rawCs < minCs;
      }
    }

    if (!Number.isFinite(bestSse) || !Number.isFinite(bestCs) || bestCs <= 0) return;

    if (minD >= 3500 && hitFloor) {
      bestCs = minCs;
      bestDPrime = D_PRIME_PRIOR_M;
    }

    // Recent PR Ceiling Rule: raise CS if needed so (pr.d - D') / CS <= pr.t for every recent accepted PR
    for (const pr of this.efforts) {
      if (pr.kind !== 'pr') continue;
      if (pr.distance_m <= bestDPrime) continue;
      const reqCs = (pr.distance_m - bestDPrime) / pr.time_s;
      if (Number.isFinite(reqCs) && reqCs > bestCs) {
        bestCs = Math.min(maxCs, reqCs);
      }
    }

    this.cs = bestCs;
    this.dPrime = Math.max(D_PRIME_MIN_M, Math.min(D_PRIME_MAX_M, bestDPrime));

    const tBar = csEfforts.reduce((acc, e, i) => acc + weights[i] * e.time_s, 0) / wSum;
    const ssTot = csEfforts.reduce(
      (acc, e, i) => acc + weights[i] * (e.time_s - tBar) ** 2,
      0
    );
    const ssRes = csEfforts.reduce((acc, e, i) => {
      const predT = (e.distance_m - this.dPrime!) / this.cs!;
      return acc + weights[i] * (e.time_s - predT) ** 2;
    }, 0);
    if (Number.isFinite(ssTot) && Number.isFinite(ssRes) && ssTot > 0) {
      this.csR2 = Math.max(0, Math.min(1, 1 - ssRes / ssTot));
    }
  }

  /** Internal VDOT used solely for training-zone pace calculations; never overwrites Garmlink VO2max. */
  private resolveZoneVdot() {
    if (this.vo2max !== null) {
      this.effectiveVdot = this.vo2max;
      return;
    }
    const endurance = this.efforts.filter(
      (e) => e.distance_m >= 1400 && e.distance_m <= 42_200 && e.time_s >= 180
    );
    const anchor = [...endurance].sort(
      (x, y) => Math.abs(Math.log(x.distance_m / 5000)) - Math.abs(Math.log(y.distance_m / 5000))
    )[0];
    const anchorVdot = anchor ? this.vdotFromPerformance(anchor.distance_m, anchor.time_s) : null;
    if (anchorVdot !== null && Number.isFinite(anchorVdot) && anchorVdot >= 20 && anchorVdot <= 90) {
      this.effectiveVdot = Number(anchorVdot.toFixed(1));
    }
  }

  private danielsVdot(distM: number, timeS: number): number | null {
    const tMin = timeS / 60;
    if (!Number.isFinite(distM) || !Number.isFinite(tMin) || distM <= 0 || tMin <= 0) return null;
    const vMMin = distM / tMin;
    const vo2 = -4.6 + 0.182258 * vMMin + 0.000104 * vMMin * vMMin;
    const pctMax =
      0.8 + 0.1894393 * Math.exp(-0.012778 * tMin) + 0.2989558 * Math.exp(-0.1932605 * tMin);
    if (!Number.isFinite(vo2) || !Number.isFinite(pctMax) || pctMax <= 0) return null;
    const res = vo2 / pctMax;
    return Number.isFinite(res) ? res : null;
  }

  vdotFromPerformance(distM: number, timeS: number): number | null {
    if (!Number.isFinite(distM) || !Number.isFinite(timeS) || distM < 1400 || timeS < 180) {
      return null;
    }
    return this.danielsVdot(distM, timeS);
  }

  private predictCs(distM: number): number | null {
    if (
      this.cs === null ||
      this.dPrime === null ||
      !Number.isFinite(this.cs) ||
      !Number.isFinite(this.dPrime) ||
      this.cs <= 0 ||
      distM <= this.dPrime
    ) {
      return null;
    }
    const t = (distM - this.dPrime) / this.cs;
    return Number.isFinite(t) && t > 0 ? t : null;
  }

  private pickRiegelAnchor(targetDistM: number): AnchorEffort | null {
    if (this.efforts.length === 0) return null;
    const pool =
      targetDistM >= 5000 ? this.efforts.filter((e) => e.distance_m >= 1500) : this.efforts;
    const candidates = pool.length > 0 ? pool : this.efforts;

    let best: AnchorEffort | null = null;
    let bestScore = Infinity;
    for (const e of candidates) {
      const distPenalty = Math.abs(Math.log(targetDistM / e.distance_m));
      const score = distPenalty / Math.max(0.25, e.weight_multiplier);
      if (Number.isFinite(score) && score < bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  private predictRiegelFromAnchor(distM: number): number | null {
    const anchor = this.pickRiegelAnchor(distM);
    if (!anchor || !Number.isFinite(this.riegelK)) return null;
    const t = anchor.time_s * Math.pow(distM / anchor.distance_m, this.riegelK);
    return Number.isFinite(t) && t > 0 ? t : null;
  }

  private emptyPrediction(distanceM: number, label: string): RacePrediction {
    return {
      distance_m: distanceM,
      distance_label: label,
      time_s: 0,
      time_fmt: '—',
      fast_s: 0,
      fast_fmt: '—',
      slow_s: 0,
      slow_fmt: '—',
      pace_per_mile_s: 0,
      pace_per_mile: '—',
      theoretical_time_s: 0,
      theoretical_time_fmt: '—',
      volume_penalty_pct: 0,
      readiness_status: 'READY',
      readiness_note: 'Sync Garmlink running activities to compute predictions.',
      models: {},
      adjustments: {},
      adjustment_pct: 0,
    };
  }

  private buildPredictionRecord(
    distanceM: number,
    label: string,
    timeS: number,
    models: Record<string, ModelContribution>,
    margin: number
  ): RacePrediction {
    const safeTime = Number.isFinite(timeS) && timeS > 0 ? timeS : 0;
    const fastS = safeTime * (1 - margin);
    const slowS = safeTime * (1 + margin);
    const paceS = safeTime / (distanceM / 1609.344);
    return {
      distance_m: distanceM,
      distance_label: label,
      time_s: Number(safeTime.toFixed(2)),
      time_fmt: formatTime(safeTime),
      fast_s: Number(fastS.toFixed(2)),
      fast_fmt: formatTime(fastS),
      slow_s: Number(slowS.toFixed(2)),
      slow_fmt: formatTime(slowS),
      pace_per_mile_s: Number(paceS.toFixed(2)),
      pace_per_mile: formatTime(paceS),
      theoretical_time_s: Number(safeTime.toFixed(2)),
      theoretical_time_fmt: formatTime(safeTime),
      volume_penalty_pct: 0,
      readiness_status: 'READY',
      readiness_note: 'Tapered physiological prediction.',
      models,
      adjustments: {},
      adjustment_pct: 0,
    };
  }

  private computeRawDistance(d: number): {
    timeS: number;
    models: Record<string, ModelContribution>;
    margin: number;
  } | null {
    const csTime = this.predictCs(d);
    const riegelTime = this.predictRiegelFromAnchor(d);

    const rawModels: Record<string, number> = {};
    const weightMap: Record<string, number> = {};

    if (d < 4900) {
      if (csTime !== null) {
        rawModels.critical_speed = csTime;
        weightMap.critical_speed = 1.0;
        if (riegelTime !== null) {
          rawModels.calibrated_riegel = riegelTime;
          weightMap.calibrated_riegel = 0.0;
        }
      } else if (riegelTime !== null) {
        rawModels.calibrated_riegel = riegelTime;
        weightMap.calibrated_riegel = 1.0;
      }
    } else if (d <= 5100) {
      if (csTime !== null && riegelTime !== null) {
        rawModels.critical_speed = csTime;
        weightMap.critical_speed = 0.5;
        rawModels.calibrated_riegel = riegelTime;
        weightMap.calibrated_riegel = 0.5;
      } else if (csTime !== null) {
        rawModels.critical_speed = csTime;
        weightMap.critical_speed = 1.0;
      } else if (riegelTime !== null) {
        rawModels.calibrated_riegel = riegelTime;
        weightMap.calibrated_riegel = 1.0;
      }
    } else {
      // Strictly chain >5K distances directly from the predicted 5K time
      const pred5k = this.computeRawDistance(5000);
      if (pred5k && Number.isFinite(pred5k.timeS) && pred5k.timeS > 0) {
        const chained = pred5k.timeS * Math.pow(d / 5000, this.riegelK);
        if (Number.isFinite(chained) && chained > 0) {
          rawModels.calibrated_riegel = chained;
          weightMap.calibrated_riegel = 1.0;
        }
      } else if (riegelTime !== null) {
        rawModels.calibrated_riegel = riegelTime;
        weightMap.calibrated_riegel = 1.0;
      }
    }

    const keys = Object.keys(rawModels);
    if (keys.length === 0) return null;

    const totalW = keys.reduce((acc, k) => acc + (weightMap[k] ?? 0), 0);
    if (!Number.isFinite(totalW) || totalW <= 0) return null;

    const timeS = keys.reduce((acc, k) => acc + rawModels[k] * (weightMap[k] ?? 0), 0) / totalW;
    if (!Number.isFinite(timeS) || timeS <= 0) return null;

    const vals = keys.map((k) => rawModels[k]).filter((v) => Number.isFinite(v) && v > 0);
    const margin =
      vals.length > 1
        ? Math.max(Math.min(((Math.max(...vals) - Math.min(...vals)) / timeS) * 0.45, 0.035), 0.012)
        : 0.02;

    const models: Record<string, ModelContribution> = {};
    for (const k of keys) {
      models[k] = {
        time_s: Number(rawModels[k].toFixed(2)),
        time_fmt: formatTime(rawModels[k]),
        weight: Number(((weightMap[k] ?? 0) / totalW).toFixed(3)),
      };
    }

    return { timeS, models, margin };
  }

  /**
   * Build the full canonical prediction table with hard mathematical invariants:
   * - 800m >= 100s
   * - Strictly increasing pace per mile across 800m < Mile < 3200m < 5K < 10K < Half < Marathon
   * - 10K / 5K ratio strictly inside [2.05, 2.20]
   */
  private getInvariantPredictions(): Map<string, RacePrediction> {
    if (this.cachedPredictions) return this.cachedPredictions;
    const map = new Map<string, RacePrediction>();
    if (!this.hasData) {
      this.cachedPredictions = map;
      return map;
    }

    const entries: Array<{
      label: string;
      d: number;
      timeS: number;
      models: Record<string, ModelContribution>;
      margin: number;
    }> = [];

    for (const label of PRIMARY_DISTANCES) {
      const d = STANDARD_DISTANCES[label];
      const raw = this.computeRawDistance(d);
      if (!raw) continue;
      let t = raw.timeS;
      if (label === '800m') t = Math.max(MIN_800M_TIME_S, t);
      // Recent PR Ceiling Rule: never predict slower than an accepted recent PR at matching distance
      for (const pr of this.efforts) {
        if (pr.kind === 'pr' && Math.abs(pr.distance_m - d) / d <= 0.02) {
          t = Math.min(t, pr.time_s);
        }
      }
      entries.push({ label, d, timeS: t, models: raw.models, margin: raw.margin });
    }

    // Re-chain 10K, Half, Marathon directly from final 5K and enforce 10K/5K in [2.05, 2.20]
    const entry5k = entries.find((e) => e.label === '5K');
    if (entry5k) {
      for (const e of entries) {
        if (e.d > 5000) {
          let t = entry5k.timeS * Math.pow(e.d / 5000, this.riegelK);
          if (e.label === '10K') {
            t = Math.max(entry5k.timeS * RATIO_10K_5K_MIN, Math.min(entry5k.timeS * RATIO_10K_5K_MAX, t));
          }
          e.timeS = t;
          e.models = {
            calibrated_riegel: {
              time_s: Number(t.toFixed(2)),
              time_fmt: formatTime(t),
              weight: 1.0,
            },
          };
        }
      }
    }

    // Enforce strictly increasing pace per mile across the entire ordered table
    for (let i = 1; i < entries.length; i++) {
      const prev = entries[i - 1];
      const curr = entries[i];
      const prevPace = prev.timeS / (prev.d / 1609.344);
      const currPace = curr.timeS / (curr.d / 1609.344);
      if (currPace <= prevPace) {
        const bumpedPace = prevPace + 1.0;
        curr.timeS = bumpedPace * (curr.d / 1609.344);
      }
    }

    // Ensure 10K/5K ratio invariant holds after any monotonicity bump
    const final5k = entries.find((e) => e.label === '5K');
    const final10k = entries.find((e) => e.label === '10K');
    if (final5k && final10k) {
      const min10k = final5k.timeS * RATIO_10K_5K_MIN;
      const max10k = final5k.timeS * RATIO_10K_5K_MAX;
      if (final10k.timeS < min10k) final10k.timeS = min10k;
      else if (final10k.timeS > max10k) final10k.timeS = max10k;
      for (const e of entries) {
        if (e.d > 10_000) {
          const prevIdx = entries.indexOf(e) - 1;
          const prevPace = entries[prevIdx].timeS / (entries[prevIdx].d / 1609.344);
          const currPace = e.timeS / (e.d / 1609.344);
          if (currPace <= prevPace) {
            e.timeS = (prevPace + 1.0) * (e.d / 1609.344);
          }
        }
      }
    }

    for (const e of entries) {
      map.set(e.label, this.buildPredictionRecord(e.d, e.label, e.timeS, e.models, e.margin));
    }

    this.cachedPredictions = map;
    return map;
  }

  predictBase(distanceM: number, label = ''): RacePrediction {
    const d = Number.isFinite(distanceM) && distanceM > 0 ? distanceM : 5000;
    let resolvedLabel = label;
    if (!resolvedLabel) {
      const closest = Object.entries(STANDARD_DISTANCES).reduce((best, curr) =>
        Math.abs(curr[1] - d) < Math.abs(best[1] - d) ? curr : best
      );
      resolvedLabel = Math.abs(closest[1] - d) < 40 ? closest[0] : `${Math.round(d)}m`;
    }

    if (!this.hasData) return this.emptyPrediction(d, resolvedLabel);

    const invMap = this.getInvariantPredictions();
    if (invMap.has(resolvedLabel)) {
      return invMap.get(resolvedLabel)!;
    }

    // Exact 1600m / 1 Mile coupling
    if (Math.abs(d - 1600) < 1 || label === '1600m') {
      const mile = invMap.get('Mile');
      if (!mile) return this.emptyPrediction(1600, '1600m');
      const ratio = 1600 / 1609.344;
      const models: Record<string, ModelContribution> = {};
      for (const [k, m] of Object.entries(mile.models)) {
        const tSub = m.time_s * ratio;
        models[k] = { time_s: Number(tSub.toFixed(2)), time_fmt: formatTime(tSub), weight: m.weight };
      }
      return this.buildPredictionRecord(1600, '1600m', mile.time_s * ratio, models, 0.02);
    }

    if (Math.abs(d - 1609.344) < 1 && invMap.has('Mile')) {
      return { ...invMap.get('Mile')!, distance_label: resolvedLabel };
    }

    // Exact 2 Mile / 3200m coupling
    if (Math.abs(d - 3218.688) < 1 && invMap.has('3200m')) {
      const m32 = invMap.get('3200m')!;
      return this.buildPredictionRecord(3218.688, resolvedLabel, m32.time_s * (3218.688 / 3200), m32.models, 0.02);
    }

    // Any other custom distance: chain from 5K if >5K, otherwise raw CS/Riegel
    if (d > 5000 && invMap.has('5K')) {
      const p5k = invMap.get('5K')!;
      const t = p5k.time_s * Math.pow(d / 5000, this.riegelK);
      return this.buildPredictionRecord(
        d,
        resolvedLabel,
        t,
        { calibrated_riegel: { time_s: Number(t.toFixed(2)), time_fmt: formatTime(t), weight: 1.0 } },
        0.02
      );
    }

    const raw = this.computeRawDistance(d);
    if (!raw) return this.emptyPrediction(d, resolvedLabel);
    const t = Math.abs(d - 800) < 10 ? Math.max(MIN_800M_TIME_S, raw.timeS) : raw.timeS;
    return this.buildPredictionRecord(d, resolvedLabel, t, raw.models, raw.margin);
  }

  predict(distanceLabel: string): RacePrediction {
    const distM = parseDistanceMeters(distanceLabel);
    return this.predictBase(distM, distanceLabel);
  }

  predictAll(): RacePrediction[] {
    const invMap = this.getInvariantPredictions();
    return PRIMARY_DISTANCES.map((d) => invMap.get(d) ?? this.emptyPrediction(STANDARD_DISTANCES[d], d));
  }

  getSummary(): PredictorSummary {
    const csPaceS = this.cs !== null && this.cs > 0 ? 1609.344 / this.cs : null;
    return {
      hasData: this.hasData,
      cs_mps: this.cs !== null ? Number(this.cs.toFixed(3)) : null,
      cs_pace_s_per_mi: csPaceS !== null ? Number(csPaceS.toFixed(1)) : null,
      cs_pace_fmt: csPaceS !== null ? formatPace(csPaceS) : '—',
      d_prime_m: this.dPrime !== null ? Number(this.dPrime.toFixed(1)) : null,
      cs_r2: this.csR2 !== null ? Number(this.csR2.toFixed(3)) : null,
      cs_used: this.cs !== null && this.dPrime !== null,
      riegel_k: Number(this.riegelK.toFixed(3)),
      avg_weekly_miles_4w: this.volume?.avg_weekly_miles ?? null,
      longest_run_miles_4w: this.volume?.longest_run_miles ?? null,
      anchors: this.efforts,
      lt_included: this.ltIncluded,
      lt_excluded_reason: this.ltExcludedReason,
      // Strictly real Garmlink VO2max — never estimated from race predictions
      vo2max: this.vo2max,
      garmin_predictions: this.garminPredictions,
    };
  }

  private paceAtVo2Pct(pct: number): number | null {
    const vdot = this.effectiveVdot ?? this.vo2max;
    if (!vdot || vdot <= 0) return null;
    const targetVo2 = vdot * pct;
    const disc = 0.182258 ** 2 + 4 * 0.000104 * (4.6 + targetVo2);
    if (disc <= 0) return null;
    const vMMin = (-0.182258 + Math.sqrt(disc)) / (2 * 0.000104);
    const vMps = vMMin / 60;
    return vMps > 0 ? 1609.344 / vMps : null;
  }

  getTrainingZones(): TrainingZones {
    const easySlow = this.paceAtVo2Pct(0.62) ?? 525;
    const easyFast = this.paceAtVo2Pct(0.70) ?? 475;
    const marathon = this.paceAtVo2Pct(0.82) ?? 417;
    const thresholdVdot = this.paceAtVo2Pct(0.89) ?? 390;
    const csPace = this.cs ? 1609.344 / this.cs : thresholdVdot;
    const threshold = (thresholdVdot * 2 + Math.min(csPace, thresholdVdot + 10)) / 3;
    const interval = this.paceAtVo2Pct(0.985) ?? 359;
    const rep = this.paceAtVo2Pct(1.072) ?? 335;
    const rep400S = rep / 4.02336;

    return {
      recovery: {
        pace_s: Number((easySlow + 20).toFixed(1)),
        label: `${formatPace(easySlow + 10)}–${formatPace(easySlow + 35)}`,
      },
      easy: {
        pace_s: Number(((easySlow + easyFast) / 2).toFixed(1)),
        label: `${formatPace(easyFast)}–${formatPace(easySlow)}`,
      },
      marathon: { pace_s: Number(marathon.toFixed(1)), label: formatPace(marathon) },
      threshold: {
        pace_s: Number(threshold.toFixed(1)),
        label: `${formatPace(threshold - 4)}–${formatPace(threshold + 4)}`,
      },
      interval: { pace_s: Number(interval.toFixed(1)), label: formatPace(interval) },
      repetition: { pace_s: Number(rep.toFixed(1)), label: formatPace(rep) },
      rep_400m: `${Math.floor(rep400S / 60)}:${(rep400S % 60).toFixed(1).padStart(4, '0')}`,
    };
  }

  getFitnessMetrics(): FitnessMetrics {
    const pace = this.cs ? formatPace(1609.344 / this.cs) : '—';
    let fatigueProfile = 'Balanced Distance';
    if (this.riegelK < 1.065) fatigueProfile = 'Endurance Specialist';
    else if (this.riegelK <= 1.095) fatigueProfile = 'Balanced Distance';
    else fatigueProfile = 'Middle-Distance / Fast-Twitch';

    return {
      critical_speed_mps: this.cs !== null ? Number(this.cs.toFixed(3)) : null,
      critical_speed_pace: pace,
      d_prime_m: this.dPrime !== null ? Number(this.dPrime.toFixed(1)) : null,
      riegel_exponent: Number(this.riegelK.toFixed(3)),
      // Strictly real Garmlink VO2max — never estimated from race predictions
      vo2max: this.vo2max,
      fatigue_profile: fatigueProfile,
      num_efforts: this.efforts.length,
      model_fit_r2: this.csR2 !== null ? Number(this.csR2.toFixed(3)) : null,
      longest_run_miles: this.volume?.longest_run_miles ?? 0,
      avg_weekly_miles: this.volume?.avg_weekly_miles ?? 0,
      lt_hr_bpm: this.lactateThreshold?.hr_bpm ?? 0,
    };
  }
}
