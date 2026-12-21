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
  kind: 'race' | 'sustained' | 'lt';
  weight_multiplier: number;
  avg_hr?: number | null;
}

export interface GarmlinkPredictorInput {
  activities: WatchActivity[];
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
 * Higher volume yields a lower exponent (stronger aerobic durability), clamped to [1.04, 1.12].
 */
export function computeRiegelExponent(avgWeeklyMiles4w: number | null | undefined): number {
  if (avgWeeklyMiles4w == null || !Number.isFinite(avgWeeklyMiles4w) || avgWeeklyMiles4w <= 0) {
    return 1.08;
  }
  const raw = 1.12 - ((avgWeeklyMiles4w - 10) / 60) * 0.08;
  return Math.max(1.04, Math.min(1.12, Number(raw.toFixed(4))));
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
  /\b(race|time\s*trial|tt|pr|pb|parkrun|invitational|meet|championship|classic|qualifier|open\s+meet|relay|5k\s*race|10k\s*race|half\s*marathon|marathon|1600m?\s*tt|3200m?\s*tt|mile\s*tt|800m?\s*tt)\b/i;

const SUSTAINED_NAME_RE = /\b(tempo|threshold|lactate|progression|hard|fast\s+finish|time\s+trial|race)\b/i;

function isPhysiologicalSpeed(distanceM: number, durationS: number): boolean {
  if (!Number.isFinite(distanceM) || !Number.isFinite(durationS)) return false;
  if (distanceM < 600 || distanceM > 100_000 || durationS < 90 || durationS > 43_200) return false;
  const speed = distanceM / durationS;
  if (!Number.isFinite(speed) || speed <= 0) return false;
  // Minimum running speed (~12:11/mi) filters walks & stops
  if (speed < 2.2) return false;
  // Upper bounds filter GPS distance spikes by duration/distance class
  if (distanceM < 1000) return speed <= 7.5;
  if (distanceM < 3500) return speed <= 6.9;
  if (distanceM < 12_000) return speed <= 6.4;
  return speed <= 5.9;
}

function distanceBucket(distanceM: number): string {
  if (distanceM < 1200) return '800m';
  if (distanceM < 2400) return 'mile';
  if (distanceM < 4000) return '3200m';
  if (distanceM < 7500) return '5k';
  if (distanceM < 15_000) return '10k';
  if (distanceM < 30_000) return 'half';
  return 'marathon';
}

/**
 * Filter Garmlink running activities down to maximal / near-maximal anchor efforts.
 * Excludes easy runs, warmups/cooldowns, walks, non-running sports, and GPS spikes.
 * Adds Garmlink lactate threshold pace as a ~60-min anchor if measured within 60 days.
 */
export function extractAnchorEfforts(
  activities: WatchActivity[],
  lactateThreshold?: LactateThresholdInput | null,
  options?: { nowMs?: number }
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

  // Derive real observed max HR from synced Garmlink running activities (no assumed constants)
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
  const maxAnchorAgeDays = 365;

  for (const act of validRuns) {
    if (!isPhysiologicalSpeed(act.distance_m, act.duration_s)) continue;

    const name = String(act.name ?? '').trim();
    if (EXCLUDED_NAME_RE.test(name)) continue;

    const parsedDate = Date.parse(act.date);
    if (!Number.isFinite(parsedDate)) continue;
    const daysAgo = (nowMs - parsedDate) / 86_400_000;
    if (daysAgo < -1 || daysAgo > maxAnchorAgeDays) continue;

    const isRaceOrTt = RACE_OR_TT_NAME_RE.test(name);
    const isSustainedName = SUSTAINED_NAME_RE.test(name);
    const avgHr =
      act.avg_hr != null && Number.isFinite(act.avg_hr) && act.avg_hr >= 80 && act.avg_hr <= 230
        ? act.avg_hr
        : null;

    // Exclude clearly sub-maximal runs when heart rate telemetry is present
    if (avgHr !== null) {
      if (ltHr !== null) {
        const minHr = isRaceOrTt ? ltHr * 0.88 : ltHr * 0.92;
        if (avgHr < minHr) continue;
      } else if (observedMaxHr !== null) {
        const minHr = isRaceOrTt ? observedMaxHr * 0.80 : observedMaxHr * 0.84;
        if (avgHr < minHr) continue;
      } else if (!isRaceOrTt && avgHr < 158) {
        continue;
      }
    }

    const highHrEffort =
      avgHr !== null &&
      ((ltHr !== null && avgHr >= ltHr * 0.92) ||
        (ltHr === null && observedMaxHr !== null && avgHr >= observedMaxHr * 0.84) ||
        (ltHr === null && observedMaxHr === null && avgHr >= 165));

    if (!isRaceOrTt && !highHrEffort && !(isSustainedName && avgHr === null && act.distance_m >= 1500)) {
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
      weight_multiplier: isRaceOrTt ? 1.0 : 0.75,
      avg_hr: avgHr,
    });
  }

  // Keep the top sustained effort (fastest pace) per distance bucket so repeated runs at one distance don't dominate WLS
  const bestByBucket = new Map<string, AnchorEffort>();
  for (const cand of candidates) {
    const bucket = distanceBucket(cand.distance_m);
    const prev = bestByBucket.get(bucket);
    const candSpeed = cand.distance_m / cand.time_s;
    if (!prev) {
      bestByBucket.set(bucket, cand);
      continue;
    }
    const prevSpeed = prev.distance_m / prev.time_s;
    // Prefer race over sustained if speeds are close; otherwise take faster sustained effort
    if (cand.kind === 'race' && prev.kind !== 'race' && candSpeed >= prevSpeed * 0.97) {
      bestByBucket.set(bucket, cand);
    } else if (prev.kind === 'race' && cand.kind !== 'race' && prevSpeed >= candSpeed * 0.97) {
      continue;
    } else if (candSpeed > prevSpeed) {
      bestByBucket.set(bucket, cand);
    }
  }

  const anchors = [...bestByBucket.values()];

  // Include Garmlink LT pace as a ~60-minute anchor if measured within 60 days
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
      ltExcludedReason = 'LT pace missing measurement date (60-day recency required).';
    } else {
      const ltMs = Date.parse(lactateThreshold.date);
      if (!Number.isFinite(ltMs)) {
        ltExcludedReason = 'LT measurement date is invalid.';
      } else {
        const ltDaysAgo = (nowMs - ltMs) / 86_400_000;
        if (ltDaysAgo > 60) {
          ltExcludedReason = `LT pace is ${Math.floor(ltDaysAgo)} days old (older than 60-day window).`;
        } else if (ltDaysAgo < -1) {
          ltExcludedReason = 'LT measurement date is in the future.';
        } else {
          const ltDistM = Math.round(rawSpeed * 3600);
          if (Number.isFinite(ltDistM) && ltDistM >= 7200 && ltDistM <= 24_500) {
            anchors.push({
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
            });
            ltIncluded = true;
          }
        }
      }
    }
  }

  anchors.sort((a, b) => a.distance_m - b.distance_m);
  return { anchors, ltIncluded, ltExcludedReason };
}

function toAnchorEffort(e: Effort): AnchorEffort {
  const existing = e as Partial<AnchorEffort>;
  return {
    ...e,
    time_fmt: existing.time_fmt ?? formatTime(e.time_s),
    kind: existing.kind ?? (e.source === 'garmlink_lt' ? 'lt' : 'race'),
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
      vo2max != null && Number.isFinite(vo2max) && vo2max >= 20 && vo2max <= 90 ? vo2max : null;
    this.volume =
      volume &&
      Number.isFinite(volume.avg_weekly_miles) &&
      volume.avg_weekly_miles > 0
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
          e.distance_m > 0 &&
          Number.isFinite(e.time_s) &&
          e.time_s > 0
      )
      .map(toAnchorEffort)
      .sort((a, b) => a.distance_m - b.distance_m);

    this.fitCriticalSpeed();
    this.resolveVdot();
  }

  static fromGarmlink(input: GarmlinkPredictorInput): PredictionEngine {
    const nowMs = input.nowMs ?? Date.now();
    const { anchors, ltIncluded, ltExcludedReason } = extractAnchorEfforts(
      input.activities,
      input.lactateThreshold ?? null,
      { nowMs }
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
   * Weighted least-squares fit of t(d) = (d - D') / CS = (1/CS)*d + (-D'/CS).
   * Requires 2+ distinct-distance efforts (max(d)/min(d) >= 1.15) within 600m..22000m.
   */
  private fitCriticalSpeed() {
    const csEfforts = this.efforts.filter(
      (e) => e.distance_m >= 600 && e.distance_m <= 22_000 && e.time_s >= 90 && e.time_s <= 6000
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

    const dBar = csEfforts.reduce((acc, e, i) => acc + weights[i] * e.distance_m, 0) / wSum;
    const tBar = csEfforts.reduce((acc, e, i) => acc + weights[i] * e.time_s, 0) / wSum;

    const varD = csEfforts.reduce(
      (acc, e, i) => acc + weights[i] * (e.distance_m - dBar) ** 2,
      0
    );
    const covDt = csEfforts.reduce(
      (acc, e, i) => acc + weights[i] * (e.distance_m - dBar) * (e.time_s - tBar),
      0
    );

    if (!Number.isFinite(varD) || !Number.isFinite(covDt) || varD <= 0 || covDt <= 0) return;

    const slope = covDt / varD; // 1 / CS
    const intercept = tBar - slope * dBar; // -D' / CS
    if (!Number.isFinite(slope) || !Number.isFinite(intercept) || slope <= 0) return;

    const cs = 1 / slope;
    const dPrime = -intercept * cs;

    if (
      !Number.isFinite(cs) ||
      !Number.isFinite(dPrime) ||
      cs < 2.0 ||
      cs > 6.8 ||
      dPrime < 0 ||
      dPrime > 1000
    ) {
      return;
    }

    this.cs = cs;
    this.dPrime = dPrime;

    const ssTot = csEfforts.reduce(
      (acc, e, i) => acc + weights[i] * (e.time_s - tBar) ** 2,
      0
    );
    const ssRes = csEfforts.reduce(
      (acc, e, i) => acc + weights[i] * (e.time_s - (slope * e.distance_m + intercept)) ** 2,
      0
    );
    if (Number.isFinite(ssTot) && Number.isFinite(ssRes) && ssTot > 0) {
      this.csR2 = Math.max(0, Math.min(1, 1 - ssRes / ssTot));
    }
  }

  private resolveVdot() {
    // Purely from synced Garmlink anchor efforts (never blends Garmin native predictions)
    const endurance = this.efforts.filter(
      (e) => e.distance_m >= 1400 && e.distance_m <= 42_200 && e.time_s >= 180
    );
    const anchor = [...endurance].sort(
      (x, y) => Math.abs(Math.log(x.distance_m / 5000)) - Math.abs(Math.log(y.distance_m / 5000))
    )[0];
    const anchorVdot = anchor ? this.vdotFromPerformance(anchor.distance_m, anchor.time_s) : null;

    if (anchorVdot !== null && Number.isFinite(anchorVdot) && anchorVdot >= 20 && anchorVdot <= 90) {
      this.effectiveVdot = Number(anchorVdot.toFixed(1));
    } else if (this.vo2max !== null) {
      this.effectiveVdot = Number(this.vo2max.toFixed(1));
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
      targetDistM >= 5000
        ? this.efforts.filter((e) => e.distance_m >= 1500)
        : this.efforts;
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

  private predictRiegel(distM: number): number | null {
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

  predictBase(distanceM: number, label = ''): RacePrediction {
    const d = Number.isFinite(distanceM) && distanceM > 0 ? distanceM : 5000;
    let resolvedLabel = label;
    if (!resolvedLabel) {
      const closest = Object.entries(STANDARD_DISTANCES).reduce((best, curr) =>
        Math.abs(curr[1] - d) < Math.abs(best[1] - d) ? curr : best
      );
      resolvedLabel = Math.abs(closest[1] - d) < 40 ? closest[0] : `${Math.round(d)}m`;
    }

    if (!this.hasData) {
      return this.emptyPrediction(d, resolvedLabel);
    }

    // 1600m / Mile exact scaling
    if (Math.abs(d - 1600) < 1 && label === '1600m') {
      const milePred = this.predictBase(1609.344, 'Mile');
      if (milePred.time_s <= 0) return this.emptyPrediction(1600, '1600m');
      const ratio = 1600 / 1609.344;
      const models: Record<string, ModelContribution> = {};
      for (const [k, m] of Object.entries(milePred.models)) {
        const tSub = m.time_s * ratio;
        models[k] = { time_s: Number(tSub.toFixed(2)), time_fmt: formatTime(tSub), weight: m.weight };
      }
      const timeS = milePred.time_s * ratio;
      const fastS = milePred.fast_s * ratio;
      const slowS = milePred.slow_s * ratio;
      return {
        ...milePred,
        distance_m: 1600,
        distance_label: '1600m',
        time_s: Number(timeS.toFixed(2)),
        time_fmt: formatTime(timeS),
        fast_s: Number(fastS.toFixed(2)),
        fast_fmt: formatTime(fastS),
        slow_s: Number(slowS.toFixed(2)),
        slow_fmt: formatTime(slowS),
        theoretical_time_s: Number(timeS.toFixed(2)),
        theoretical_time_fmt: formatTime(timeS),
        models,
      };
    }

    const csTime = this.predictCs(d);
    const riegelTime = this.predictRiegel(d);

    const rawModels: Record<string, number> = {};
    const weightMap: Record<string, number> = {};

    if (d < 4900) {
      // 800m, Mile (1600m), 3200m: Critical Speed + D' primary, fall back to Riegel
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
      // 5K: bridge CS + D' and dynamic Riegel when both exist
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
      // 10K, Half Marathon, Marathon: dynamic Riegel scaled by 4-week Garmlink volume
      if (riegelTime !== null) {
        rawModels.calibrated_riegel = riegelTime;
        weightMap.calibrated_riegel = 1.0;
      } else if (csTime !== null) {
        rawModels.critical_speed = csTime;
        weightMap.critical_speed = 1.0;
      }
    }

    const keys = Object.keys(rawModels);
    if (keys.length === 0) {
      return this.emptyPrediction(d, resolvedLabel);
    }

    const totalW = keys.reduce((acc, k) => acc + (weightMap[k] ?? 0), 0);
    if (!Number.isFinite(totalW) || totalW <= 0) {
      return this.emptyPrediction(d, resolvedLabel);
    }

    const timeS = keys.reduce((acc, k) => acc + rawModels[k] * (weightMap[k] ?? 0), 0) / totalW;
    if (!Number.isFinite(timeS) || timeS <= 0) {
      return this.emptyPrediction(d, resolvedLabel);
    }

    const vals = keys.map((k) => rawModels[k]).filter((v) => Number.isFinite(v) && v > 0);
    const margin =
      vals.length > 1
        ? Math.max(Math.min(((Math.max(...vals) - Math.min(...vals)) / timeS) * 0.45, 0.035), 0.012)
        : 0.02;

    const fastS = timeS * (1 - margin);
    const slowS = timeS * (1 + margin);
    const paceS = timeS / (d / 1609.344);

    const models: Record<string, ModelContribution> = {};
    for (const k of keys) {
      const w = (weightMap[k] ?? 0) / totalW;
      models[k] = {
        time_s: Number(rawModels[k].toFixed(2)),
        time_fmt: formatTime(rawModels[k]),
        weight: Number(w.toFixed(3)),
      };
    }

    return {
      distance_m: d,
      distance_label: resolvedLabel,
      time_s: Number(timeS.toFixed(2)),
      time_fmt: formatTime(timeS),
      fast_s: Number(fastS.toFixed(2)),
      fast_fmt: formatTime(fastS),
      slow_s: Number(slowS.toFixed(2)),
      slow_fmt: formatTime(slowS),
      pace_per_mile_s: Number(paceS.toFixed(2)),
      pace_per_mile: formatTime(paceS),
      theoretical_time_s: Number(timeS.toFixed(2)),
      theoretical_time_fmt: formatTime(timeS),
      volume_penalty_pct: 0,
      readiness_status: 'READY',
      readiness_note: 'Tapered physiological prediction (no readiness penalties applied).',
      models,
      adjustments: {},
      adjustment_pct: 0,
    };
  }

  predict(distanceLabel: string): RacePrediction {
    const distM = parseDistanceMeters(distanceLabel);
    return this.predictBase(distM, distanceLabel);
  }

  predictAll(): RacePrediction[] {
    return PRIMARY_DISTANCES.map((d) => this.predict(d));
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
      vo2max: this.effectiveVdot ?? this.vo2max ?? null,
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
    if (this.riegelK < 1.06) fatigueProfile = 'Endurance Specialist';
    else if (this.riegelK <= 1.09) fatigueProfile = 'Balanced Distance';
    else fatigueProfile = 'Middle-Distance / Fast-Twitch';

    return {
      critical_speed_mps: this.cs !== null ? Number(this.cs.toFixed(3)) : null,
      critical_speed_pace: pace,
      d_prime_m: this.dPrime !== null ? Number(this.dPrime.toFixed(1)) : null,
      riegel_exponent: Number(this.riegelK.toFixed(3)),
      vo2max: this.effectiveVdot
        ? Number(this.effectiveVdot.toFixed(1))
        : this.vo2max
          ? Number(this.vo2max.toFixed(1))
          : null,
      fatigue_profile: fatigueProfile,
      num_efforts: this.efforts.length,
      model_fit_r2: this.csR2 !== null ? Number(this.csR2.toFixed(3)) : null,
      longest_run_miles: this.volume?.longest_run_miles ?? 0,
      avg_weekly_miles: this.volume?.avg_weekly_miles ?? 0,
      lt_hr_bpm: this.lactateThreshold?.hr_bpm ?? 0,
    };
  }
}
