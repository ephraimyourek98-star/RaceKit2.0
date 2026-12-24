import type { FitnessMetrics, HealthSnapshot, TrainingZones, WatchActivity } from './types';

export type SeasonId = 'xc' | 'track' | 'summer_base';

export interface SeasonInfo {
  id: SeasonId;
  label: string;
  phase: string;
  dateWindow: string;
  primaryFocus: string;
  defaultSurface: 'track' | 'road_turf';
}

export type PracticeArchetype =
  | 'race'
  | 'speed'
  | 'intervals'
  | 'threshold'
  | 'long_run'
  | 'easy';

export interface PracticeDay {
  date: string; // YYYY-MM-DD
  weekdayIdx: number; // 0=Sun..6=Sat
  weekday: string; // 'Mon'..'Sun'
  season: SeasonId;
  archetype: PracticeArchetype;
  isHard: boolean;
  isTrack: boolean;
  totalDistanceMi: number;
  totalDistanceM: number;
  totalDurationS: number;
  avgPaceSecPerMi: number | null;
  avgHr: number | null;
  maxHr: number | null;
  maxAerobicTe: number;
  maxAnaerobicTe: number;
  primaryName: string;
  workoutNotes: string[];
  sessionCount: number;
}

export interface WeekdayPattern {
  weekdayIdx: number; // 1=Mon..6=Sat, 0=Sun
  weekday: string;
  sampleCount: number;
  dominantArchetype: PracticeArchetype | 'off';
  dominantLabel: string;
  hardRatePct: number;
  avgMiles: number;
  trackRatePct: number;
}

export interface SignatureWorkout {
  date: string;
  weekday: string;
  archetype: PracticeArchetype;
  title: string;
  note: string | null;
  distanceLabel: string;
  paceLabel: string;
  teSummary: string;
}

export interface CoachPatternProfile {
  season: SeasonInfo;
  analyzedDaysCount: number;
  inSeasonDaysCount: number;
  usedFallbackAllTime: boolean;
  avgHardDaysPerWeek: number;
  avgRunDaysPerWeek: number;
  avgWeeklyMiles: number;
  typicalEasyMiles: number;
  typicalWorkoutMiles: number;
  typicalLongRunMiles: number;
  typicalHardSpacingDays: number | null;
  usesFloatRecoveries: boolean;
  trackSessionPct: number;
  weekdayPatterns: WeekdayPattern[];
  signatureWorkouts: SignatureWorkout[];
  recentDays: PracticeDay[];
  coachTraits: string[];
}

export type SoloFocusOverride =
  | 'auto'
  | 'intervals'
  | 'speed'
  | 'threshold'
  | 'easy'
  | 'long_run'
  | 'pre_meet';

export type SoloFacility = 'track' | 'road_turf' | 'treadmill';
export type LegsFeel = 'fresh' | 'normal' | 'heavy';

export type RecommendedIntent =
  | 'recovery'
  | 'easy_aerobic'
  | 'speed_neuromuscular'
  | 'track_intervals'
  | 'threshold_tempo'
  | 'long_run'
  | 'pre_meet_shakeout';

export interface HealthHistoryLike {
  date?: string;
  sleep_seconds?: number | null;
  sleep_hours?: number | null;
  sleep_score?: number | null;
  hrv_last_night?: number | null;
  hrv_baseline_low?: number | null;
  hrv_baseline_high?: number | null;
}

export interface ReadinessDecision {
  recommendedIntent: RecommendedIntent;
  intentLabel: string;
  readinessTier: 'green' | 'caution' | 'recover';
  volumeScale: number; // 0.65 - 1.05
  hrCapBpm: number;
  acwr: number | null;
  hrv: number | null;
  hrvBaselineLow: number | null;
  hrvBaselineHigh: number | null;
  sleepHours: number | null;
  sleepScore: number | null;
  bodyBattery: number | null;
  restingHr: number | null;
  hardDaysLast7d: number;
  daysSinceLastHard: number | null;
  yesterdayArchetype: PracticeArchetype | null;
  todayTypicalArchetype: PracticeArchetype | 'off';
  reasons: string[];
}

export interface SoloWorkoutBlock {
  label: string;
  prescription: string;
  target_pace: string;
  recovery: string;
  notes?: string;
}

export interface SoloWorkoutPlan {
  title: string;
  workout_type: RecommendedIntent;
  season_phase: string;
  coach_match_label: string;
  effort_level: 'Recovery' | 'Easy' | 'Moderate' | 'Hard' | 'Speed';
  total_miles_est: number;
  estimated_minutes: number;
  hr_guardrail: string;
  warmup: string;
  main_set: SoloWorkoutBlock[];
  cooldown: string;
  why_coach_would_give_this: string[];
  adjustments: {
    if_heavy: string;
    if_feeling_great: string;
  };
  post_run_notes: string;
  source?: 'ai_coach_twin' | 'pattern_engine_fallback';
  model_used?: string;
  generated_at?: string;
}

export interface SoloWorkoutRequest {
  todayDate: string;
  seasonOverride?: 'auto' | SeasonId;
  focusOverride?: SoloFocusOverride;
  facility?: SoloFacility;
  legsFeel?: LegsFeel;
  daysToMeet?: number | null;
  coachNotes?: string;
  extraRequest?: string;
  profile: CoachPatternProfile;
  decision: ReadinessDecision;
  zones?: TrainingZones | null;
  fitness?: FitnessMetrics | null;
  health?: HealthSnapshot | null;
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const DISPLAY_WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export function fmtPaceFromSecPerMi(secPerMi: number | null | undefined): string {
  if (secPerMi == null || !Number.isFinite(secPerMi) || secPerMi <= 0) return '—';
  let m = Math.floor(secPerMi / 60);
  let s = Math.round(secPerMi % 60);
  if (s === 60) {
    m += 1;
    s = 0;
  }
  return `${m}:${String(s).padStart(2, '0')}/mi`;
}

export function isRunningLikeActivity(a: WatchActivity): boolean {
  const t = String(a.activity_type ?? '').toLowerCase();
  const n = String(a.name ?? '').toLowerCase();
  if (/cycl|bike|swim|strength|weight|yoga|walk|hik|elliptical|row|golf|ski/.test(t)) return false;
  if (/run|track|trail|treadmill/.test(t)) return true;
  if (/run|track|5k|mile|1600|800|xc|cross country|tempo|interval/.test(n)) return true;
  return false;
}

function parseIsoDateParts(dateStr: string): { year: number; month: number; day: number; weekdayIdx: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr ?? '').trim());
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    const dt = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    return { year, month, day, weekdayIdx: dt.getUTCDay() };
  }
  const now = new Date();
  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
    weekdayIdx: now.getDay(),
  };
}

function daysBetweenDates(olderIso: string, newerIso: string): number {
  const a = parseIsoDateParts(olderIso);
  const b = parseIsoDateParts(newerIso);
  const msA = Date.UTC(a.year, a.month - 1, a.day);
  const msB = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Season Calendar:
 * - Cross Country: Aug 1 – Nov 14
 * - Track: Nov 16 – Summer (Indoor Nov 16 – Feb 29, Outdoor Mar 1 – May 31, Summer Base Jun 1 – Jul 31)
 */
export function getSeasonInfoForDate(
  dateStr: string,
  override: 'auto' | SeasonId = 'auto'
): SeasonInfo {
  const { month, day } = parseIsoDateParts(dateStr);
  const mmdd = month * 100 + day;

  if (override === 'xc') {
    const phase =
      mmdd >= 1021 && mmdd <= 1114
        ? 'XC Championship Peak & Taper'
        : mmdd >= 901 && mmdd <= 1020
          ? 'Mid-Season XC (Threshold & 5K Strength)'
          : 'Cross Country Aerobic & Hill Strength';
    return {
      id: 'xc',
      label: 'Cross Country',
      phase,
      dateWindow: 'Aug 1 – Nov 14',
      primaryFocus: '5K aerobic strength, threshold/tempo runs, hills, and longer 1000m–1mi repeats',
      defaultSurface: 'road_turf',
    };
  }

  if (override === 'summer_base') {
    return {
      id: 'summer_base',
      label: 'Summer Base',
      phase: 'Summer Base & Aerobic Bridge',
      dateWindow: 'Jun 1 – Jul 31',
      primaryFocus: 'Consistent Zone 2 mileage, hill strides, and relaxed aerobic progression into XC',
      defaultSurface: 'road_turf',
    };
  }

  if (override === 'track') {
    const isOutdoor = mmdd >= 301 && mmdd <= 731;
    return {
      id: 'track',
      label: isOutdoor ? 'Outdoor Track' : 'Indoor Track',
      phase: isOutdoor
        ? mmdd >= 421
          ? 'Outdoor Track Championship Peak'
          : 'Outdoor Track Build & Race Rhythm'
        : mmdd >= 1116 && mmdd <= 1215
          ? 'Indoor Track Build (Speed & Aerobic Base)'
          : 'Indoor Track Competition (Intervals, Floats & Speed)',
      dateWindow: 'Nov 16 – Summer',
      primaryFocus: 'Track intervals (200m–1000m), float recoveries, short speed/flys, and 800m–mile rhythm',
      defaultSurface: 'track',
    };
  }

  // Auto-detect from exact calendar rules
  if (mmdd >= 801 && mmdd <= 1114) {
    return getSeasonInfoForDate(dateStr, 'xc');
  }
  if (mmdd >= 601 && mmdd <= 731) {
    return getSeasonInfoForDate(dateStr, 'summer_base');
  }
  // Nov 15 transition + Nov 16 through May 31 -> Track
  return getSeasonInfoForDate(dateStr, 'track');
}

export function archetypeLabel(a: PracticeArchetype | 'off'): string {
  switch (a) {
    case 'race':
      return 'Meet / Race';
    case 'speed':
      return 'Speed / Flys';
    case 'intervals':
      return 'Track Intervals';
    case 'threshold':
      return 'Tempo / Threshold';
    case 'long_run':
      return 'Long Run';
    case 'easy':
      return 'Easy Aerobic';
    default:
      return 'Off / Light';
  }
}

function median(vals: number[]): number {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function groupActivitiesIntoPracticeDays(
  activities: WatchActivity[],
  workoutOverrides: Record<string, { note?: string }> = {},
  zones?: TrainingZones | null
): PracticeDay[] {
  const runs = activities.filter(
    (a) => isRunningLikeActivity(a) && a.distance_m >= 100 && a.duration_s >= 20 && Boolean(a.date)
  );
  const byDate = new Map<string, WatchActivity[]>();
  for (const r of runs) {
    const d = r.date.slice(0, 10);
    const list = byDate.get(d);
    if (list) list.push(r);
    else byDate.set(d, [r]);
  }

  const thresholdPace = zones?.threshold?.pace_s ?? 380;
  const easyPace = zones?.easy?.pace_s ?? 475;

  const days: PracticeDay[] = [];
  for (const [date, list] of byDate.entries()) {
    const { weekdayIdx } = parseIsoDateParts(date);
    const season = getSeasonInfoForDate(date, 'auto').id;

    let totalDistanceM = 0;
    let totalDurationS = 0;
    let maxAerobicTe = 0;
    let maxAnaerobicTe = 0;
    let maxHr: number | null = null;
    let hrWeightedSum = 0;
    let hrWeightDur = 0;
    let isTrack = false;
    const notes: string[] = [];

    // Primary activity = longest or highest-TE session of the day
    let primary = list[0];
    let primaryScore = -1;

    for (const a of list) {
      totalDistanceM += a.distance_m;
      totalDurationS += a.duration_s;
      const aero = a.aerobic_te ?? 0;
      const ana = a.anaerobic_te ?? 0;
      if (aero > maxAerobicTe) maxAerobicTe = aero;
      if (ana > maxAnaerobicTe) maxAnaerobicTe = ana;
      if (a.max_hr != null && (maxHr == null || a.max_hr > maxHr)) maxHr = a.max_hr;
      if (a.avg_hr != null && a.avg_hr > 0) {
        hrWeightedSum += a.avg_hr * a.duration_s;
        hrWeightDur += a.duration_s;
      }
      if (
        /track/i.test(a.activity_type) ||
        /\btrack\b/i.test(a.name)
      ) {
        isTrack = true;
      }

      const rawId = a.id.replace(/^garmin-/, '');
      const ov = workoutOverrides[a.id] ?? workoutOverrides[rawId] ?? workoutOverrides[`garmin-${rawId}`];
      if (ov?.note?.trim()) {
        notes.push(ov.note.trim());
      }

      const score = a.distance_m / 1000 + aero * 1.4 + ana * 2.0 + (ov?.note ? 4 : 0);
      if (score > primaryScore) {
        primaryScore = score;
        primary = a;
      }
    }

    const totalDistanceMi = Number((totalDistanceM / 1609.344).toFixed(2));
    const avgPaceSecPerMi =
      totalDistanceM > 50 && totalDurationS > 0
        ? Math.round(totalDurationS / (totalDistanceM / 1609.344))
        : null;
    const avgHr = hrWeightDur > 0 ? Math.round(hrWeightedSum / hrWeightDur) : null;

    const combinedText = `${list.map((x) => x.name).join(' ')} ${notes.join(' ')}`.toLowerCase();

    // Classify the day's workout archetype
    let archetype: PracticeArchetype = 'easy';
    const hasIntervalNote =
      /\b\d+\s*[x×]\s*\d+|\bfloat|\binterval|\breps?\b|\bladders?\b|\b400s|\b200s|\b600s|\b800s|\b1000s|\b1ks?\b/i.test(
        combinedText
      );
    const hasSpeedNote =
      /\bfly|\bsprint|\baccel|\b30m|\b60m|\b100m|\b150m|\bspeed\b|\bblock starts/i.test(combinedText);
    const hasTempoNote = /\btempo\b|\bthreshold\b|\bcruise\b|\bprogression\b|\bcv\b/i.test(combinedText);
    const hasRaceNote =
      /\brace\b|\bmeet\b|\binvite\b|\binvitational\b|\bchampionship\b|\btime trial\b|\b5k\b|\bclassic\b|\bshowcase\b|\bstate\b|\bconference\b|\b4x800\b|\b4x400\b/i.test(
        combinedText
      );

    if (hasRaceNote) {
      archetype = 'race';
    } else if (
      hasSpeedNote ||
      (isTrack && maxAnaerobicTe >= 2.0 && totalDistanceMi <= 3.6 && maxAerobicTe < 3.4) ||
      (isTrack && totalDistanceMi <= 2.4 && maxAnaerobicTe >= 1.5)
    ) {
      archetype = 'speed';
    } else if (
      hasIntervalNote ||
      (isTrack && (maxAnaerobicTe >= 1.8 || maxAerobicTe >= 3.2)) ||
      maxAnaerobicTe >= 2.3
    ) {
      archetype = 'intervals';
    } else if (
      hasTempoNote ||
      (!isTrack &&
        totalDistanceMi >= 2.5 &&
        avgPaceSecPerMi != null &&
        (avgPaceSecPerMi <= thresholdPace + 22 ||
          (maxAerobicTe >= 3.5 && avgPaceSecPerMi <= easyPace - 25)))
    ) {
      archetype = 'threshold';
    } else if (
      !isTrack &&
      totalDistanceMi >= (season === 'xc' ? 6.5 : 5.5) &&
      (avgPaceSecPerMi == null || avgPaceSecPerMi >= easyPace - 35)
    ) {
      archetype = 'long_run';
    } else {
      archetype = 'easy';
    }

    const isHard =
      archetype === 'race' ||
      archetype === 'speed' ||
      archetype === 'intervals' ||
      archetype === 'threshold';

    days.push({
      date,
      weekdayIdx,
      weekday: WEEKDAY_NAMES[weekdayIdx],
      season,
      archetype,
      isHard,
      isTrack,
      totalDistanceMi,
      totalDistanceM: Math.round(totalDistanceM),
      totalDurationS: Math.round(totalDurationS),
      avgPaceSecPerMi,
      avgHr,
      maxHr,
      maxAerobicTe: Number(maxAerobicTe.toFixed(1)),
      maxAnaerobicTe: Number(maxAnaerobicTe.toFixed(1)),
      primaryName: primary.name,
      workoutNotes: notes,
      sessionCount: list.length,
    });
  }

  days.sort((a, b) => b.date.localeCompare(a.date));
  return days;
}

export function analyzeCoachPatterns(
  activities: WatchActivity[],
  todayDate: string,
  options?: {
    seasonOverride?: 'auto' | SeasonId;
    workoutOverrides?: Record<string, { note?: string }>;
    zones?: TrainingZones | null;
  }
): CoachPatternProfile {
  const season = getSeasonInfoForDate(todayDate, options?.seasonOverride ?? 'auto');
  const allDays = groupActivitiesIntoPracticeDays(
    activities,
    options?.workoutOverrides ?? {},
    options?.zones
  );

  // Filter to active season; if fewer than 6 days in-season, blend with recent history so patterns still work
  const inSeasonDays = allDays.filter((d) => {
    if (season.id === 'xc') return d.season === 'xc';
    if (season.id === 'summer_base') return d.season === 'summer_base' || d.season === 'xc';
    return d.season === 'track';
  });
  const usedFallbackAllTime = inSeasonDays.length < 6 && allDays.length > inSeasonDays.length;
  const sampleDays = usedFallbackAllTime ? allDays.slice(0, 60) : inSeasonDays.slice(0, 80);

  // Compute weekly averages over covered span (up to last 6 weeks in sample)
  const recentSample = sampleDays.slice(0, 42);
  let weeksSpan = 1;
  if (recentSample.length >= 2) {
    const spanDays = Math.max(
      7,
      daysBetweenDates(recentSample[recentSample.length - 1].date, recentSample[0].date) + 1
    );
    weeksSpan = Math.max(1, spanDays / 7);
  }
  const hardSample = recentSample.filter((d) => d.isHard);
  const avgHardDaysPerWeek = Number((hardSample.length / weeksSpan).toFixed(1));
  const avgRunDaysPerWeek = Number(Math.min(7, recentSample.length / weeksSpan).toFixed(1));
  const avgWeeklyMiles = Number(
    (recentSample.reduce((sum, d) => sum + d.totalDistanceMi, 0) / weeksSpan).toFixed(1)
  );

  const easyMilesArr = sampleDays.filter((d) => d.archetype === 'easy').map((d) => d.totalDistanceMi);
  const workoutMilesArr = sampleDays
    .filter((d) => d.archetype === 'intervals' || d.archetype === 'threshold' || d.archetype === 'speed')
    .map((d) => d.totalDistanceMi);
  const longMilesArr = sampleDays.filter((d) => d.archetype === 'long_run').map((d) => d.totalDistanceMi);

  const typicalEasyMiles = Number(
    (easyMilesArr.length > 0 ? median(easyMilesArr) : season.id === 'xc' ? 4.5 : 4.0).toFixed(1)
  );
  const typicalWorkoutMiles = Number(
    (workoutMilesArr.length > 0 ? median(workoutMilesArr) : season.id === 'xc' ? 5.5 : 4.5).toFixed(1)
  );
  const typicalLongRunMiles = Number(
    (longMilesArr.length > 0 ? median(longMilesArr) : Math.max(6.0, typicalEasyMiles * 1.5)).toFixed(1)
  );

  // Spacing between hard days
  const hardChrono = [...sampleDays].filter((d) => d.isHard).sort((a, b) => a.date.localeCompare(b.date));
  const gaps: number[] = [];
  for (let i = 1; i < hardChrono.length; i++) {
    const gap = daysBetweenDates(hardChrono[i - 1].date, hardChrono[i].date);
    if (gap >= 1 && gap <= 10) gaps.push(gap);
  }
  const typicalHardSpacingDays = gaps.length > 0 ? Number(median(gaps).toFixed(1)) : null;

  // Mon-Sun weekday patterns
  const weekdayPatterns: WeekdayPattern[] = DISPLAY_WEEKDAY_ORDER.map((wdIdx) => {
    const wdDays = sampleDays.filter((d) => d.weekdayIdx === wdIdx);
    if (wdDays.length === 0) {
      return {
        weekdayIdx: wdIdx,
        weekday: WEEKDAY_NAMES[wdIdx],
        sampleCount: 0,
        dominantArchetype: 'off',
        dominantLabel: 'Off / Light',
        hardRatePct: 0,
        avgMiles: 0,
        trackRatePct: 0,
      };
    }

    const counts: Record<PracticeArchetype, number> = {
      race: 0,
      speed: 0,
      intervals: 0,
      threshold: 0,
      long_run: 0,
      easy: 0,
    };
    for (const d of wdDays) counts[d.archetype] += 1;

    const hardCount = wdDays.filter((d) => d.isHard).length;
    const hardRatePct = Math.round((hardCount / wdDays.length) * 100);
    const trackRatePct = Math.round((wdDays.filter((d) => d.isTrack).length / wdDays.length) * 100);
    const avgMiles = Number(
      (wdDays.reduce((s, d) => s + d.totalDistanceMi, 0) / wdDays.length).toFixed(1)
    );

    // Pick dominant archetype; if >= 45% hard on that weekday, pick dominant hard type
    let dominant: PracticeArchetype = 'easy';
    if (hardRatePct >= 45) {
      const hardTypes: PracticeArchetype[] = ['intervals', 'speed', 'threshold', 'race'];
      dominant = hardTypes.reduce((best, cur) => (counts[cur] > counts[best] ? cur : best), 'intervals');
    } else {
      const allTypes: PracticeArchetype[] = ['easy', 'long_run', 'intervals', 'threshold', 'speed', 'race'];
      dominant = allTypes.reduce((best, cur) => (counts[cur] > counts[best] ? cur : best), 'easy');
    }

    return {
      weekdayIdx: wdIdx,
      weekday: WEEKDAY_NAMES[wdIdx],
      sampleCount: wdDays.length,
      dominantArchetype: dominant,
      dominantLabel: archetypeLabel(dominant),
      hardRatePct,
      avgMiles,
      trackRatePct,
    };
  });

  // Signature workouts (prefer user-annotated workouts + top hard/long sessions in season)
  const usesFloatRecoveries = sampleDays.some((d) =>
    d.workoutNotes.some((n) => /\bfloat/i.test(n)) || /\bfloat/i.test(d.primaryName)
  );
  const trackSessionPct =
    sampleDays.length > 0
      ? Math.round((sampleDays.filter((d) => d.isTrack).length / sampleDays.length) * 100)
      : 0;

  const signaturePool = sampleDays
    .filter((d) => d.isHard || d.archetype === 'long_run' || d.workoutNotes.length > 0)
    .sort((a, b) => {
      const aHasNote = a.workoutNotes.length > 0 ? 1 : 0;
      const bHasNote = b.workoutNotes.length > 0 ? 1 : 0;
      if (aHasNote !== bHasNote) return bHasNote - aHasNote;
      return b.date.localeCompare(a.date);
    })
    .slice(0, 8);

  const signatureWorkouts: SignatureWorkout[] = signaturePool.map((d) => ({
    date: d.date,
    weekday: d.weekday,
    archetype: d.archetype,
    title: d.primaryName,
    note: d.workoutNotes[0] ?? null,
    distanceLabel: d.isTrack
      ? `${Math.round(d.totalDistanceM / 10) * 10} m (${d.totalDistanceMi.toFixed(1)} mi)`
      : `${d.totalDistanceMi.toFixed(2)} mi`,
    paceLabel: fmtPaceFromSecPerMi(d.avgPaceSecPerMi),
    teSummary:
      d.maxAerobicTe > 0 || d.maxAnaerobicTe > 0
        ? `${d.maxAerobicTe.toFixed(1)} aero / ${d.maxAnaerobicTe.toFixed(1)} anaero`
        : '—',
  }));

  // Human-readable coach traits
  const coachTraits: string[] = [];
  const hardDaysNames = weekdayPatterns
    .filter((w) => w.sampleCount >= 1 && w.hardRatePct >= 45)
    .map((w) => `${w.weekday} (${w.dominantLabel})`);
  if (hardDaysNames.length > 0) {
    coachTraits.push(`Quality days cluster on ${hardDaysNames.join(', ')}`);
  }
  coachTraits.push(
    `${season.label} cadence: ~${avgHardDaysPerWeek} hard sessions/wk across ~${avgRunDaysPerWeek} run days (${avgWeeklyMiles} mi/wk)`
  );
  coachTraits.push(
    `Typical volume: ${typicalEasyMiles} mi easy · ${typicalWorkoutMiles} mi workout days · ${typicalLongRunMiles} mi long runs`
  );
  if (usesFloatRecoveries) {
    coachTraits.push('Uses active float recoveries (e.g. 200m floats) between track reps');
  }
  if (typicalHardSpacingDays != null) {
    coachTraits.push(`Median spacing between hard sessions: ${typicalHardSpacingDays} day(s)`);
  }
  if (trackSessionPct >= 25) {
    coachTraits.push(`${trackSessionPct}% of analyzed ${season.label.toLowerCase()} days include track work`);
  }

  return {
    season,
    analyzedDaysCount: sampleDays.length,
    inSeasonDaysCount: inSeasonDays.length,
    usedFallbackAllTime,
    avgHardDaysPerWeek,
    avgRunDaysPerWeek,
    avgWeeklyMiles,
    typicalEasyMiles,
    typicalWorkoutMiles,
    typicalLongRunMiles,
    typicalHardSpacingDays,
    usesFloatRecoveries,
    trackSessionPct,
    weekdayPatterns,
    signatureWorkouts,
    recentDays: allDays.slice(0, 12),
    coachTraits,
  };
}

export function assessTodayReadiness(args: {
  todayDate: string;
  profile: CoachPatternProfile;
  health?: HealthSnapshot | null;
  healthHistory?: HealthHistoryLike[];
  fitness?: FitnessMetrics | null;
  focusOverride?: SoloFocusOverride;
  legsFeel?: LegsFeel;
  daysToMeet?: number | null;
}): ReadinessDecision {
  const {
    todayDate,
    profile,
    health,
    healthHistory = [],
    fitness,
    focusOverride = 'auto',
    legsFeel = 'normal',
    daysToMeet = null,
  } = args;

  const { weekdayIdx } = parseIsoDateParts(todayDate);
  const todayPattern = profile.weekdayPatterns.find((w) => w.weekdayIdx === weekdayIdx);
  const todayTypicalArchetype = todayPattern?.dominantArchetype ?? 'easy';

  // Use latest measured sleep/HRV from healthHistory if today's night hasn't synced yet
  const latestSleepRec =
    health?.sleep_hours != null || (health?.sleep_seconds ?? 0) > 0
      ? health
      : healthHistory.find((r) => (r.sleep_seconds ?? 0) > 0 || (r.sleep_hours ?? 0) > 0) ?? null;
  const latestHrvRec =
    health?.hrv_last_night != null
      ? health
      : healthHistory.find((r) => r.hrv_last_night != null) ?? null;

  const sleepHours =
    latestSleepRec?.sleep_hours != null
      ? Number(latestSleepRec.sleep_hours.toFixed(1))
      : latestSleepRec?.sleep_seconds
        ? Number((latestSleepRec.sleep_seconds / 3600).toFixed(1))
        : null;
  const sleepScore = latestSleepRec?.sleep_score ?? null;
  const hrv = latestHrvRec?.hrv_last_night ?? null;
  const hrvBaselineLow =
    health?.hrv_baseline_low ?? latestHrvRec?.hrv_baseline_low ?? null;
  const hrvBaselineHigh =
    health?.hrv_baseline_high ?? latestHrvRec?.hrv_baseline_high ?? null;
  const bodyBattery = health?.body_battery ?? null;
  const restingHr = health?.resting_hr ?? null;
  const rhrAvg7d = health?.resting_hr_avg_7d ?? null;
  const acwr = health?.acwr_ratio ?? null;

  // Recent 7-day training sequence (excluding today if already logged, or noting if ran today)
  const pastDays = profile.recentDays.filter((d) => d.date < todayDate);
  const last7Days = pastDays.filter((d) => daysBetweenDates(d.date, todayDate) <= 7);
  const hardDaysLast7d = last7Days.filter((d) => d.isHard).length;
  const lastHard = pastDays.find((d) => d.isHard) ?? null;
  const daysSinceLastHard = lastHard ? daysBetweenDates(lastHard.date, todayDate) : null;
  const yesterdayDay = pastDays.find((d) => daysBetweenDates(d.date, todayDate) === 1) ?? null;
  const yesterdayArchetype = yesterdayDay?.archetype ?? null;

  const reasons: string[] = [];
  let fatigueFlags = 0;

  if (acwr != null && acwr >= 1.5) {
    fatigueFlags += 2;
    reasons.push(`ACWR is elevated at ${acwr.toFixed(2)} (sweet spot 0.8–1.3) — protect against overload`);
  } else if (acwr != null && acwr >= 1.35) {
    fatigueFlags += 1;
    reasons.push(`ACWR is building at ${acwr.toFixed(2)} — keep total volume controlled`);
  }

  if (hrv != null && hrvBaselineLow != null && hrv < hrvBaselineLow) {
    fatigueFlags += 2;
    reasons.push(`Overnight HRV (${hrv} ms) is below your ${hrvBaselineLow}–${hrvBaselineHigh ?? hrvBaselineLow} ms baseline`);
  } else if (hrv != null && hrvBaselineLow != null && hrv <= hrvBaselineLow + 3) {
    fatigueFlags += 1;
    reasons.push(`Overnight HRV (${hrv} ms) is near the bottom of your baseline (${hrvBaselineLow} ms)`);
  }

  if (sleepHours != null && sleepHours < 6.2) {
    fatigueFlags += 1;
    reasons.push(`Short sleep (${sleepHours}h) — trim intensity/volume slightly`);
  }
  if (restingHr != null && rhrAvg7d != null && restingHr >= rhrAvg7d + 4) {
    fatigueFlags += 1;
    reasons.push(`Resting HR (${restingHr} bpm) is +${Math.round(restingHr - rhrAvg7d)} bpm above your 7-day avg`);
  }
  if (legsFeel === 'heavy') {
    fatigueFlags += 2;
    reasons.push('Legs feel heavy/sore — prioritize aerobic flush or scaled-back reps');
  }

  if (yesterdayDay?.isHard) {
    reasons.push(`Yesterday was a hard ${archetypeLabel(yesterdayDay.archetype).toLowerCase()} session (${yesterdayDay.totalDistanceMi} mi)`);
  }

  const isLowAerobicShortage =
    health?.training_balance_feedback === 'AEROBIC_LOW_SHORTAGE' ||
    (health?.load_aerobic_low != null &&
      health?.load_aerobic_low_min != null &&
      health.load_aerobic_low < health.load_aerobic_low_min);
  if (isLowAerobicShortage) {
    reasons.push('Garmin shows a Low Aerobic shortage — Zone 2 aerobic miles fill your biggest gap');
  }

  const readinessTier: 'green' | 'caution' | 'recover' =
    fatigueFlags >= 3 ? 'recover' : fatigueFlags >= 1 ? 'caution' : 'green';
  const volumeScale =
    readinessTier === 'recover' ? 0.72 : readinessTier === 'caution' ? 0.85 : legsFeel === 'fresh' ? 1.0 : 0.95;

  const ltHr = fitness?.lt_hr_bpm ?? 176;
  const easyHrCap = Math.min(155, Math.max(140, Math.round(ltHr * 0.83)));

  // Determine recommended intent
  let recommendedIntent: RecommendedIntent = 'easy_aerobic';

  if (focusOverride !== 'auto') {
    switch (focusOverride) {
      case 'intervals':
        recommendedIntent = 'track_intervals';
        break;
      case 'speed':
        recommendedIntent = 'speed_neuromuscular';
        break;
      case 'threshold':
        recommendedIntent = 'threshold_tempo';
        break;
      case 'long_run':
        recommendedIntent = 'long_run';
        break;
      case 'pre_meet':
        recommendedIntent = 'pre_meet_shakeout';
        break;
      default:
        recommendedIntent = readinessTier === 'recover' ? 'recovery' : 'easy_aerobic';
        break;
    }
    reasons.unshift(`Athlete selected focus: ${focusOverride.replace('_', ' ')}`);
  } else if (daysToMeet != null && daysToMeet === 1) {
    recommendedIntent = 'pre_meet_shakeout';
    reasons.unshift('Meet is tomorrow — pre-meet shakeout + light strides to stay sharp and fresh');
  } else if (daysToMeet != null && daysToMeet === 2) {
    recommendedIntent = 'easy_aerobic';
    reasons.unshift('Meet is in 2 days — keep today easy aerobic with 4 short strides');
  } else if (readinessTier === 'recover') {
    recommendedIntent = yesterdayDay?.isHard ? 'recovery' : 'easy_aerobic';
  } else if (
    yesterdayDay?.isHard &&
    !(yesterdayDay.archetype === 'speed' && todayTypicalArchetype === 'intervals' && readinessTier === 'green')
  ) {
    // Standard hard/easy principle (except coach-learned Mon speed -> Tue intervals when green)
    recommendedIntent = 'easy_aerobic';
    reasons.unshift('Following hard/easy rhythm after yesterday’s quality session');
  } else if (todayTypicalArchetype === 'intervals') {
    recommendedIntent = profile.season.id === 'xc' ? 'threshold_tempo' : 'track_intervals';
    reasons.unshift(`Matches your coach’s typical ${WEEKDAY_NAMES[weekdayIdx]} slot (${archetypeLabel(todayTypicalArchetype)})`);
  } else if (todayTypicalArchetype === 'speed') {
    recommendedIntent = 'speed_neuromuscular';
    reasons.unshift(`Matches your coach’s typical ${WEEKDAY_NAMES[weekdayIdx]} speed/neuromuscular slot`);
  } else if (todayTypicalArchetype === 'threshold') {
    recommendedIntent = 'threshold_tempo';
    reasons.unshift(`Matches your coach’s typical ${WEEKDAY_NAMES[weekdayIdx]} threshold slot`);
  } else if (todayTypicalArchetype === 'long_run') {
    recommendedIntent = 'long_run';
    reasons.unshift(`Matches your coach’s typical ${WEEKDAY_NAMES[weekdayIdx]} long-run slot`);
  } else if (
    readinessTier === 'green' &&
    hardDaysLast7d < Math.max(2, Math.round(profile.avgHardDaysPerWeek)) &&
    (daysSinceLastHard == null || daysSinceLastHard >= 2)
  ) {
    recommendedIntent =
      profile.season.id === 'xc'
        ? 'threshold_tempo'
        : profile.season.id === 'summer_base'
          ? 'easy_aerobic'
          : 'track_intervals';
    reasons.unshift(`Fresh recovery + ${daysSinceLastHard ?? 'several'} days since last hard effort — green light for quality`);
  } else {
    recommendedIntent = 'easy_aerobic';
    if (todayPattern && todayPattern.sampleCount > 0) {
      reasons.unshift(`Matches your coach’s typical ${WEEKDAY_NAMES[weekdayIdx]} rhythm (${todayPattern.dominantLabel})`);
    }
  }

  const intentLabelMap: Record<RecommendedIntent, string> = {
    recovery: 'Recovery Flush',
    easy_aerobic: 'Easy Aerobic + Strides',
    speed_neuromuscular: 'Short Speed / Flys',
    track_intervals: 'Track Intervals',
    threshold_tempo: 'Threshold / Tempo',
    long_run: 'Aerobic Long Run',
    pre_meet_shakeout: 'Pre-Meet Shakeout',
  };

  const hrCapBpm =
    recommendedIntent === 'recovery'
      ? Math.max(138, easyHrCap - 5)
      : recommendedIntent === 'easy_aerobic' || recommendedIntent === 'pre_meet_shakeout' || recommendedIntent === 'long_run'
        ? easyHrCap
        : Math.min(198, Math.round(ltHr * 1.07));

  return {
    recommendedIntent,
    intentLabel: intentLabelMap[recommendedIntent],
    readinessTier,
    volumeScale,
    hrCapBpm,
    acwr,
    hrv,
    hrvBaselineLow,
    hrvBaselineHigh,
    sleepHours,
    sleepScore,
    bodyBattery,
    restingHr,
    hardDaysLast7d,
    daysSinceLastHard,
    yesterdayArchetype,
    todayTypicalArchetype,
    reasons: reasons.slice(0, 5),
  };
}

export function buildSoloWorkoutPrompt(req: SoloWorkoutRequest): {
  systemPrompt: string;
  userPrompt: string;
} {
  const {
    todayDate,
    facility = req.profile.season.defaultSurface,
    legsFeel = 'normal',
    daysToMeet = null,
    coachNotes = '',
    extraRequest = '',
    profile,
    decision,
    zones,
    fitness,
    health,
  } = req;

  const easyPace = zones?.easy?.label ?? '7:45–8:20/mi';
  const recPace = zones?.recovery?.label ?? '8:30–9:00/mi';
  const threshPace = zones?.threshold?.label ?? '6:15–6:25/mi';
  const intPace = zones?.interval?.label ?? '5:40–5:55/mi';
  const repPace = zones?.repetition?.label ?? '5:15–5:30/mi';

  const systemPrompt = `You are the athlete's digital Coach Twin inside RaceKit — an experienced high school cross-country and track distance coach who mirrors the athlete's REAL coach's structure, seasonal calendar, and habits whenever the athlete has a solo day without team practice.

CRITICAL RULES:
1. Follow the active season strictly:
   - Cross Country (Aug 1 – Nov 14): 5K aerobic strength, hilly/road/turf runs, tempo/threshold, longer repeats (1000m–1mi).
   - Track (Nov 16 – Summer): Indoor/Outdoor track speed, 200m–1000m intervals, float recoveries (if coach uses floats), short speed/flys (30m–100m), 800m–1600m race rhythm.
   - Summer Base (Jun 1 – Jul 31): Zone 2 aerobic base, strides, gentle progressions.
2. UNIT RULES (STRICT):
   - ALL paces MUST be in min/mile (/mi). NEVER use /km.
   - Track interval/speed rep distances and float/rest distances MUST be in meters (e.g. "6 × 600m w/ 200m float", "4 × 30m flys + 4 × 100m").
   - Warmup, cooldown, easy runs, tempos, and total volume MUST be in miles (mi).
3. RESPECT LIVE METRICS & SAFETY:
   - Honor the Readiness Decision (${decision.recommendedIntent}, tier: ${decision.readinessTier}, volume scale: ${Math.round(decision.volumeScale * 100)}%).
   - Never fabricate past workouts or metrics that are not in the prompt.
4. MATCH THE REAL COACH:
   - Mirror the athlete's mined weekly rhythm, typical mileage, float/rest habits, signature workouts, and any custom Coach Notes provided.
   - Do NOT repeat yesterday's exact workout.
5. OUTPUT FORMAT: Return ONLY one valid JSON object matching this exact schema (no markdown fences, no prose outside JSON):
{
  "title": "Short realistic practice title",
  "workout_type": "recovery" | "easy_aerobic" | "speed_neuromuscular" | "track_intervals" | "threshold_tempo" | "long_run" | "pre_meet_shakeout",
  "season_phase": "Active season & phase label",
  "coach_match_label": "e.g. Tuesday Track Interval Slot or Recovery Pivot",
  "effort_level": "Recovery" | "Easy" | "Moderate" | "Hard" | "Speed",
  "total_miles_est": number,
  "estimated_minutes": number,
  "hr_guardrail": "e.g. Keep easy/WU/CD <= 148 bpm; reps controlled in Z4–Z5",
  "warmup": "Specific warmup in miles + drills/strides",
  "main_set": [
    {
      "label": "Block name (e.g. Main Reps, Float Recovery, Strides)",
      "prescription": "Exact reps & distance (meters on track, miles on road)",
      "target_pace": "Exact /mi pace range",
      "recovery": "Exact float or standing/jog rest",
      "notes": "Short form/pacing cue"
    }
  ],
  "cooldown": "Specific cooldown in miles + mobility",
  "why_coach_would_give_this": [
    "3-4 concise bullets tying mined coach patterns + today's exact Garmin metrics"
  ],
  "adjustments": {
    "if_heavy": "1 concise sentence on how to dial back mid-workout",
    "if_feeling_great": "1 concise sentence on how to progress safely without overcooking"
  },
  "post_run_notes": "1 short recovery/fueling/lifting tip"
}`;

  const rhythmSummary = profile.weekdayPatterns
    .map(
      (w) =>
        `- ${w.weekday}: ${w.dominantLabel} (${w.sampleCount}d logged, ${w.hardRatePct}% hard, avg ${w.avgMiles} mi)`
    )
    .join('\n');

  const sigSummary =
    profile.signatureWorkouts.length > 0
      ? profile.signatureWorkouts
          .slice(0, 6)
          .map(
            (s) =>
              `- ${s.date} (${s.weekday}) [${archetypeLabel(s.archetype)}]: ${s.title}${
                s.note ? ` | Athlete note: "${s.note}"` : ''
              } — ${s.distanceLabel}, ${s.paceLabel}, TE ${s.teSummary}`
          )
          .join('\n')
      : '- No signature workouts logged yet';

  const recentSummary =
    profile.recentDays.length > 0
      ? profile.recentDays
          .slice(0, 8)
          .map(
            (d) =>
              `- ${d.date} (${d.weekday}): ${archetypeLabel(d.archetype)} · ${d.totalDistanceMi} mi · ${fmtPaceFromSecPerMi(
                d.avgPaceSecPerMi
              )} · TE ${d.maxAerobicTe}/${d.maxAnaerobicTe}${
                d.workoutNotes.length > 0 ? ` · "${d.workoutNotes[0]}"` : ''
              }`
          )
          .join('\n')
      : '- No recent runs';

  const userPrompt = `Design today's solo practice workout for ${todayDate}.

=== SEASON & PHASE ===
Season: ${profile.season.label} (${profile.season.dateWindow})
Phase: ${profile.season.phase}
Focus: ${profile.season.primaryFocus}

=== MINED COACH BLUEPRINT (FROM ${profile.analyzedDaysCount} GARMIN PRACTICE DAYS) ===
Traits:
${profile.coachTraits.map((t) => `- ${t}`).join('\n')}

Weekly Rhythm:
${rhythmSummary}

Signature Workouts in This Season:
${sigSummary}

Athlete's Custom Coach Notes:
${coachNotes.trim() || 'None provided'}

=== LAST 8 PRACTICE DAYS ===
${recentSummary}

=== TODAY'S LIVE METRICS & READINESS DECISION ===
Recommended Intent: ${decision.intentLabel} (${decision.recommendedIntent})
Readiness Tier: ${decision.readinessTier.toUpperCase()} (volume scale: ${Math.round(decision.volumeScale * 100)}%)
Suggested HR Cap: <= ${decision.hrCapBpm} bpm (on easy/aerobic segments)
ACWR: ${decision.acwr != null ? decision.acwr.toFixed(2) : 'N/A'} (${health?.acwr_status ?? 'N/A'})
Overnight HRV: ${decision.hrv != null ? `${decision.hrv} ms` : 'N/A'} (baseline ${
    decision.hrvBaselineLow != null ? `${decision.hrvBaselineLow}–${decision.hrvBaselineHigh ?? decision.hrvBaselineLow} ms` : 'N/A'
  })
Sleep: ${decision.sleepHours != null ? `${decision.sleepHours}h (score ${decision.sleepScore ?? 'N/A'})` : 'N/A'}
Body Battery: ${decision.bodyBattery != null ? `${decision.bodyBattery}/100` : 'N/A'} | Resting HR: ${decision.restingHr ?? 'N/A'} bpm
4-Week Load Balance: Low Aero ${health?.load_aerobic_low ?? 'N/A'} | High Aero ${health?.load_aerobic_high ?? 'N/A'} | Anaerobic ${health?.load_anaerobic ?? 'N/A'} (${health?.training_balance_feedback ?? 'N/A'})
VO2max: ${fitness?.vo2max ?? health?.vo2max ?? 'N/A'} | Critical Speed: ${fitness?.critical_speed_pace ?? 'N/A'}
Hard days in last 7d: ${decision.hardDaysLast7d} | Days since last hard: ${decision.daysSinceLastHard ?? 'N/A'}
Decision Reasons:
${decision.reasons.map((r) => `- ${r}`).join('\n')}

=== ATHLETE PACE ZONES (STRICTLY /MI) ===
Recovery: ${recPace} | Easy: ${easyPace} | Threshold: ${threshPace} | Interval: ${intPace} | Repetition: ${repPace}

=== TODAY'S CONSTRAINTS ===
Facility: ${facility === 'track' ? 'Track available' : facility === 'treadmill' ? 'Treadmill' : 'Roads / Grass only (no track)'}
Legs feel: ${legsFeel}
Days until next meet: ${daysToMeet != null ? `${daysToMeet} day(s)` : 'None soon'}
Extra athlete request: ${extraRequest.trim() || 'None'}`;

  return { systemPrompt, userPrompt };
}

/** Deterministic coach-matched workout generator used when LLM is unavailable or times out. */
export function buildDeterministicSoloWorkout(req: SoloWorkoutRequest): SoloWorkoutPlan {
  const { profile, decision, zones, facility = profile.season.defaultSurface } = req;
  const easyPace = zones?.easy?.label ?? '7:45–8:20/mi';
  const recPace = zones?.recovery?.label ?? '8:30–9:00/mi';
  const threshPace = zones?.threshold?.label ?? '6:15–6:25/mi';
  const intPace = zones?.interval?.label ?? '5:40–5:55/mi';
  const repPace = zones?.repetition?.label ?? '5:15–5:30/mi';
  const scale = decision.volumeScale;
  const isTrackSeason = profile.season.id === 'track';
  const useFloats = profile.usesFloatRecoveries;

  const easyMi = Number(Math.max(2.5, Math.min(6.0, profile.typicalEasyMiles * scale)).toFixed(1));
  const longMi = Number(Math.max(5.5, Math.min(9.5, profile.typicalLongRunMiles * scale)).toFixed(1));

  if (decision.recommendedIntent === 'pre_meet_shakeout') {
    return {
      title: 'Pre-Meet Shakeout + Race Strides',
      workout_type: 'pre_meet_shakeout',
      season_phase: profile.season.phase,
      coach_match_label: 'Pre-Meet Tune-Up',
      effort_level: 'Easy',
      total_miles_est: 2.5,
      estimated_minutes: 25,
      hr_guardrail: `Keep easy shakeout <= ${decision.hrCapBpm} bpm`,
      warmup: '5 min dynamic drills (A-skips, leg swings, ankle pops)',
      main_set: [
        {
          label: 'Shakeout Run',
          prescription: '2.0 mi easy conversational',
          target_pace: easyPace,
          recovery: 'Continuous',
          notes: 'Stay loose and relaxed; do not press pace.',
        },
        {
          label: 'Race-Rhythm Strides',
          prescription: '4 × 100m smooth accelerations',
          target_pace: repPace,
          recovery: 'Walk back (60–90s full recovery)',
          notes: 'Tall posture, quick turnover, zero straining.',
        },
      ],
      cooldown: '0.3 mi easy jog + light hip/calf mobility',
      why_coach_would_give_this: decision.reasons.length > 0 ? decision.reasons : ['Keeps legs snappy for tomorrow’s meet without adding fatigue.'],
      adjustments: {
        if_heavy: 'Cut shakeout to 1.5 mi and do just 3 short 80m strides.',
        if_feeling_great: 'Hold back — save the pop for race day.',
      },
      post_run_notes: 'Hydrate early, elevate legs 10 min, and get 8+ hours of sleep.',
      source: 'pattern_engine_fallback',
    };
  }

  if (decision.recommendedIntent === 'recovery') {
    const recMi = Number(Math.max(2.0, Math.min(4.0, profile.typicalEasyMiles * 0.7)).toFixed(1));
    return {
      title: 'Easy Recovery Flush',
      workout_type: 'recovery',
      season_phase: profile.season.phase,
      coach_match_label: 'Recovery Pivot',
      effort_level: 'Recovery',
      total_miles_est: recMi,
      estimated_minutes: Math.round(recMi * 9),
      hr_guardrail: `Strict cap <= ${decision.hrCapBpm} bpm (Zone 1–2)`,
      warmup: '5 min easy walk + gentle hip/calf mobility',
      main_set: [
        {
          label: 'Recovery Aerobic Run',
          prescription: `${recMi} mi soft-surface / easy loop`,
          target_pace: recPace,
          recovery: 'Continuous',
          notes: 'Keep breathing effortless and cadence light.',
        },
      ],
      cooldown: '5 min walk + foam roll calves and hamstrings',
      why_coach_would_give_this: decision.reasons,
      adjustments: {
        if_heavy: 'Shorten to 20 minutes easy or substitute 25 min easy spin.',
        if_feeling_great: 'Stay in Zone 2 — today’s job is absorbing recent hard work.',
      },
      post_run_notes: 'Prioritize carbs + protein within 45 min and an early bedtime.',
      source: 'pattern_engine_fallback',
    };
  }

  if (decision.recommendedIntent === 'speed_neuromuscular') {
    const reps100 = decision.readinessTier === 'green' ? 4 : 3;
    return {
      title: facility === 'track' ? 'Track Speed: Flys & 100m Fast Relaxed' : 'Road/Turf Speed & Hill Strides',
      workout_type: 'speed_neuromuscular',
      season_phase: profile.season.phase,
      coach_match_label: `${profile.season.label} Speed Slot`,
      effort_level: 'Speed',
      total_miles_est: 3.0,
      estimated_minutes: 40,
      hr_guardrail: `Warmup & cooldown <= ${decision.hrCapBpm} bpm; full recovery between sprints`,
      warmup: '1.0 mi easy + full dynamic track drills (A/B skips, high knees, butt kicks, 2 buildup strides)',
      main_set:
        facility === 'track'
          ? [
              {
                label: 'Acceleration / Flys',
                prescription: '3 × 30m flys (15m build-in)',
                target_pace: repPace,
                recovery: '2:00 full walk/standing rest',
                notes: 'Smooth acceleration, relaxed shoulders, fast ground contact.',
              },
              {
                label: 'Speed Endurance Strides',
                prescription: `${reps100} × 100m fast relaxed`,
                target_pace: repPace,
                recovery: '2:00–2:30 full walk back',
                notes: 'Hit ~92–95% effort without tightening up in the last 20m.',
              },
            ]
          : [
              {
                label: 'Short Hill Sprints',
                prescription: '6 × 10 sec steep hill sprints',
                target_pace: 'Max crisp form (effort-based)',
                recovery: '2:00 full walk down',
                notes: 'Drive knees tall and stay bouncy on the forefoot.',
              },
            ],
      cooldown: '1.0 mi easy jog + 5 min mobility',
      why_coach_would_give_this: decision.reasons,
      adjustments: {
        if_heavy: 'Drop to 3 × 30m + 2 × 100m at 90% smooth effort.',
        if_feeling_great: 'Keep rep count capped — speed quality beats extra volume.',
      },
      post_run_notes: 'Pairs well with light explosive/core work if legs stay snappy.',
      source: 'pattern_engine_fallback',
    };
  }

  if (decision.recommendedIntent === 'track_intervals') {
    const reps = decision.readinessTier === 'green' ? 6 : 5;
    const isTrackFac = facility === 'track';
    return {
      title: isTrackFac
        ? useFloats
          ? `${reps} × 600m w/ 200m Float`
          : `${reps} × 800m Track Intervals`
        : `${reps} × 2:30 Road Fartlek`,
      workout_type: 'track_intervals',
      season_phase: profile.season.phase,
      coach_match_label: `${profile.season.label} Quality Slot`,
      effort_level: 'Hard',
      total_miles_est: Number(Math.max(4.0, profile.typicalWorkoutMiles * scale).toFixed(1)),
      estimated_minutes: 50,
      hr_guardrail: `WU/CD <= ${decision.hrCapBpm} bpm; controlled Z4–Z5 on work reps`,
      warmup: '1.25 mi easy + dynamic drills + 4 × 100m strides',
      main_set: [
        {
          label: isTrackFac ? 'Main Interval Set' : 'Road Fartlek Reps',
          prescription: isTrackFac
            ? useFloats
              ? `${reps} × 600m`
              : `${reps} × 800m`
            : `${reps} × 2:30 hard`,
          target_pace: intPace,
          recovery: isTrackFac
            ? useFloats
              ? `200m steady float (${easyPace})`
              : '90s–2:00 easy jog'
            : '90s steady float jog',
          notes: 'Start rep 1 controlled on target; save your fastest rep for the final one.',
        },
      ],
      cooldown: '1.0 mi easy jog + calf/hamstring stretch',
      why_coach_would_give_this: decision.reasons,
      adjustments: {
        if_heavy: `Trim to ${Math.max(4, reps - 1)} reps or swap floats for 90s easy jogs.`,
        if_feeling_great: 'Close the final 1–2 reps 3–5 sec/mi quicker while keeping form tall.',
      },
      post_run_notes: 'Refuel carbs + protein right after cooldown and take tomorrow easy.',
      source: 'pattern_engine_fallback',
    };
  }

  if (decision.recommendedIntent === 'threshold_tempo') {
    const tempoMi = Number(Math.max(2.0, Math.min(3.5, 3.0 * scale)).toFixed(1));
    return {
      title: isTrackSeason ? '4 × 1000m Cruise Threshold' : `${tempoMi}-Mile Threshold Tempo`,
      workout_type: 'threshold_tempo',
      season_phase: profile.season.phase,
      coach_match_label: `${profile.season.label} Threshold Slot`,
      effort_level: 'Hard',
      total_miles_est: Number((tempoMi + 2.2).toFixed(1)),
      estimated_minutes: 45,
      hr_guardrail: `WU/CD <= ${decision.hrCapBpm} bpm; threshold work controlled in Z3–Z4`,
      warmup: '1.2 mi easy + dynamic drills + 3 strides',
      main_set: isTrackSeason
        ? [
            {
              label: 'Cruise Threshold Repeats',
              prescription: '4 × 1000m (or 4 × 4 min on roads)',
              target_pace: threshPace,
              recovery: '60s easy jog (or 200m float)',
              notes: 'Comfortably hard rhythm — never race the first two reps.',
            },
            {
              label: 'Turnover Closer',
              prescription: '2 × 200m crisp',
              target_pace: repPace,
              recovery: '200m easy jog',
              notes: 'Quick, relaxed leg turnover after threshold work.',
            },
          ]
        : [
            {
              label: 'Continuous Tempo',
              prescription: `${tempoMi} mi steady threshold`,
              target_pace: threshPace,
              recovery: 'Continuous',
              notes: 'Even effort over rollers; keep breathing rhythmic.',
            },
          ],
      cooldown: '1.0 mi easy jog',
      why_coach_would_give_this: decision.reasons,
      adjustments: {
        if_heavy: 'Break into 1-mile cruise segments with 60s jog rest.',
        if_feeling_great: 'Hold target threshold pace smoothly — do not turn threshold into a VO2 race.',
      },
      post_run_notes: 'Great aerobic strength builder without frying your legs.',
      source: 'pattern_engine_fallback',
    };
  }

  if (decision.recommendedIntent === 'long_run') {
    return {
      title: `${longMi}-Mile Aerobic Long Run`,
      workout_type: 'long_run',
      season_phase: profile.season.phase,
      coach_match_label: `${profile.season.label} Long Run Slot`,
      effort_level: 'Moderate',
      total_miles_est: longMi,
      estimated_minutes: Math.round(longMi * 8.2),
      hr_guardrail: `Keep aerobic effort <= ${decision.hrCapBpm + 4} bpm`,
      warmup: 'First 0.75 mi relaxed to ease into rhythm',
      main_set: [
        {
          label: 'Steady Aerobic Volume',
          prescription: `${longMi} mi continuous aerobic run`,
          target_pace: easyPace,
          recovery: 'Continuous',
          notes: 'Conversational early; only settle toward the faster end of Easy in the final mile if HR stays steady.',
        },
      ],
      cooldown: '5 min walk + hips/glutes/calves mobility',
      why_coach_would_give_this: decision.reasons,
      adjustments: {
        if_heavy: `Cap at ${Number(Math.max(4.5, longMi - 1.5).toFixed(1))} mi strictly in Zone 2.`,
        if_feeling_great: 'Add 4 × 100m relaxed strides after finishing.',
      },
      post_run_notes: 'Take in fluids/electrolytes and a solid carb-rich meal afterward.',
      source: 'pattern_engine_fallback',
    };
  }

  // Default: easy_aerobic
  return {
    title: `${easyMi}-Mile Easy Aerobic + Strides`,
    workout_type: 'easy_aerobic',
    season_phase: profile.season.phase,
    coach_match_label: `${profile.season.label} Aerobic Day`,
    effort_level: 'Easy',
    total_miles_est: Number((easyMi + 0.3).toFixed(1)),
    estimated_minutes: Math.round(easyMi * 8.5) + 6,
    hr_guardrail: `Stay aerobic <= ${decision.hrCapBpm} bpm (Zone 2)`,
    warmup: '3 min dynamic leg swings & ankle mobility before starting',
    main_set: [
      {
        label: 'Zone 2 Aerobic Base',
        prescription: `${easyMi} mi easy conversational run`,
        target_pace: easyPace,
        recovery: 'Continuous',
        notes: 'Keep pace honest and relaxed so you arrive fresh for your next quality day.',
      },
      {
        label: 'Neuromuscular Strides',
        prescription: '4 × 100m smooth strides (skip if legs feel heavy)',
        target_pace: repPace,
        recovery: '60s walk back',
        notes: 'Tall posture, quick turnover, zero straining.',
      },
    ],
    cooldown: '5 min easy walk + light calf/hip stretch',
    why_coach_would_give_this: decision.reasons,
    adjustments: {
      if_heavy: `Trim to ${Number(Math.max(2.5, easyMi - 1.0).toFixed(1))} mi and skip strides.`,
      if_feeling_great: 'Keep the run strictly easy and enjoy smooth form on the 4 strides.',
    },
    post_run_notes: 'Builds your Low Aerobic base while letting yesterday’s training absorb.',
    source: 'pattern_engine_fallback',
  };
}
