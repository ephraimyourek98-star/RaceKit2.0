import type {
  Effort,
  FitnessMetrics,
  RacePrediction,
  TrainingZones,
  VolumeProfile,
  WatchActivity,
} from './types';
import type { Vo2MaxReading } from './watchData';
import { computeLongestRecentRunM } from './watchData';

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
  '1600m',
  '3200m',
  '5K',
  '10K',
  'Half Marathon',
  'Marathon',
];

export interface GarminRacePredictionsRef {
  time_5k_s?: number | null;
  time_10k_s?: number | null;
  time_half_s?: number | null;
  time_marathon_s?: number | null;
}

export interface AnchorEffort extends Effort {
  time_fmt: string;
  raw_time_s: number;
  raw_time_fmt: string;
  vo2_at_anchor: number | null;
  adjusted_time_s: number;
  adjusted_time_fmt: string;
  kind: 'pr' | 'race' | 'sustained';
  weight_multiplier: number;
  avg_hr?: number | null;
}

export interface GarmlinkPredictorInput {
  activities: WatchActivity[];
  personalRecords?: Effort[];
  vo2max?: number | null;
  vo2maxDisplay?: number | null;
  vo2maxPrecise?: number | null;
  vo2maxHistory?: Vo2MaxReading[];
  volume4w?: VolumeProfile | null;
  longestRecentRunM?: number | null;
  garminPredictions?: GarminRacePredictionsRef | null;
  recencyHalflifeDays?: number;
  nowMs?: number;
}

export interface PredictorSummary {
  hasData: boolean;
  slope_b: number | null;
  coeff_a: number | null;
  fit_r2: number | null;
  single_anchor_fallback: boolean;
  vo2max: number | null;
  vo2max_display: number | null;
  vo2max_precise: number | null;
  avg_weekly_miles_4w: number | null;
  longest_run_miles_4w: number | null;
  longest_recent_run_m: number | null;
  anchors: AnchorEffort[];
  garmin_predictions: GarminRacePredictionsRef | null;
}

export interface PredictorRacePrediction extends RacePrediction {
  isTheoretical: boolean;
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

function isValidAnchorInput(distanceM: number, durationS: number): boolean {
  if (!Number.isFinite(distanceM) || !Number.isFinite(durationS)) return false;
  if (distanceM < 1000 || durationS < 180) return false;
  const speed = distanceM / durationS;
  if (!Number.isFinite(speed) || speed <= 0) return false;
  return speed >= 2.0 && speed <= 7.5;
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

/** Find the nearest recorded Garmlink VO2max on or before `anchorDate`. */
export function lookupVo2MaxOnOrBefore(
  history: Vo2MaxReading[] | null | undefined,
  anchorDate: string
): number | null {
  if (!history || history.length === 0 || !anchorDate) return null;
  const targetDay = anchorDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDay)) return null;

  let bestDate: string | null = null;
  let bestVal: number | null = null;
  for (const r of history) {
    if (!r.date) continue;
    const d = r.date.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d > targetDay) continue;
    const v = r.precise ?? r.value;
    if (!Number.isFinite(v) || v <= 0) continue;
    if (bestDate === null || d > bestDate) {
      bestDate = d;
      bestVal = v;
    }
  }
  return bestVal;
}

/** Remove any normalized anchor slower in average pace than a strictly longer anchor. */
function applyParetoEnvelope(efforts: AnchorEffort[]): AnchorEffort[] {
  const kept: AnchorEffort[] = [];
  for (let i = 0; i < efforts.length; i++) {
    const a = efforts[i];
    const speedA = a.distance_m / a.adjusted_time_s;
    const dominated = efforts.some((b, j) => {
      if (i === j) return false;
      const speedB = b.distance_m / b.adjusted_time_s;
      return b.distance_m > a.distance_m + 50 && speedB >= speedA;
    });
    if (!dominated) kept.push(a);
  }
  return kept;
}

/**
 * Dampened net-aerobic VO2max scaling ratio (subtracts resting VO2 of 3.5 mL/kg/min).
 * Applies only when both values > 10; otherwise returns 1.
 */
export function computeVo2ScaleFactor(
  vo2AtAnchor: number | null | undefined,
  currentVo2Max: number | null | undefined
): number {
  if (
    vo2AtAnchor == null ||
    currentVo2Max == null ||
    !Number.isFinite(vo2AtAnchor) ||
    !Number.isFinite(currentVo2Max) ||
    vo2AtAnchor <= 10 ||
    currentVo2Max <= 10
  ) {
    return 1;
  }
  const scale = Math.pow((vo2AtAnchor - 3.5) / (currentVo2Max - 3.5), 0.65);
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function normalizeTimeWithVo2(
  rawTimeS: number,
  anchorDate: string,
  currentVo2Max: number | null,
  vo2maxHistory: Vo2MaxReading[]
): { vo2AtAnchor: number | null; adjustedTimeS: number } {
  const vo2AtAnchor = lookupVo2MaxOnOrBefore(vo2maxHistory, anchorDate);
  const scale = computeVo2ScaleFactor(vo2AtAnchor, currentVo2Max);
  const scaled = rawTimeS * scale;
  if (Number.isFinite(scaled) && scaled > 0) {
    return { vo2AtAnchor, adjustedTimeS: scaled };
  }
  return { vo2AtAnchor, adjustedTimeS: rawTimeS };
}

/**
 * Gather Garmlink anchors (accepted running PRs 1K/Mile/5K/10K within 180 days +
 * recent running activities within 90 days with distance >= 1000m and duration >= 180s),
 * scale each anchor to current VO2max when a historical reading exists, and build the
 * Pareto performance envelope on the normalized anchors.
 */
export function extractAnchorEfforts(
  activities: WatchActivity[],
  options?: {
    personalRecords?: Effort[];
    currentVo2Max?: number | null;
    vo2maxHistory?: Vo2MaxReading[];
    nowMs?: number;
  }
): AnchorEffort[] {
  const nowMs = options?.nowMs ?? Date.now();
  const currentVo2Max =
    options?.currentVo2Max != null && Number.isFinite(options.currentVo2Max) && options.currentVo2Max > 0
      ? options.currentVo2Max
      : null;
  const vo2maxHistory = options?.vo2maxHistory ?? [];

  const validRuns = activities.filter(
    (a) =>
      isRunningActivity(a.activity_type) &&
      Number.isFinite(a.distance_m) &&
      Number.isFinite(a.duration_s) &&
      a.distance_m > 0 &&
      a.duration_s > 0
  );

  let observedMaxHr: number | null = null;
  for (const run of validRuns) {
    if (run.max_hr != null && Number.isFinite(run.max_hr) && run.max_hr >= 150 && run.max_hr <= 230) {
      if (observedMaxHr === null || run.max_hr > observedMaxHr) {
        observedMaxHr = run.max_hr;
      }
    }
  }

  const candidates: AnchorEffort[] = [];

  // 1. Accepted running personal records (typeId 1=1K, 2=Mile, 3=5K, 4=10K within 180 days)
  for (const pr of options?.personalRecords ?? []) {
    if (pr.source !== 'garmlink_pr' && pr.source !== 'garmlink_mcp') continue;
    const inAllowedRange = ALLOWED_PR_DIST_RANGES.some(
      ([lo, hi]) => pr.distance_m >= lo && pr.distance_m <= hi
    );
    if (!inAllowedRange) continue;
    if (!isValidAnchorInput(pr.distance_m, pr.time_s)) continue;

    const parsedDate = Date.parse(pr.date);
    if (!Number.isFinite(parsedDate)) continue;
    const daysAgo = (nowMs - parsedDate) / 86_400_000;
    if (daysAgo < -1 || daysAgo > 180) continue;

    const dateStr = pr.date.slice(0, 10);
    const { vo2AtAnchor, adjustedTimeS } = normalizeTimeWithVo2(
      pr.time_s,
      dateStr,
      currentVo2Max,
      vo2maxHistory
    );

    candidates.push({
      id: pr.id,
      label: pr.label || 'Garmlink PR',
      distance_m: pr.distance_m,
      time_s: adjustedTimeS,
      time_fmt: formatTime(adjustedTimeS),
      raw_time_s: pr.time_s,
      raw_time_fmt: formatTime(pr.time_s),
      vo2_at_anchor: vo2AtAnchor,
      adjusted_time_s: adjustedTimeS,
      adjusted_time_fmt: formatTime(adjustedTimeS),
      date: dateStr,
      source: 'garmlink_pr',
      kind: 'pr',
      weight_multiplier: 1.0,
      avg_hr: pr.hr_avg ?? null,
    });
  }

  // 2. Recent running activities (last 90 days, distance >= 1000m, duration >= 180s)
  for (const act of validRuns) {
    if (!isValidAnchorInput(act.distance_m, act.duration_s)) continue;

    const name = String(act.name ?? '').trim();
    if (EXCLUDED_NAME_RE.test(name)) continue;

    const parsedDate = Date.parse(act.date);
    if (!Number.isFinite(parsedDate)) continue;
    const daysAgo = (nowMs - parsedDate) / 86_400_000;
    if (daysAgo < -1 || daysAgo > 90) continue;

    const isRaceOrTt = RACE_OR_TT_NAME_RE.test(name);
    const avgHr =
      act.avg_hr != null && Number.isFinite(act.avg_hr) && act.avg_hr >= 80 && act.avg_hr <= 230
        ? act.avg_hr
        : null;

    if (avgHr !== null) {
      if (observedMaxHr !== null) {
        const minHr = isRaceOrTt ? observedMaxHr * 0.80 : observedMaxHr * 0.83;
        if (avgHr < minHr) continue;
      } else if (!isRaceOrTt && avgHr < 155) {
        continue;
      }
    }

    const dateStr = act.date.slice(0, 10);
    const { vo2AtAnchor, adjustedTimeS } = normalizeTimeWithVo2(
      act.duration_s,
      dateStr,
      currentVo2Max,
      vo2maxHistory
    );

    candidates.push({
      id: act.id,
      label: name || 'Run effort',
      distance_m: act.distance_m,
      time_s: adjustedTimeS,
      time_fmt: formatTime(adjustedTimeS),
      raw_time_s: act.duration_s,
      raw_time_fmt: formatTime(act.duration_s),
      vo2_at_anchor: vo2AtAnchor,
      adjusted_time_s: adjustedTimeS,
      adjusted_time_fmt: formatTime(adjustedTimeS),
      date: dateStr,
      source: 'garmlink_mcp',
      kind: isRaceOrTt ? 'race' : 'sustained',
      weight_multiplier: isRaceOrTt ? 1.0 : 0.8,
      avg_hr: avgHr,
    });
  }

  // Keep fastest normalized effort per distance bucket, then apply Pareto envelope
  const bestByBucket = new Map<string, AnchorEffort>();
  for (const cand of candidates) {
    const bucket = distanceBucket(cand.distance_m);
    const prev = bestByBucket.get(bucket);
    const candSpeed = cand.distance_m / cand.adjusted_time_s;
    if (!prev || candSpeed > prev.distance_m / prev.adjusted_time_s) {
      bestByBucket.set(bucket, cand);
    }
  }

  return applyParetoEnvelope([...bestByBucket.values()]).sort((a, b) => a.distance_m - b.distance_m);
}

function toAnchorEffort(
  e: Effort,
  currentVo2Max: number | null,
  vo2maxHistory: Vo2MaxReading[]
): AnchorEffort {
  const existing = e as Partial<AnchorEffort>;
  if (existing.adjusted_time_s != null && existing.raw_time_s != null) {
    return existing as AnchorEffort;
  }
  const dateStr = e.date ? e.date.slice(0, 10) : '';
  const { vo2AtAnchor, adjustedTimeS } = normalizeTimeWithVo2(
    e.time_s,
    dateStr,
    currentVo2Max,
    vo2maxHistory
  );
  return {
    ...e,
    time_s: adjustedTimeS,
    time_fmt: formatTime(adjustedTimeS),
    raw_time_s: e.time_s,
    raw_time_fmt: formatTime(e.time_s),
    vo2_at_anchor: vo2AtAnchor,
    adjusted_time_s: adjustedTimeS,
    adjusted_time_fmt: formatTime(adjustedTimeS),
    kind: existing.kind ?? (e.source === 'garmlink_pr' ? 'pr' : 'race'),
    weight_multiplier:
      existing.weight_multiplier != null &&
      Number.isFinite(existing.weight_multiplier) &&
      existing.weight_multiplier > 0
        ? existing.weight_multiplier
        : 1.0,
    avg_hr: existing.avg_hr ?? null,
  };
}

// ── Pure Log-Log Power-Law Prediction Engine ───────────────────────────────

export class PredictionEngine {
  efforts: AnchorEffort[];
  vo2max: number | null;
  vo2maxDisplay: number | null;
  vo2maxPrecise: number | null;
  recencyHalflifeDays: number;
  volume: VolumeProfile | null;
  longestRecentRunM: number | null;
  nowMs: number;

  coeffA: number | null = null;
  slopeB: number | null = null;
  fitR2: number | null = null;
  singleAnchorFallback = false;
  garminPredictions: GarminRacePredictionsRef | null = null;

  constructor(
    efforts: Array<Effort | AnchorEffort>,
    vo2max: number | null = null,
    volume: VolumeProfile | null = null,
    recencyHalflifeDays = 60,
    options?: {
      vo2maxDisplay?: number | null;
      vo2maxPrecise?: number | null;
      vo2maxHistory?: Vo2MaxReading[];
      longestRecentRunM?: number | null;
      garminPredictions?: GarminRacePredictionsRef | null;
      nowMs?: number;
    }
  ) {
    this.nowMs = options?.nowMs ?? Date.now();
    this.garminPredictions = options?.garminPredictions ?? null;
    this.longestRecentRunM =
      options?.longestRecentRunM != null &&
      Number.isFinite(options.longestRecentRunM) &&
      options.longestRecentRunM > 0
        ? options.longestRecentRunM
        : null;
    this.vo2max =
      vo2max != null && Number.isFinite(vo2max) && vo2max > 0 ? vo2max : null;
    this.vo2maxPrecise =
      options?.vo2maxPrecise != null && Number.isFinite(options.vo2maxPrecise) && options.vo2maxPrecise > 0
        ? Number(options.vo2maxPrecise.toFixed(1))
        : this.vo2max !== null
          ? Number(this.vo2max.toFixed(1))
          : null;
    this.vo2maxDisplay =
      options?.vo2maxDisplay != null && Number.isFinite(options.vo2maxDisplay) && options.vo2maxDisplay > 0
        ? Math.round(options.vo2maxDisplay)
        : this.vo2max !== null
          ? Math.round(this.vo2max)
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

    const currentForScale = this.vo2maxPrecise ?? this.vo2max;
    const history = options?.vo2maxHistory ?? [];

    const mapped = efforts
      .filter(
        (e) =>
          Number.isFinite(e.distance_m) &&
          e.distance_m >= 1000 &&
          Number.isFinite(e.time_s) &&
          e.time_s >= 180
      )
      .map((e) => toAnchorEffort(e, currentForScale, history));

    this.efforts = applyParetoEnvelope(mapped).sort((a, b) => a.distance_m - b.distance_m);
    this.fitPowerLaw();
  }

  static fromGarmlink(input: GarmlinkPredictorInput): PredictionEngine {
    const nowMs = input.nowMs ?? Date.now();
    const currentVo2 =
      input.vo2maxPrecise != null && Number.isFinite(input.vo2maxPrecise) && input.vo2maxPrecise > 0
        ? input.vo2maxPrecise
        : input.vo2max != null && Number.isFinite(input.vo2max) && input.vo2max > 0
          ? input.vo2max
          : input.vo2maxDisplay != null && Number.isFinite(input.vo2maxDisplay) && input.vo2maxDisplay > 0
            ? input.vo2maxDisplay
            : null;

    const anchors = extractAnchorEfforts(input.activities, {
      personalRecords: input.personalRecords ?? [],
      currentVo2Max: currentVo2,
      vo2maxHistory: input.vo2maxHistory ?? [],
      nowMs,
    });

    const longestRecentRunM =
      input.longestRecentRunM !== undefined
        ? input.longestRecentRunM
        : computeLongestRecentRunM(input.activities, nowMs);

    return new PredictionEngine(
      anchors,
      currentVo2,
      input.volume4w ?? null,
      input.recencyHalflifeDays ?? 60,
      {
        vo2maxDisplay: input.vo2maxDisplay ?? null,
        vo2maxPrecise: input.vo2maxPrecise ?? null,
        vo2maxHistory: input.vo2maxHistory ?? [],
        longestRecentRunM,
        garminPredictions: input.garminPredictions ?? null,
        nowMs,
      }
    );
  }

  get hasData(): boolean {
    return this.efforts.length > 0 && this.coeffA !== null && this.slopeB !== null;
  }

  get effectiveVdot(): number | null {
    return this.vo2maxPrecise ?? this.vo2max;
  }

  private recencyWeight(dateStr: string): number {
    const parsed = Date.parse(dateStr);
    if (!Number.isFinite(parsed)) return 0.5;
    const daysAgo = Math.max(0, (this.nowMs - parsed) / 86_400_000);
    const w = Math.pow(2, -daysAgo / this.recencyHalflifeDays);
    return Number.isFinite(w) && w > 0 ? w : 0.1;
  }

  /**
   * Pure log-log weighted least-squares power law fit:
   *   ln(T) = ln(a) + b * ln(D)  =>  T(D) = a * D^b
   * Falls back to b = 1.06 only when a single anchor exists (or zero distance variance).
   */
  private fitPowerLaw() {
    if (this.efforts.length === 0) return;

    const valid = this.efforts.filter(
      (e) =>
        Number.isFinite(e.distance_m) &&
        e.distance_m > 0 &&
        Number.isFinite(e.adjusted_time_s) &&
        e.adjusted_time_s > 0
    );
    if (valid.length === 0) return;

    if (valid.length === 1) {
      const e = valid[0];
      const b = 1.06;
      const a = e.adjusted_time_s / Math.pow(e.distance_m, b);
      if (Number.isFinite(a) && a > 0) {
        this.coeffA = a;
        this.slopeB = b;
        this.fitR2 = null;
        this.singleAnchorFallback = true;
      }
      return;
    }

    const xs = valid.map((e) => Math.log(e.distance_m));
    const ys = valid.map((e) => Math.log(e.adjusted_time_s));
    const weights = valid.map((e) => this.recencyWeight(e.date) * e.weight_multiplier);
    const wSum = weights.reduce((acc, w) => acc + w, 0);
    if (!Number.isFinite(wSum) || wSum <= 0) return;

    const xBar = xs.reduce((acc, x, i) => acc + weights[i] * x, 0) / wSum;
    const yBar = ys.reduce((acc, y, i) => acc + weights[i] * y, 0) / wSum;

    const varX = xs.reduce((acc, x, i) => acc + weights[i] * (x - xBar) ** 2, 0);
    const covXY = xs.reduce((acc, x, i) => acc + weights[i] * (x - xBar) * (ys[i] - yBar), 0);

    if (!Number.isFinite(varX) || !Number.isFinite(covXY) || varX <= 0) {
      const b = 1.06;
      const a = Math.exp(yBar - b * xBar);
      if (Number.isFinite(a) && a > 0) {
        this.coeffA = a;
        this.slopeB = b;
        this.fitR2 = null;
        this.singleAnchorFallback = true;
      }
      return;
    }

    const b = covXY / varX;
    const lnA = yBar - b * xBar;
    const a = Math.exp(lnA);
    if (!Number.isFinite(b) || !Number.isFinite(a) || a <= 0 || b <= 0) return;

    this.coeffA = a;
    this.slopeB = b;
    this.singleAnchorFallback = false;

    const ssTot = ys.reduce((acc, y, i) => acc + weights[i] * (y - yBar) ** 2, 0);
    const ssRes = ys.reduce((acc, y, i) => {
      const yHat = lnA + b * xs[i];
      return acc + weights[i] * (y - yHat) ** 2;
    }, 0);
    if (Number.isFinite(ssTot) && Number.isFinite(ssRes) && ssTot > 0) {
      this.fitR2 = Math.max(0, Math.min(1, 1 - ssRes / ssTot));
    }
  }

  private isDistanceTheoretical(distanceM: number): boolean {
    if (
      this.longestRecentRunM !== null &&
      this.longestRecentRunM > 0 &&
      distanceM > this.longestRecentRunM * 2
    ) {
      return true;
    }
    const weeklyMi = this.volume?.avg_weekly_miles;
    if (weeklyMi != null && Number.isFinite(weeklyMi) && weeklyMi < 20 && distanceM >= 21_097) {
      return true;
    }
    return false;
  }

  private emptyPrediction(distanceM: number, label: string): PredictorRacePrediction {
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
      isTheoretical: false,
    };
  }

  predictBase(distanceM: number, label = ''): PredictorRacePrediction {
    const d = Number.isFinite(distanceM) && distanceM > 0 ? distanceM : 5000;
    let resolvedLabel = label;
    if (!resolvedLabel) {
      const closest = Object.entries(STANDARD_DISTANCES).reduce((best, curr) =>
        Math.abs(curr[1] - d) < Math.abs(best[1] - d) ? curr : best
      );
      resolvedLabel = Math.abs(closest[1] - d) < 40 ? closest[0] : `${Math.round(d)}m`;
    }

    if (!this.hasData || this.coeffA === null || this.slopeB === null) {
      return this.emptyPrediction(d, resolvedLabel);
    }

    const timeS = this.coeffA * Math.pow(d, this.slopeB);
    if (!Number.isFinite(timeS) || timeS <= 0) {
      return this.emptyPrediction(d, resolvedLabel);
    }

    const paceS = timeS / (d / 1609.344);
    const margin = this.singleAnchorFallback ? 0.025 : 0.015;
    const fastS = timeS * (1 - margin);
    const slowS = timeS * (1 + margin);
    const isTheoretical = this.isDistanceTheoretical(d);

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
      readiness_status: isTheoretical ? 'VOLUME STRETCH' : 'READY',
      readiness_note: isTheoretical
        ? 'Theoretical — exceeds 2x longest recent run or low weekly volume for 13.1+ mi.'
        : 'Log-log power law prediction.',
      models: {
        power_law: {
          time_s: Number(timeS.toFixed(2)),
          time_fmt: formatTime(timeS),
          weight: 1.0,
        },
      },
      adjustments: {},
      adjustment_pct: 0,
      isTheoretical,
    };
  }

  predict(distanceLabel: string): PredictorRacePrediction {
    const distM = parseDistanceMeters(distanceLabel);
    return this.predictBase(distM, distanceLabel);
  }

  predictAll(): PredictorRacePrediction[] {
    return PRIMARY_DISTANCES.map((d) => this.predictBase(STANDARD_DISTANCES[d], d));
  }

  getSummary(): PredictorSummary {
    return {
      hasData: this.hasData,
      slope_b: this.slopeB !== null ? Number(this.slopeB.toFixed(4)) : null,
      coeff_a: this.coeffA !== null ? this.coeffA : null,
      fit_r2: this.fitR2 !== null ? Number(this.fitR2.toFixed(3)) : null,
      single_anchor_fallback: this.singleAnchorFallback,
      vo2max: this.vo2maxPrecise ?? this.vo2max,
      vo2max_display: this.vo2maxDisplay,
      vo2max_precise: this.vo2maxPrecise,
      avg_weekly_miles_4w: this.volume?.avg_weekly_miles ?? null,
      longest_run_miles_4w: this.volume?.longest_run_miles ?? null,
      longest_recent_run_m: this.longestRecentRunM,
      anchors: this.efforts,
      garmin_predictions: this.garminPredictions,
    };
  }

  private paceAtVo2Pct(pct: number): number | null {
    const vdot = this.vo2maxPrecise ?? this.vo2max;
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
    const threshold = this.paceAtVo2Pct(0.89) ?? 390;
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
    // Derive ~60-minute reference speed from the fitted power law (no CS+D' split)
    let hourSpeedMps: number | null = null;
    if (this.coeffA !== null && this.slopeB !== null && this.slopeB > 0) {
      const dist60m = Math.pow(3600 / this.coeffA, 1 / this.slopeB);
      const v = dist60m / 3600;
      if (Number.isFinite(v) && v > 0) hourSpeedMps = v;
    }

    let fatigueProfile = 'Balanced Distance';
    if (this.slopeB !== null) {
      if (this.slopeB < 1.06) fatigueProfile = 'Endurance Specialist';
      else if (this.slopeB <= 1.09) fatigueProfile = 'Balanced Distance';
      else fatigueProfile = 'Speed-Oriented';
    }

    return {
      critical_speed_mps: hourSpeedMps !== null ? Number(hourSpeedMps.toFixed(3)) : null,
      critical_speed_pace: hourSpeedMps !== null ? formatPace(1609.344 / hourSpeedMps) : '—',
      d_prime_m: null,
      riegel_exponent: this.slopeB !== null ? Number(this.slopeB.toFixed(3)) : null,
      vo2max: this.vo2maxPrecise ?? this.vo2max,
      fatigue_profile: fatigueProfile,
      num_efforts: this.efforts.length,
      model_fit_r2: this.fitR2 !== null ? Number(this.fitR2.toFixed(3)) : null,
      longest_run_miles: this.volume?.longest_run_miles ?? 0,
      avg_weekly_miles: this.volume?.avg_weekly_miles ?? 0,
      lt_hr_bpm: 0,
    };
  }
}
