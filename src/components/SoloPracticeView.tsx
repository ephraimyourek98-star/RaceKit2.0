import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ClipboardList,
  Flame,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import {
  analyzeCoachPatterns,
  archetypeLabel,
  assessTodayReadiness,
  type HealthHistoryLike,
  type LegsFeel,
  type SeasonId,
  type SoloFacility,
  type SoloFocusOverride,
  type SoloWorkoutPlan,
} from '../lib/coachPatternEngine';
import type { FitnessMetrics, HealthSnapshot, TrainingZones, WatchActivity } from '../lib/types';

interface SoloPracticeViewProps {
  activities: WatchActivity[];
  health: HealthSnapshot | null;
  healthHistory: HealthHistoryLike[];
  fitness: FitnessMetrics | null;
  zones: TrainingZones | null;
  userKey: string;
  onNotify?: (msg: string, type?: 'success' | 'info' | 'error') => void;
}

const WORKOUT_OVERRIDES_STORAGE_KEY = 'racekit_workout_overrides_v1';

function getTodayLocalIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function loadSavedWorkoutOverrides(): Record<string, { note?: string }> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(WORKOUT_OVERRIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, { note?: string }>) : {};
  } catch {
    return {};
  }
}

function effortBadgeClasses(effort: SoloWorkoutPlan['effort_level']): string {
  switch (effort) {
    case 'Speed':
      return 'border-[#C084FC]/40 bg-[#C084FC]/15 text-[#E9D5FF]';
    case 'Hard':
      return 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]';
    case 'Moderate':
      return 'border-[#F59E0B]/40 bg-[#F59E0B]/15 text-[#FDE68A]';
    case 'Easy':
      return 'border-[#1A9FFF]/40 bg-[#1A9FFF]/15 text-[#BAE6FD]';
    default:
      return 'border-[#22C55E]/40 bg-[#22C55E]/15 text-[#BBF7D0]';
  }
}

export function SoloPracticeView({
  activities,
  health,
  healthHistory,
  fitness,
  zones,
  userKey,
  onNotify,
}: SoloPracticeViewProps) {
  const todayIso = useMemo(() => getTodayLocalIso(), []);
  const coachNotesKey = `racekit_coach_notes_v1_${userKey}`;
  const savedWorkoutKey = `racekit_solo_workout_v1_${userKey}_${todayIso}`;

  const [seasonOverride, setSeasonOverride] = useState<'auto' | SeasonId>('auto');
  const [focusOverride, setFocusOverride] = useState<SoloFocusOverride>('auto');
  const [facility, setFacility] = useState<SoloFacility>('track');
  const [legsFeel, setLegsFeel] = useState<LegsFeel>('normal');
  const [daysToMeet, setDaysToMeet] = useState<number | null>(null);
  const [extraRequest, setExtraRequest] = useState('');

  const [coachNotes, setCoachNotes] = useState<string>(() => {
    if (typeof window === 'undefined') return '';
    try {
      return window.localStorage.getItem(coachNotesKey) ?? '';
    } catch {
      return '';
    }
  });
  const [notesSavedToast, setNotesSavedToast] = useState(false);

  const [workout, setWorkout] = useState<SoloWorkoutPlan | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.localStorage.getItem(savedWorkoutKey);
      return raw ? (JSON.parse(raw) as SoloWorkoutPlan) : null;
    } catch {
      return null;
    }
  });
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const workoutOverrides = useMemo(() => loadSavedWorkoutOverrides(), [activities.length]);

  const profile = useMemo(
    () =>
      analyzeCoachPatterns(activities, todayIso, {
        seasonOverride,
        workoutOverrides,
        zones,
      }),
    [activities, todayIso, seasonOverride, workoutOverrides, zones]
  );

  // Sync default surface when season flips (Track -> track, XC -> road/turf)
  useEffect(() => {
    setFacility(profile.season.defaultSurface);
  }, [profile.season.id, profile.season.defaultSurface]);

  const decision = useMemo(
    () =>
      assessTodayReadiness({
        todayDate: todayIso,
        profile,
        health,
        healthHistory,
        fitness,
        focusOverride,
        legsFeel,
        daysToMeet,
      }),
    [todayIso, profile, health, healthHistory, fitness, focusOverride, legsFeel, daysToMeet]
  );

  const todayWeekday = useMemo(() => {
    const d = new Date(`${todayIso}T12:00:00`);
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()];
  }, [todayIso]);

  const handleSaveCoachNotes = () => {
    try {
      window.localStorage.setItem(coachNotesKey, coachNotes);
      setNotesSavedToast(true);
      window.setTimeout(() => setNotesSavedToast(false), 1800);
      onNotify?.('Saved Coach Notes for future solo workouts', 'success');
    } catch {
      // ignore
    }
  };

  const generateSoloWorkout = async (overrideExtra?: string) => {
    if (generating) return;
    setGenerating(true);
    setErrorMsg(null);
    const requestText = (overrideExtra ?? extraRequest).trim();
    try {
      const res = await fetch('/api/coach/solo-workout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          todayDate: todayIso,
          seasonOverride,
          focusOverride,
          facility,
          legsFeel,
          daysToMeet,
          coachNotes,
          extraRequest: requestText,
          profile,
          decision,
          zones,
          fitness,
          health,
        }),
      });
      const data = (await res.json()) as { workout?: SoloWorkoutPlan; error?: string };
      if (!res.ok || !data.workout) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setWorkout(data.workout);
      try {
        window.localStorage.setItem(savedWorkoutKey, JSON.stringify(data.workout));
      } catch {
        // ignore storage quota
      }
      if (data.workout.source === 'pattern_engine_fallback') {
        onNotify?.('Built from your Coach Blueprint (AI timed out)', 'info');
      } else {
        onNotify?.('Solo practice ready', 'success');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to generate workout right now.');
    } finally {
      setGenerating(false);
    }
  };

  const tierColors =
    decision.readinessTier === 'green'
      ? 'border-[#22C55E]/35 bg-[#22C55E]/10 text-[#86EFAC]'
      : decision.readinessTier === 'caution'
        ? 'border-[#F59E0B]/35 bg-[#F59E0B]/10 text-[#FDE68A]'
        : 'border-[#EF4444]/35 bg-[#EF4444]/10 text-[#FCA5A5]';

  return (
    <div className="space-y-8 pb-24 lg:pb-12">
      {/* Header + Season Selector */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8]">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#1A9FFF]/35 bg-[#1A9FFF]/12 px-2.5 py-0.5 font-semibold text-[#7DD3FC]">
              <Calendar className="h-3.5 w-3.5" strokeWidth={1.75} />
              {profile.season.label} · {profile.season.dateWindow}
            </span>
            <span>·</span>
            <span>{profile.season.phase}</span>
          </div>

          <div className="inline-flex rounded-lg border border-white/[0.11] bg-[#18202E] p-0.5 text-[11px]">
            {(
              [
                ['auto', 'Auto'],
                ['track', 'Track'],
                ['xc', 'XC'],
                ['summer_base', 'Summer'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSeasonOverride(id)}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  seasonOverride === id
                    ? 'bg-[#1A9FFF] text-[#0B0F17]'
                    : 'text-[#CBD5E1] hover:text-[#F8FAFC]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h1 className="text-3xl font-semibold tracking-tight text-[#F8FAFC] sm:text-4xl">
              Solo Practice · Coach Twin
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-[#94A3B8]">
              Analyzes {profile.analyzedDaysCount} synced practice days to mirror how your coach builds{' '}
              {profile.season.label.toLowerCase()} workouts — calibrated to today&apos;s live HRV, sleep, ACWR, and zones.
            </p>
          </div>
          <div className={`rounded-xl border px-3.5 py-2 text-xs ${tierColors}`}>
            <div className="font-semibold">Coach&apos;s Call: {decision.intentLabel}</div>
            <div className="mt-0.5 text-[11px] opacity-85 tabular-nums">
              {decision.acwr != null ? `ACWR ${decision.acwr.toFixed(2)}` : 'ACWR —'}
              {decision.hrv != null ? ` · HRV ${decision.hrv} ms` : ''}
              {decision.sleepHours != null ? ` · Sleep ${decision.sleepHours}h` : ''}
            </div>
          </div>
        </div>
      </section>

      {/* Practice Setup & Generator Controls */}
      <section className="space-y-5 rounded-2xl border border-white/[0.11] bg-[#18202E] p-5">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {/* Facility */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wide text-[#94A3B8]">
              Where are you running?
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  ['track', 'Track'],
                  ['road_turf', 'Roads'],
                  ['treadmill', 'Treadmill'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFacility(id)}
                  className={`rk-focus rounded-lg border px-2 py-2 text-xs font-medium transition-colors ${
                    facility === id
                      ? 'border-[#1A9FFF] bg-[#1A9FFF]/18 text-[#F8FAFC]'
                      : 'border-white/[0.1] bg-[#0F1520] text-[#CBD5E1] hover:border-white/25'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Legs feel */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wide text-[#94A3B8]">
              How do your legs feel?
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  ['fresh', 'Fresh'],
                  ['normal', 'Normal'],
                  ['heavy', 'Heavy'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setLegsFeel(id)}
                  className={`rk-focus rounded-lg border px-2 py-2 text-xs font-medium transition-colors ${
                    legsFeel === id
                      ? 'border-[#1A9FFF] bg-[#1A9FFF]/18 text-[#F8FAFC]'
                      : 'border-white/[0.1] bg-[#0F1520] text-[#CBD5E1] hover:border-white/25'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Next meet */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium uppercase tracking-wide text-[#94A3B8]">
              Next meet / race
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {(
                [
                  [null, 'None'],
                  [1, '1d'],
                  [2, '2d'],
                  [4, '3–5d'],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setDaysToMeet(val)}
                  className={`rk-focus rounded-lg border px-2 py-2 text-xs font-medium transition-colors ${
                    daysToMeet === val
                      ? 'border-[#1A9FFF] bg-[#1A9FFF]/18 text-[#F8FAFC]'
                      : 'border-white/[0.1] bg-[#0F1520] text-[#CBD5E1] hover:border-white/25'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Workout Focus Chips */}
        <div className="space-y-1.5">
          <label className="text-[11px] font-medium uppercase tracking-wide text-[#94A3B8]">
            Session type
          </label>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['auto', 'Auto (Coach’s Call)'],
                ['intervals', 'Track Intervals'],
                ['speed', 'Speed / Flys'],
                ['threshold', 'Tempo / Threshold'],
                ['easy', 'Easy Aerobic'],
                ['long_run', 'Long Run'],
                ['pre_meet', 'Pre-Meet Shakeout'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFocusOverride(id)}
                className={`rk-focus rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                  focusOverride === id
                    ? 'border-[#1A9FFF] bg-[#1A9FFF] text-[#0B0F17] font-semibold'
                    : 'border-white/[0.1] bg-[#0F1520] text-[#CBD5E1] hover:border-white/25 hover:text-[#F8FAFC]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Optional request + Generate button */}
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <input
            type="text"
            value={extraRequest}
            onChange={(e) => setExtraRequest(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void generateSoloWorkout();
              }
            }}
            placeholder="Optional note (e.g. 'only have 40 min', 'want 200m floats', 'windy today')..."
            className="rk-focus min-w-0 flex-1 rounded-xl border border-white/[0.12] bg-[#0F1520] px-3.5 py-2.5 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
          />
          <button
            type="button"
            disabled={generating}
            onClick={() => void generateSoloWorkout()}
            className="rk-focus inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-[#1A9FFF] px-5 py-2.5 text-xs font-semibold text-[#0B0F17] transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {generating ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Building Coach Workout...
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" strokeWidth={1.75} />
                {workout ? 'Regenerate Solo Workout' : 'Generate Solo Workout'}
              </>
            )}
          </button>
        </div>

        {errorMsg && (
          <p className="rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]">
            {errorMsg}
          </p>
        )}
      </section>

      {/* Generated Solo Workout Card */}
      {workout && (
        <section className="space-y-5 rounded-2xl border border-[#1A9FFF]/35 bg-[#111621] p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.1] pb-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${effortBadgeClasses(workout.effort_level)}`}>
                  {workout.effort_level}
                </span>
                <span className="text-[#94A3B8]">{workout.coach_match_label}</span>
                <span className="text-[#64748B]">·</span>
                <span className="text-[#94A3B8]">{workout.season_phase}</span>
              </div>
              <h2 className="mt-2 text-2xl font-semibold tracking-tight text-[#F8FAFC]">
                {workout.title}
              </h2>
            </div>
            <div className="flex shrink-0 gap-5 text-right tabular-nums">
              <div>
                <div className="text-[11px] text-[#94A3B8]">Est. Volume</div>
                <div className="text-xl font-semibold text-[#F8FAFC]">{workout.total_miles_est} mi</div>
              </div>
              <div className="border-l border-white/[0.1] pl-5">
                <div className="text-[11px] text-[#94A3B8]">Est. Time</div>
                <div className="text-xl font-semibold text-[#F8FAFC]">{workout.estimated_minutes} min</div>
              </div>
            </div>
          </div>

          {/* Warmup / Main Set / Cooldown */}
          <div className="space-y-4">
            <div className="rounded-xl border border-white/[0.09] bg-[#18202E]/70 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">Warmup</div>
              <p className="mt-1 text-sm text-[#E2E8F0]">{workout.warmup}</p>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#1A9FFF]">Main Set</div>
                <div className="text-[11px] text-[#94A3B8]">{workout.hr_guardrail}</div>
              </div>
              <div className="space-y-2.5">
                {workout.main_set.map((blk, i) => (
                  <div
                    key={`${blk.label}-${i}`}
                    className="rounded-xl border border-white/[0.11] bg-[#18202E] p-4"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <span className="text-xs font-medium text-[#94A3B8]">{blk.label}</span>
                        <div className="mt-0.5 text-base font-semibold text-[#F8FAFC]">
                          {blk.prescription}
                        </div>
                      </div>
                      <span className="rounded-lg border border-[#1A9FFF]/35 bg-[#1A9FFF]/15 px-2.5 py-1 font-mono text-xs font-semibold tabular-nums text-[#7DD3FC]">
                        {blk.target_pace}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-[#CBD5E1]">
                      <span>
                        <strong className="text-[#94A3B8] font-medium">Recovery:</strong> {blk.recovery}
                      </span>
                      {blk.notes && <span className="text-[#94A3B8]">{blk.notes}</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-white/[0.09] bg-[#18202E]/70 p-4">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">Cooldown</div>
              <p className="mt-1 text-sm text-[#E2E8F0]">{workout.cooldown}</p>
            </div>
          </div>

          {/* Why your coach would assign this + Adjustments */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-white/[0.1] bg-[#0B0F17]/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                <CheckCircle2 className="h-4 w-4 text-[#22C55E]" strokeWidth={1.75} />
                Why your coach would give this today
              </div>
              <ul className="mt-2.5 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-[#CBD5E1] marker:text-[#1A9FFF]">
                {workout.why_coach_would_give_this.map((reason, idx) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </div>

            <div className="space-y-3 rounded-xl border border-white/[0.1] bg-[#0B0F17]/70 p-4 text-xs">
              <div className="flex items-center gap-2 font-semibold text-[#F8FAFC]">
                <Flame className="h-4 w-4 text-[#F59E0B]" strokeWidth={1.75} />
                Mid-Workout Adjustments
              </div>
              <div className="space-y-2 text-[#CBD5E1]">
                <p>
                  <strong className="text-[#FDE68A]">If legs feel heavy:</strong> {workout.adjustments.if_heavy}
                </p>
                <p>
                  <strong className="text-[#86EFAC]">If feeling great:</strong> {workout.adjustments.if_feeling_great}
                </p>
                {workout.post_run_notes && (
                  <p className="border-t border-white/[0.08] pt-2 text-[#94A3B8]">
                    <strong className="text-[#CBD5E1]">After practice:</strong> {workout.post_run_notes}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Quick 1-click tweak chips */}
          <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.08] pt-3">
            <span className="text-[11px] text-[#94A3B8]">Quick tweak:</span>
            {[
              'Dial volume back 20% — keep it crisp',
              'Swap to float recoveries between reps',
              'Make it work on roads without a track',
              'Keep total session under 35 minutes',
            ].map((chip) => (
              <button
                key={chip}
                type="button"
                disabled={generating}
                onClick={() => void generateSoloWorkout(chip)}
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.11] bg-[#18202E] px-2.5 py-1 text-[11px] text-[#CBD5E1] transition-colors hover:border-[#1A9FFF]/50 hover:text-[#F8FAFC] disabled:opacity-40"
              >
                <RefreshCw className="h-3 w-3 text-[#1A9FFF]" />
                {chip}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Detected Coach Blueprint */}
      <section className="space-y-5 border-t border-white/[0.11] pt-6">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-sm font-semibold text-[#F8FAFC]">
              <ClipboardList className="h-4 w-4 text-[#1A9FFF]" strokeWidth={1.75} />
              Detected Coach Blueprint ({profile.season.label})
            </div>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Automatically mined from {profile.inSeasonDaysCount} in-season practice days
              {profile.usedFallbackAllTime ? ` (plus recent history)` : ''}.
            </p>
          </div>
          <div className="flex flex-wrap gap-4 text-xs tabular-nums text-[#CBD5E1]">
            <span>
              Hard/wk: <strong className="text-[#F8FAFC]">{profile.avgHardDaysPerWeek}</strong>
            </span>
            <span>
              Easy: <strong className="text-[#F8FAFC]">{profile.typicalEasyMiles} mi</strong>
            </span>
            <span>
              Workout: <strong className="text-[#F8FAFC]">{profile.typicalWorkoutMiles} mi</strong>
            </span>
            <span>
              Weekly: <strong className="text-[#F8FAFC]">{profile.avgWeeklyMiles} mi</strong>
            </span>
          </div>
        </div>

        {/* 7-Day Weekly Rhythm Strip */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-7">
          {profile.weekdayPatterns.map((w) => {
            const isToday = w.weekday === todayWeekday;
            const isHardSlot = w.hardRatePct >= 45;
            return (
              <div
                key={w.weekday}
                className={`rounded-xl border p-3 transition-colors ${
                  isToday
                    ? 'border-[#1A9FFF] bg-[#1A9FFF]/12'
                    : 'border-white/[0.1] bg-[#18202E]'
                }`}
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#F8FAFC]">{w.weekday}</span>
                  {isToday && (
                    <span className="rounded bg-[#1A9FFF] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#0B0F17]">
                      Today
                    </span>
                  )}
                </div>
                <div
                  className={`mt-2 text-xs font-medium ${
                    isHardSlot ? 'text-[#7DD3FC]' : 'text-[#CBD5E1]'
                  }`}
                >
                  {w.dominantLabel}
                </div>
                <div className="mt-1 text-[11px] tabular-nums text-[#94A3B8]">
                  {w.sampleCount > 0 ? `${w.avgMiles} mi · ${w.hardRatePct}% hard` : 'No data yet'}
                </div>
              </div>
            );
          })}
        </div>

        {/* Coach Traits + Signature Workouts + Editable Coach Notes */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
              <TrendingUp className="h-4 w-4 text-[#1A9FFF]" strokeWidth={1.75} />
              Patterns RaceKit Found
            </div>
            <ul className="list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-[#CBD5E1] marker:text-[#1A9FFF]">
              {profile.coachTraits.map((trait, idx) => (
                <li key={idx}>{trait}</li>
              ))}
            </ul>

            {profile.signatureWorkouts.length > 0 && (
              <div className="border-t border-white/[0.08] pt-3">
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[#94A3B8]">
                  Recent Signature Workouts Learned
                </div>
                <div className="space-y-1.5">
                  {profile.signatureWorkouts.slice(0, 5).map((s) => (
                    <div
                      key={`${s.date}-${s.title}`}
                      className="flex items-baseline justify-between gap-3 rounded-lg bg-[#0F1520] px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0 truncate text-[#E2E8F0]">
                        <span className="font-medium text-[#94A3B8]">{s.weekday} {s.date.slice(5)}</span>{' '}
                        · {s.note ?? `${archetypeLabel(s.archetype)} (${s.title})`}
                      </div>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-[#7DD3FC]">
                        {s.distanceLabel}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Athlete Custom Coach Notes */}
          <div className="flex flex-col justify-between space-y-3 rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#F8FAFC]">
                  Teach RaceKit Your Coach&apos;s Habits
                </span>
                <span className="text-[11px] text-[#94A3B8]">Saved locally</span>
              </div>
              <p className="text-xs leading-relaxed text-[#94A3B8]">
                Add details Garmin can&apos;t see — like favorite track reps, float recoveries, meet days, or lifting days.
              </p>
              <textarea
                rows={5}
                value={coachNotes}
                onChange={(e) => setCoachNotes(e.target.value)}
                placeholder="Example: Mondays are short speed/flys (30m-100m), Tue/Thu are hard track intervals with 200m floats, Wed/Fri easy 4-5 mi, meets on Saturdays. XC is hilly loops and tempo runs."
                className="rk-focus w-full resize-none rounded-xl border border-white/[0.12] bg-[#0F1520] p-3 text-xs leading-relaxed text-[#F8FAFC] placeholder:text-[#64748B]"
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#86EFAC]">
                {notesSavedToast ? 'Saved!' : ''}
              </span>
              <button
                type="button"
                onClick={handleSaveCoachNotes}
                className="rk-focus inline-flex items-center gap-1.5 rounded-lg border border-white/[0.14] bg-[#222C3D] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] transition-colors hover:border-[#1A9FFF]/50"
              >
                <Save className="h-3.5 w-3.5 text-[#1A9FFF]" />
                Save Coach Notes
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
