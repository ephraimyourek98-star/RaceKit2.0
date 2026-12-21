import { isRunningActivityType, type StrengthActivitySummary } from './watchData';
import type { WatchActivity } from './types';

export type StrengthFocusMode =
  | 'auto'
  | 'upper_arms'
  | 'legs_speed'
  | 'core_mobility'
  | 'quick_15m';

export type PracticeTier = 'rest' | 'easy' | 'moderate' | 'hard';
export type SplitBucket = 'upper' | 'legs' | 'core';

export interface WeeklySplitCounts {
  upper: number;
  legs: number;
  core: number;
}

export interface RecentStrengthSessionInput {
  date?: string;
  name?: string;
  exercises?: string[];
}

export interface CompletedLocalLift {
  date: string;
  split: SplitBucket;
  focus: string;
  exercises?: string[];
}

export interface TodayPracticeSummary {
  date: string;
  practice_tier: PracticeTier;
  run_count: number;
  total_distance_mi: number;
  total_duration_min: number;
  peak_avg_hr: number | null;
  peak_max_hr: number | null;
  run_names: string[];
  already_lifted_today: boolean;
  today_lift_name: string | null;
  today_lift_exercises: string[];
  lifted_yesterday: boolean;
  yesterday_run_tier: PracticeTier;
  last_lift_date: string | null;
  days_since_last_lift: number | null;
  days_since_last_upper: number | null;
  days_since_last_lower: number | null;
  missed_yesterday: boolean;
  overdue_split: 'upper' | 'legs' | 'balanced' | null;
  weekly_run_miles_7d: number;
  weekly_run_minutes_7d: number;
  hard_days_7d: number;
  target_duration_label: string;
  target_effort_label: string;
  summary_label: string;
  today_run: {
    name: string;
    date: string;
    distance_mi: number;
    duration_min: number;
    avg_hr: number | null;
    intensity: 'hard' | 'moderate' | 'easy';
  } | null;
}

export interface BuildStrengthPromptInput {
  equipment: string[];
  equipmentNotes?: string;
  strengthHistory: Array<Record<string, unknown>>;
  recentSessions?: RecentStrengthSessionInput[];
  todayRun?: Record<string, unknown> | null;
  todayPractice?: Partial<TodayPracticeSummary> | null;
  load7d?: Record<string, unknown> | null;
  readiness?: Record<string, unknown> | null;
  focusMode?: StrengthFocusMode;
  excludeExercises?: string[];
  weeklySplitCounts?: WeeklySplitCounts | null;
  lastDisplayedSplit?: 'upper' | 'lower' | 'legs' | 'core' | null;
}

const UPPER_MUSCLE_RE =
  /\b(bench|press|push[\s-]?up|dip|chest|fly|row|pull[\s-]?up|chin[\s-]?up|lat|pulldown|curl|bicep|tricep|skull|shoulder|delt|raise|shrug|face[\s-]?pull|overhead|ohp|arnold)\b/i;
const PUSH_UPPER_RE =
  /\b(bench|press|push[\s-]?up|dip|chest|fly|tricep|skull|overhead|ohp|arnold|lateral\s*raise)\b/i;
const PULL_UPPER_RE =
  /\b(row|pull[\s-]?up|chin[\s-]?up|lat|pulldown|curl|bicep|shrug|face[\s-]?pull|rear\s*delt|hammer)\b/i;
const LOWER_MUSCLE_RE =
  /\b(squat|lunge|deadlift|rdl|hinge|split[\s-]?squat|bulgarian|step[\s-]?up|calf|calves|glute|hamstring|hip[\s-]?thrust|leg[\s-]?press|leg[\s-]?curl|leg[\s-]?ext|good[\s-]?morning|nordic|pistol|bridge|goblet|thrust)\b/i;
const CORE_MUSCLE_RE =
  /\b(plank|hollow|crunch|sit[\s-]?up|russian|pallof|dead[\s-]?bug|bird[\s-]?dog|v[\s-]?up|leg[\s-]?raise|ab\b|abs\b|core|carry|farmer|suitcase|wood[\s-]?chop|twist|mobility|stretch|band[\s-]?pull|clamshell|monster[\s-]?walk|rollout)\b/i;
const HARD_RUN_NAME_RE =
  /\b(track|interval|tempo|threshold|race|tt|time\s*trial|workout|progression|speed|fartlek|hills?|repeat|sprint|800|400|mile\s*repeat)\b/i;

/** Return YYYY-MM-DD in the user's local timezone (avoids UTC next-day rollover after 7 PM EST). */
export function getLocalDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
  const ms = Date.parse(`${dateKey}T12:00:00Z`);
  if (!Number.isFinite(ms)) return dateKey;
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

function diffDaysBetween(olderDateKey: string, newerDateKey: string): number | null {
  const a = Date.parse(`${olderDateKey.slice(0, 10)}T12:00:00Z`);
  const b = Date.parse(`${newerDateKey.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

/** Classify a workout label + exercise list into upper, legs, or core for weekly split tracking. */
export function classifySplitBucket(label: string, exercises: string[] = []): SplitBucket {
  const txt = `${label} ${exercises.join(' ')}`.toLowerCase();
  const hasLower = LOWER_MUSCLE_RE.test(txt);
  const hasUpper = UPPER_MUSCLE_RE.test(txt);
  const hasCore = CORE_MUSCLE_RE.test(txt);
  if (/^upper|upper\s+body|upper\s*&|push\s+\&\s+shoulders|pull\s+\&\s+arms/i.test(label)) return 'upper';
  if (/^legs|lower|glute|low-impact\s+legs/i.test(label)) return 'legs';
  if (/^core|mobility/i.test(label)) return 'core';
  if (hasLower && !hasUpper) return 'legs';
  if (hasUpper && !hasLower) return 'upper';
  if (hasCore && !hasUpper && !hasLower) return 'core';
  if (hasLower) return 'legs';
  if (hasUpper) return 'upper';
  return 'core';
}

export function extractLastSessionExercises(
  recentSessions: RecentStrengthSessionInput[],
  strengthHistory: Array<Record<string, unknown>>
): { date: string | null; exercises: string[] } {
  const datedSessions = recentSessions
    .filter((s) => Array.isArray(s.exercises) && s.exercises.length > 0)
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
  if (datedSessions.length > 0) {
    const uniq = Array.from(
      new Set(datedSessions[0].exercises!.map((e) => String(e).trim()).filter(Boolean))
    );
    return { date: datedSessions[0].date ?? null, exercises: uniq };
  }

  let newestDate = '';
  for (const h of strengthHistory) {
    const d = String(h.last_date ?? '').trim();
    if (d && d > newestDate) newestDate = d;
  }
  if (!newestDate) return { date: null, exercises: [] };

  const names = strengthHistory
    .filter((h) => String(h.last_date ?? '').trim() === newestDate)
    .map((h) => String(h.exercise ?? h.name ?? '').trim())
    .filter(Boolean);
  return { date: newestDate, exercises: Array.from(new Set(names)) };
}

export function classifySplitBias(
  exercises: string[]
): 'upper' | 'lower' | 'core' | 'mixed' | 'none' {
  if (exercises.length === 0) return 'none';
  let upper = 0;
  let lower = 0;
  let core = 0;
  for (const ex of exercises) {
    if (UPPER_MUSCLE_RE.test(ex)) upper += 1;
    if (LOWER_MUSCLE_RE.test(ex)) lower += 1;
    if (CORE_MUSCLE_RE.test(ex)) core += 1;
  }
  if (upper === 0 && lower === 0 && core === 0) return 'mixed';
  if (upper > lower && upper >= core) return 'upper';
  if (lower > upper && lower >= core) return 'lower';
  if (core > upper && core > lower) return 'core';
  return 'mixed';
}

function classifyUpperSubBias(exercises: string[]): 'push' | 'pull' | 'balanced' {
  let push = 0;
  let pull = 0;
  for (const ex of exercises) {
    if (PUSH_UPPER_RE.test(ex)) push += 1;
    if (PULL_UPPER_RE.test(ex)) pull += 1;
  }
  if (push > pull) return 'push';
  if (pull > push) return 'pull';
  return 'balanced';
}

export function isHardRunDay(
  todayRun?: Record<string, unknown> | null,
  readiness?: Record<string, unknown> | null
): boolean {
  const intensity = String(todayRun?.intensity ?? '').trim();
  const distMi = Number(todayRun?.distance_mi ?? 0);
  if (/hard|tempo|threshold|interval|track|race|speed|vo2|anaerobic|high/i.test(intensity)) {
    return true;
  }
  if (Number.isFinite(distMi) && distMi >= 7.5) return true;
  const acwr = Number(readiness?.acwr_ratio);
  if (Number.isFinite(acwr) && acwr >= 1.35) return true;
  return false;
}

/**
 * Dynamically aggregate today's and yesterday's synced Garmin runs + completed lifts (Garmin & RaceKit).
 * Zero hardcoded assumptions: derives practice tier, missed-yesterday status, and overdue muscle groups live.
 */
export function analyzeTodayPractice(
  activities: WatchActivity[],
  strengthActivities: StrengthActivitySummary[] = [],
  todayKey: string = getLocalDateKey(),
  completedLocalLifts: CompletedLocalLift[] = []
): TodayPracticeSummary {
  const yesterdayKey = shiftDateKey(todayKey, -1);
  const runs = activities
    .filter((a) => isRunningActivityType(a.activity_type) && Number.isFinite(a.distance_m) && a.distance_m > 0)
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));

  const todayNoonMs = Date.parse(`${todayKey}T12:00:00Z`);
  const sevenDaysMs = 7 * 86_400_000;

  const classifyRun = (a: WatchActivity): 'hard' | 'moderate' | 'easy' => {
    const name = String(a.name ?? '');
    const type = String(a.activity_type ?? '');
    if (HARD_RUN_NAME_RE.test(name) || /track/i.test(type)) return 'hard';
    if (a.avg_hr != null && a.avg_hr >= 170) return 'hard';
    if (a.distance_m >= 12_070) return 'hard'; // >= 7.5 mi
    if (a.distance_m >= 8_850 || (a.avg_hr != null && a.avg_hr >= 156)) return 'moderate'; // >= 5.5 mi
    return 'easy';
  };

  const tierForRuns = (dayRuns: WatchActivity[]): PracticeTier => {
    let distMi = 0;
    let hasHard = false;
    let hasMod = false;
    for (const r of dayRuns) {
      distMi += r.distance_m / 1609.344;
      const t = classifyRun(r);
      if (t === 'hard') hasHard = true;
      else if (t === 'moderate') hasMod = true;
    }
    if (hasHard || distMi >= 7.5) return 'hard';
    if (hasMod || distMi >= 5.5) return 'moderate';
    if (distMi >= 0.5) return 'easy';
    return 'rest';
  };

  let miles7d = 0;
  let minutes7d = 0;
  const hardDays = new Set<string>();
  const todayRuns: WatchActivity[] = [];
  const yesterdayRuns: WatchActivity[] = [];

  for (const run of runs) {
    const dateKey = String(run.date ?? '').slice(0, 10);
    const runNoonMs = Date.parse(`${dateKey}T12:00:00Z`);
    if (Number.isFinite(runNoonMs) && Number.isFinite(todayNoonMs)) {
      const age = todayNoonMs - runNoonMs;
      if (age >= -86_400_000 && age <= sevenDaysMs) {
        miles7d += run.distance_m / 1609.344;
        minutes7d += (run.duration_s || 0) / 60;
        if (classifyRun(run) === 'hard') hardDays.add(dateKey);
      }
    }
    if (dateKey === todayKey) todayRuns.push(run);
    else if (dateKey === yesterdayKey) yesterdayRuns.push(run);
  }

  let totalDistanceMi = 0;
  let totalDurationMin = 0;
  let peakAvgHr: number | null = null;
  let peakMaxHr: number | null = null;
  const runNames: string[] = [];

  for (const r of todayRuns) {
    totalDistanceMi += r.distance_m / 1609.344;
    totalDurationMin += (r.duration_s || 0) / 60;
    if (r.avg_hr != null && (peakAvgHr === null || r.avg_hr > peakAvgHr)) peakAvgHr = Math.round(r.avg_hr);
    if (r.max_hr != null && (peakMaxHr === null || r.max_hr > peakMaxHr)) peakMaxHr = Math.round(r.max_hr);
    if (r.name && !runNames.includes(r.name)) runNames.push(r.name);
  }

  const roundedDistMi = Number(totalDistanceMi.toFixed(2));
  const roundedDurMin = Math.round(totalDurationMin);
  const practiceTier = tierForRuns(todayRuns);
  const yesterdayRunTier = tierForRuns(yesterdayRuns);

  // Merge real completed lifts from Garmin + actually-completed RaceKit sessions (deduped by date)
  type LiftRecord = { date: string; name: string; exercises: string[]; split: SplitBucket };
  const allLifts: LiftRecord[] = [];
  const seenDates = new Set<string>();

  for (const s of strengthActivities) {
    const d = String(s.date ?? '').slice(0, 10);
    if (!d) continue;
    seenDates.add(d);
    const exs = Array.from(new Set(s.sets.map((x) => x.exercise).filter(Boolean)));
    allLifts.push({
      date: d,
      name: s.name || 'Strength Workout',
      exercises: exs,
      split: classifySplitBucket(s.name || '', exs),
    });
  }
  for (const loc of completedLocalLifts) {
    const d = String(loc.date ?? '').slice(0, 10);
    if (!d || seenDates.has(d)) continue;
    allLifts.push({
      date: d,
      name: loc.focus || 'Strength Session',
      exercises: Array.isArray(loc.exercises) ? loc.exercises : [],
      split: loc.split,
    });
  }
  allLifts.sort((a, b) => b.date.localeCompare(a.date));

  const todayLifts = allLifts.filter((l) => l.date === todayKey);
  const alreadyLiftedToday = todayLifts.length > 0;
  const todayLiftExercises = Array.from(new Set(todayLifts.flatMap((l) => l.exercises)));
  const todayLiftName = todayLifts[0]?.name ?? null;

  const liftedYesterday = allLifts.some((l) => l.date === yesterdayKey);
  const latestLift = allLifts.find((l) => l.date <= todayKey) ?? null;
  const lastLiftDate = latestLift?.date ?? null;
  const daysSinceLastLift = lastLiftDate ? diffDaysBetween(lastLiftDate, todayKey) : null;

  const latestUpper = allLifts.find((l) => l.date <= todayKey && l.split === 'upper') ?? null;
  const latestLower = allLifts.find((l) => l.date <= todayKey && l.split === 'legs') ?? null;
  const daysSinceLastUpper = latestUpper ? diffDaysBetween(latestUpper.date, todayKey) : null;
  const daysSinceLastLower = latestLower ? diffDaysBetween(latestLower.date, todayKey) : null;

  // Missed yesterday if not lifted today AND no lift completed yesterday (gap >= 2 days, or no recent lifts logged)
  const missedYesterday =
    !alreadyLiftedToday &&
    !liftedYesterday &&
    daysSinceLastLift !== null &&
    daysSinceLastLift >= 2;

  let overdueSplit: 'upper' | 'legs' | 'balanced' | null = null;
  if (missedYesterday) {
    if (daysSinceLastUpper !== null && daysSinceLastLower !== null) {
      if (daysSinceLastLower > daysSinceLastUpper) overdueSplit = 'legs';
      else if (daysSinceLastUpper > daysSinceLastLower) overdueSplit = 'upper';
      else overdueSplit = 'balanced';
    } else if (daysSinceLastLower === null && daysSinceLastUpper !== null) {
      overdueSplit = 'legs';
    } else if (daysSinceLastUpper === null && daysSinceLastLower !== null) {
      overdueSplit = 'upper';
    } else {
      overdueSplit = 'balanced';
    }
  }

  let targetDurationLabel: string;
  let targetEffortLabel: string;
  let summaryLabel: string;

  if (alreadyLiftedToday) {
    targetDurationLabel = '30–40 min';
    targetEffortLabel = 'Supplemental · RPE 8';
  } else if (missedYesterday && (practiceTier === 'rest' || practiceTier === 'easy')) {
    targetDurationLabel = '50–60 min';
    targetEffortLabel = 'Makeup volume · RPE 8.5–9';
  } else if (missedYesterday && practiceTier === 'moderate') {
    targetDurationLabel = '45–50 min';
    targetEffortLabel = 'Makeup hypertrophy · RPE 8.5';
  } else if (missedYesterday && practiceTier === 'hard') {
    targetDurationLabel = '40–50 min';
    targetEffortLabel = 'Upper makeup · RPE 8.5';
  } else if (practiceTier === 'rest') {
    targetDurationLabel = '45–55 min';
    targetEffortLabel = 'Full effort · RPE 8.5–9';
  } else if (practiceTier === 'easy') {
    targetDurationLabel = '45–50 min';
    targetEffortLabel = 'High effort · RPE 8–9';
  } else if (practiceTier === 'moderate') {
    targetDurationLabel = '40–45 min';
    targetEffortLabel = 'Focused hypertrophy · RPE 8–8.5';
  } else {
    targetDurationLabel = '35–45 min';
    targetEffortLabel = 'Upper hypertrophy · RPE 8–8.5';
  }

  if (todayRuns.length === 0) {
    summaryLabel = alreadyLiftedToday
      ? 'No run · lifted today'
      : 'Rest / no run today';
  } else {
    const tierText =
      practiceTier === 'hard'
        ? 'Hard practice'
        : practiceTier === 'moderate'
          ? 'Steady run'
          : 'Easy run';
    const hrSuffix = peakAvgHr != null ? ` · ${peakAvgHr} bpm` : '';
    summaryLabel = `${roundedDistMi.toFixed(2)} mi · ${tierText}${hrSuffix}`;
  }

  const primaryTodayRun =
    todayRuns.length > 0
      ? {
          name: runNames.join(' + ') || 'Today’s Practice Run',
          date: todayKey,
          distance_mi: roundedDistMi,
          duration_min: roundedDurMin,
          avg_hr: peakAvgHr,
          intensity: (practiceTier === 'hard'
            ? 'hard'
            : practiceTier === 'moderate'
              ? 'moderate'
              : 'easy') as 'hard' | 'moderate' | 'easy',
        }
      : null;

  return {
    date: todayKey,
    practice_tier: practiceTier,
    run_count: todayRuns.length,
    total_distance_mi: roundedDistMi,
    total_duration_min: roundedDurMin,
    peak_avg_hr: peakAvgHr,
    peak_max_hr: peakMaxHr,
    run_names: runNames,
    already_lifted_today: alreadyLiftedToday,
    today_lift_name: todayLiftName,
    today_lift_exercises: todayLiftExercises,
    lifted_yesterday: liftedYesterday,
    yesterday_run_tier: yesterdayRunTier,
    last_lift_date: lastLiftDate,
    days_since_last_lift: daysSinceLastLift,
    days_since_last_upper: daysSinceLastUpper,
    days_since_last_lower: daysSinceLastLower,
    missed_yesterday: missedYesterday,
    overdue_split: overdueSplit,
    weekly_run_miles_7d: Number(miles7d.toFixed(1)),
    weekly_run_minutes_7d: Math.round(minutes7d),
    hard_days_7d: hardDays.size,
    target_duration_label: targetDurationLabel,
    target_effort_label: targetEffortLabel,
    summary_label: summaryLabel,
    today_run: primaryTodayRun,
  };
}

function resolvePracticeTier(input: BuildStrengthPromptInput): PracticeTier {
  const explicit = input.todayPractice?.practice_tier;
  if (explicit === 'rest' || explicit === 'easy' || explicit === 'moderate' || explicit === 'hard') {
    return explicit;
  }
  if (!input.todayRun) return 'rest';
  const intensity = String(input.todayRun.intensity ?? '').toLowerCase();
  const distMi = Number(input.todayRun.distance_mi ?? 0);
  if (/hard|tempo|threshold|interval|track|race|speed|vo2|anaerobic|high/.test(intensity) || distMi >= 7.5) {
    return 'hard';
  }
  if (/moderate|steady/.test(intensity) || distMi >= 5.5) {
    return 'moderate';
  }
  if (distMi >= 0.5) return 'easy';
  return 'rest';
}

export function buildStrengthPrompt(input: BuildStrengthPromptInput): {
  systemPrompt: string;
  userPrompt: string;
  recommendedSplit: string;
  effortLabel: string;
  targetMinutes: number;
  lastSessionExercises: string[];
  lastSessionBias: ReturnType<typeof classifySplitBias>;
} {
  const lastSession = extractLastSessionExercises(input.recentSessions ?? [], input.strengthHistory);
  const lastSessionBias = classifySplitBias(lastSession.exercises);
  const practiceTier = resolvePracticeTier(input);

  const alreadyLiftedToday = Boolean(input.todayPractice?.already_lifted_today);
  const todayLiftExercises = Array.isArray(input.todayPractice?.today_lift_exercises)
    ? input.todayPractice!.today_lift_exercises!.map((e) => String(e).trim()).filter(Boolean)
    : [];

  const counts: WeeklySplitCounts = {
    upper: Math.max(0, Math.round(Number(input.weeklySplitCounts?.upper ?? 0)) || 0),
    legs: Math.max(0, Math.round(Number(input.weeklySplitCounts?.legs ?? 0)) || 0),
    core: Math.max(0, Math.round(Number(input.weeklySplitCounts?.core ?? 0)) || 0),
  };

  const prevSplit: SplitBucket | null =
    lastSessionBias === 'upper'
      ? 'upper'
      : lastSessionBias === 'lower'
        ? 'legs'
        : lastSessionBias === 'core'
          ? 'core'
          : null;

  const acwr = Number(input.readiness?.acwr_ratio);
  const elevatedAcwr = Number.isFinite(acwr) && acwr >= 1.35;

  // Derive missed-yesterday status dynamically from live dates (never hardcoded)
  const todayDateStr = input.todayPractice?.date ?? getLocalDateKey();
  const daysSinceLastLift =
    input.todayPractice?.days_since_last_lift !== undefined
      ? input.todayPractice.days_since_last_lift
      : lastSession.date
        ? diffDaysBetween(lastSession.date, todayDateStr)
        : null;
  const liftedYesterdayFromRecent =
    lastSession.date !== null &&
    diffDaysBetween(lastSession.date, todayDateStr) === 1;
  const missedYesterday =
    !alreadyLiftedToday &&
    !liftedYesterdayFromRecent &&
    (input.todayPractice?.missed_yesterday !== undefined
      ? Boolean(input.todayPractice.missed_yesterday)
      : daysSinceLastLift !== null && daysSinceLastLift >= 2);
  const overdueSplit = input.todayPractice?.overdue_split ?? null;

  let recommendedSplit: string;
  let focusDirective: string;
  let volumeRule: string;
  let effortLabel: string;
  let targetMinutes: number;

  if (alreadyLiftedToday) {
    const todayLiftBias = classifySplitBias(todayLiftExercises);
    targetMinutes = 35;
    effortLabel = 'Supplemental · RPE 8';
    volumeRule = 'Include 5-6 exercises (~30-40 min), 3-4 working sets each, 60-75s rest.';
    if (todayLiftBias === 'lower' || practiceTier === 'hard') {
      recommendedSplit = 'Upper Body Hypertrophy, Arms & Core (Post-Practice)';
      focusDirective =
        'PRACTICE CONTEXT: Athlete already logged lifting today (and/or ran hard). Do NOT repeat any exercise from today_lift_exercises. Build a serious 30-40 min Upper Body Hypertrophy, Arms & Weighted Core session targeting chest, shoulders, back, biceps, triceps, and abs.';
    } else {
      recommendedSplit = 'Unilateral Runner Power, Calves & Weighted Core';
      focusDirective =
        'PRACTICE CONTEXT: Athlete already hit upper-body lifting today. Do NOT repeat any exercise from today_lift_exercises. Build a crisp 30-40 min Lower-Body Unilateral Strength, Calf Power & High-Tension Core session to boost track stride power.';
    }
  } else if (practiceTier === 'hard' || elevatedAcwr) {
    if (missedYesterday) {
      targetMinutes = 45;
      effortLabel = 'Upper makeup · RPE 8.5';
      volumeRule =
        'Include 7-8 exercises (~40-50 min), 3-4 hard working sets each (8-12 reps hypertrophy, 12-15 reps delts/arms/core), 60-75s rest.';
      recommendedSplit = 'Full Upper Body Makeup (Push/Pull/Arms) & Weighted Core';
      focusDirective = `PRACTICE & CONTINUITY CONTEXT: Athlete skipped lifting yesterday (${
        daysSinceLastLift != null ? `${daysSinceLastLift} days since last lift` : 'no lift yesterday'
      }), AND today had hard track/running load. Keep legs protected from heavy squats/lunges, and make up yesterday’s missed hypertrophy stimulus with a complete 40-50 min Upper Push + Pull + Shoulders + Arms + Weighted Core session (1 extra compound movement vs a normal hard-day lift — do NOT recklessly double weights).`;
    } else {
      targetMinutes = 40;
      effortLabel = 'Upper hypertrophy · RPE 8–8.5';
      volumeRule =
        'Include 6-7 exercises (~35-45 min), 3-4 hard working sets each (8-12 reps hypertrophy, 12-15 reps delts/arms/core), 60-75s rest.';
      if (prevSplit === 'upper') {
        const subBias = classifyUpperSubBias(lastSession.exercises);
        if (subBias === 'push') {
          recommendedSplit = 'Upper Pull, Back, Biceps & Weighted Core';
          focusDirective =
            'PRACTICE CONTEXT: Hard track/running load today, and the last lift was push-heavy upper body. Protect leg recovery while keeping muscle-building intensity HIGH: prescribe Upper Pull (rows, pull-ups/chin-ups if equipped, rear delts, bicep curl variations) + high-tension Weighted Core.';
        } else {
          recommendedSplit = 'Upper Push, Shoulders, Triceps & Weighted Core';
          focusDirective =
            'PRACTICE CONTEXT: Hard track/running load today, and the last lift was pull-heavy upper body. Protect leg recovery while keeping muscle-building intensity HIGH: prescribe Upper Push (presses, push-up progressions, lateral raises, overhead/skullcrusher triceps) + high-tension Weighted Core.';
        }
      } else {
        recommendedSplit = 'Upper Body Hypertrophy, Arms & Athletic Core';
        focusDirective =
          'PRACTICE CONTEXT: Hard track/running load today. Skip heavy lower-body loading so legs recover for track, and drive real upper-body hypertrophy: chest, back, shoulders, biceps, triceps, and weighted core (35-45 min, RPE 8-8.5 — NEVER a soft mobility filler session).';
      }
    }
  } else if (practiceTier === 'rest') {
    if (missedYesterday) {
      targetMinutes = 55;
      effortLabel = 'Makeup volume · RPE 8.5–9';
      volumeRule =
        'Include 8-9 exercises (~50-60 min), 3-4 hard working sets each (RPE 8.5-9, 1-2 RIR), 60-90s rest. Make up yesterday’s missed weekly sets safely with balanced compound volume (never reckless weight jumps).';
      recommendedSplit =
        overdueSplit === 'legs'
          ? 'Lower Body Power + Upper Hypertrophy Makeup'
          : overdueSplit === 'upper'
            ? 'Full Upper Hypertrophy + Runner Leg Makeup'
            : 'Full-Body Athletic Hypertrophy Makeup';
      focusDirective = `PRACTICE & CONTINUITY CONTEXT: Full REST day from running AND athlete missed yesterday’s lift (${
        daysSinceLastLift != null ? `${daysSinceLastLift} days since last lift` : 'no lift yesterday'
      }). Make up the missed training volume safely with a comprehensive 50-60 min Full-Body Makeup session biased toward ${
        overdueSplit ?? 'both lower and upper'
      }: 3 heavy lower-body runner strength movements + 4 upper-body push/pull/arm hypertrophy movements + 1-2 weighted core finishers.`;
    } else {
      targetMinutes = 50;
      effortLabel = 'Full effort · RPE 8.5–9';
      volumeRule =
        'Include 7-8 exercises (~45-55 min), 3-4 hard working sets each (RPE 8.5-9, 1-2 reps in reserve; 6-10 reps for heavy compounds/lower, 8-12 for upper hypertrophy, 12-15 for delts/arms/calves), 60-90s rest.';
      if (prevSplit === 'upper' || (counts.legs < counts.upper && prevSplit !== 'legs')) {
        recommendedSplit = 'Lower Body Strength, Track Power & Weighted Core';
        focusDirective =
          'PRACTICE CONTEXT: Full REST day from running (zero leg fatigue today). Prescribe a high-effectiveness 45-55 min Lower Body Strength, Explosive Track Power & Weighted Core session (Bulgarian split squats, RDLs, goblet/front squats, weighted step-ups, heavy single-leg calf raises, plus 2 weighted core exercises — using only saved equipment).';
      } else if (prevSplit === 'legs') {
        recommendedSplit = 'Full Upper Body Hypertrophy (Push/Pull/Arms) & Core';
        focusDirective =
          'PRACTICE CONTEXT: Full REST day from running after a lower-body lift. Prescribe a high-effectiveness 45-55 min Full Upper Body Hypertrophy & Weighted Core session covering chest, upper back, shoulders/delts, biceps, triceps, and abs for lean summer muscularity.';
      } else {
        recommendedSplit = 'Full-Body Athletic Hypertrophy & Track Power';
        focusDirective =
          'PRACTICE CONTEXT: Full REST day from running with balanced weekly lifts. Prescribe a high-effectiveness 45-55 min Full-Body Athletic Hypertrophy & Track Power session combining 2-3 heavy unilateral lower-body movements, 3-4 upper-body hypertrophy push/pull/arm movements, and 1-2 weighted core finishers.';
      }
    }
  } else if (practiceTier === 'easy') {
    if (missedYesterday) {
      targetMinutes = 52;
      effortLabel = 'Makeup volume · RPE 8.5–9';
      volumeRule =
        'Include 7-9 exercises (~50-55 min), 3-4 hard working sets each (RPE 8.5-9, 1-2 RIR), 60-90s rest.';
      recommendedSplit =
        overdueSplit === 'legs'
          ? 'Lower Strength & Power + Upper Makeup'
          : overdueSplit === 'upper'
            ? 'Upper Hypertrophy & Arms + Leg Makeup'
            : 'Full-Body Hypertrophy & Speed Makeup';
      focusDirective = `PRACTICE & CONTINUITY CONTEXT: Only an EASY run today AND athlete missed yesterday’s lift (${
        daysSinceLastLift != null ? `${daysSinceLastLift} days since last lift` : 'no lift yesterday'
      }). Make up yesterday’s missed volume smartly with a 50-55 min Full-Body Makeup session leading with ${
        overdueSplit ?? 'overdue'
      } compounds, pairing unilateral leg/calf strength with upper push/pull/arms and weighted core so weekly hypertrophy stays right on schedule.`;
    } else {
      targetMinutes = 45;
      effortLabel = 'High effort · RPE 8–9';
      volumeRule =
        'Include 6-8 exercises (~45-50 min), 3-4 hard working sets each (RPE 8-9, 1-2 reps in reserve), 60-90s rest.';
      if (prevSplit === 'upper' || (counts.legs < counts.upper && prevSplit !== 'legs')) {
        recommendedSplit = 'Lower Strength, Speed Power & Weighted Core';
        focusDirective =
          'PRACTICE CONTEXT: Only an EASY run today — athlete has high capacity for real muscle and speed gains. Prescribe a super effective 45-50 min Lower Body Strength, Runner Speed Power & Weighted Core session (single-leg strength, glutes, hamstrings, calves, weighted core; crisp explosive concentric drive for track speed).';
      } else if (prevSplit === 'legs') {
        recommendedSplit = 'Upper Body Hypertrophy, Shoulders & Arms + Core';
        focusDirective =
          'PRACTICE CONTEXT: Easy run today after a lower-body lift. Prescribe a super effective 45-50 min Upper Body Hypertrophy session targeting chest, back, shoulders, biceps, triceps, and weighted core to build lean muscularity by summer.';
      } else {
        recommendedSplit = 'Athletic Full-Body Hypertrophy & Runner Power';
        focusDirective =
          'PRACTICE CONTEXT: Easy run today. Prescribe a super effective 45-50 min Full-Body Athletic Hypertrophy & Track Power session (unilateral lower strength + compound upper push/pull + arms/shoulders + weighted core) to build both summer muscle definition and track speed.';
      }
    }
  } else {
    // moderate steady run
    if (missedYesterday) {
      targetMinutes = 48;
      effortLabel = 'Makeup hypertrophy · RPE 8.5';
      volumeRule =
        'Include 7-8 exercises (~45-50 min), 3-4 hard working sets each (RPE 8.5), 60-75s rest.';
      recommendedSplit =
        overdueSplit === 'legs'
          ? 'Unilateral Lower Strength + Upper Makeup'
          : 'Upper Body Hypertrophy + Posterior Chain Makeup';
      focusDirective = `PRACTICE & CONTINUITY CONTEXT: Moderate steady run today AND athlete missed yesterday’s lift (${
        daysSinceLastLift != null ? `${daysSinceLastLift} days since last lift` : 'no lift yesterday'
      }). Make up yesterday’s missed stimulus with a focused 45-50 min session prioritizing ${
        overdueSplit ?? 'upper hypertrophy + unilateral posterior chain'
      } without burying the legs before tomorrow’s run.`;
    } else {
      targetMinutes = 42;
      effortLabel = 'Focused hypertrophy · RPE 8–8.5';
      volumeRule =
        'Include 6-7 exercises (~40-45 min), 3-4 hard working sets each (RPE 8-8.5), 60-75s rest.';
      if (prevSplit === 'upper' && counts.legs < 2) {
        recommendedSplit = 'Unilateral Lower Strength, Posterior Chain & Core';
        focusDirective =
          'PRACTICE CONTEXT: Moderate steady run today after an upper-body lift. Prescribe a focused 40-45 min Unilateral Lower Strength, Posterior Chain (RDLs, split squats, step-ups, single-leg calves) & Weighted Core session with controlled tempo and zero junk volume.';
      } else {
        recommendedSplit = 'Upper Body Hypertrophy, Arms & Weighted Core';
        focusDirective =
          'PRACTICE CONTEXT: Moderate steady run today. Prescribe a focused 40-45 min Upper Body Hypertrophy, Arms & Weighted Core session (push, pull, lateral/rear delts, biceps, triceps, abs) to maximize lean upper-body muscle while legs absorb today’s mileage.';
      }
    }
  }

  const combinedExcludes = Array.from(
    new Set([
      ...todayLiftExercises,
      ...(input.excludeExercises ?? []).map((x) => x.trim()).filter(Boolean),
    ])
  ).slice(0, 20);

  const systemPrompt = [
    'You are an elite collegiate track & strength coach designing TODAY’S single definitive post-practice strength workout for a competitive track & XC runner whose goal is to get visibly toned, lean, and muscular by summer while getting faster and more explosive on the track.',
    'Return ONLY a valid JSON object matching this exact schema (no markdown fences, no prose):',
    '{"focus":"string","rationale":"1 concise sentence explaining how today’s practice and recent lift history dictated this workout","estimated_minutes":45,"exercises":[{"name":"string","sets":4,"repsOrDuration":"8-10 reps","targetWeightLbs":0,"restSec":75,"cue":"RPE 8.5 · 2s lower, explode up"}]}',
    'Critical Coaching Rules:',
    '- ONLY prescribe exercises possible with the athlete’s saved equipment list + bodyweight. Never invent barbells, benches, kettlebells, machines, or cables unless listed.',
    '- REAL EFFECTIVENESS (NO FILLER): Every exercise must drive genuine hypertrophy (lean muscle & tone) or track force production. Never pad workouts with light stretching, clamshells, or low-effort fluff.',
    '- PROGRESSIVE OVERLOAD & REALISTIC LOADS: Treat strength_history_load_calibration_only strictly as a load benchmark (in lbs; 0 = bodyweight) to set challenging, realistic targetWeightLbs — NEVER copy the previous Garmin workout.',
    '- MISSED LIFT CONTINUITY: If missed_yesterday is true, explicitly acknowledge the gap in your 1-sentence rationale and make up the missed weekly hypertrophy stimulus safely (adding targeted compound volume or covering the overdue muscle group — never unsafe weight jumps).',
    '- FRESHNESS: At least 80% of prescribed exercises MUST be different from last_session_exercises, and NEVER repeat anything in today_lift_exercises.',
    '- Include a crisp 4-8 word `cue` on every exercise specifying target RPE and tempo/execution (e.g., "RPE 8.5 · 2s eccentric, explosive drive" or "RPE 8 · squeeze 1s at top").',
    `- VOLUME & DURATION: ${volumeRule}`,
    `- RATIONALE: Keep rationale strictly to 1 sharp sentence referencing today’s exact practice load (${practiceTier})${missedYesterday ? ' and making up yesterday’s skipped lift' : ''}.`,
    focusDirective,
  ].join('\n');

  const userPrompt = JSON.stringify({
    athlete_goal: 'Toned, lean, and visibly muscular by summer while getting faster in track',
    equipment: input.equipment.length > 0 ? input.equipment : ['Bodyweight'],
    equipment_notes: input.equipmentNotes || undefined,
    recommended_split: recommendedSplit,
    practice_tier: practiceTier,
    today_practice: input.todayPractice ?? undefined,
    today_run: input.todayRun ?? null,
    load_7d: input.load7d ?? null,
    readiness: input.readiness ?? null,
    last_session_date: lastSession.date,
    days_since_last_lift: daysSinceLastLift,
    missed_yesterday: missedYesterday,
    overdue_split: overdueSplit,
    last_session_bias: lastSessionBias,
    last_session_exercises: lastSession.exercises,
    today_lift_exercises: todayLiftExercises.length > 0 ? todayLiftExercises : undefined,
    weekly_split_counts: counts,
    weekly_split_targets: { legs: 2, upper: 2, core: 1 },
    exclude_exercises: combinedExcludes.length > 0 ? combinedExcludes : undefined,
    strength_history_load_calibration_only: input.strengthHistory,
  });

  return {
    systemPrompt,
    userPrompt,
    recommendedSplit,
    effortLabel,
    targetMinutes,
    lastSessionExercises: lastSession.exercises,
    lastSessionBias,
  };
}
