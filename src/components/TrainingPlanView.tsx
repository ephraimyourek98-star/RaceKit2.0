import { useState, useEffect, useMemo } from 'react';
import {
  AlertCircle,
  Download,
  Flag,
  MessageSquare,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import {
  TRAINING_FOCUS_LABELS,
  computeScheduleStats,
  filterRemainingSchedule,
  getRemainingDaysOfWeek,
  getTodayDayName,
  normalizeDayName,
} from '../lib/trainingPlans';
import { buildGarminWorkoutJson, buildGarminWorkoutTcx } from '../lib/watchData';
import { DayEditorModal } from './DayEditorModal';
import type {
  DailyWorkout,
  HealthSnapshot,
  TrainingFocusId,
  TrainingPlan,
  TrainingZones,
  WatchActivity,
} from '../lib/types';

interface TrainingPlanViewProps {
  focus: TrainingFocusId;
  plan: TrainingPlan;
  targetRace: { name: string; dist: string; day: string } | null;
  hasCustomAiPlan: boolean;
  activities: WatchActivity[];
  health: HealthSnapshot | null;
  aiPlanLoading: boolean;
  aiWorkoutLoading: boolean;
  aiWorkoutDay?: string | null;
  aiError: string | null;
  todayDay?: string;
  zones?: TrainingZones;
  customizedDays?: Record<string, DailyWorkout>;
  onChangeFocus: (focus: TrainingFocusId) => void;
  onGenerateAiPlan: (customGoal: string, focusOverride?: TrainingFocusId) => void;
  onGenerateSingleWorkout: (day: string, goalPrompt: string) => void;
  onSaveCustomWorkout?: (day: string, workout: DailyWorkout) => void;
  onToggleDayRest?: (workout: DailyWorkout) => void;
  onResetDay?: (day: string) => void;
  onSetTargetRace: (race: { name: string; dist: string; day: string }) => void;
  onClearTargetRace: () => void;
  onResetToBasePlan: () => void;
  onOpenCoachForWorkout: (prompt: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const WORKOUT_TYPE_META: Record<
  DailyWorkout['workout_type'],
  { label: string; dotClass: string; textClass: string }
> = {
  workout: { label: 'Quality session', dotClass: 'bg-[#EF4444]', textClass: 'text-[#F8FAFC]' },
  long_run: { label: 'Long run', dotClass: 'bg-[#F8FAFC]/75', textClass: 'text-[#CBD5E1]' },
  easy: { label: 'Zone 2 aerobic', dotClass: 'bg-[#7c93c3]', textClass: 'text-[#CBD5E1]' },
  recovery: { label: 'Active recovery', dotClass: 'bg-[#22C55E]', textClass: 'text-[#CBD5E1]' },
  rest: { label: 'Rest & mobility', dotClass: 'bg-[#94A3B8]', textClass: 'text-[#CBD5E1]' },
  race: { label: 'Race day', dotClass: 'bg-[#F59E0B]', textClass: 'text-[#F59E0B]' },
  cross_train: { label: 'Cross-train', dotClass: 'bg-[#7c93c3]', textClass: 'text-[#CBD5E1]' },
};

function formatRemainingRange(days: readonly string[]): string {
  if (days.length === 0) return '';
  if (days.length === 1) return days[0];
  return `${days[0].slice(0, 3)}–${days[days.length - 1].slice(0, 3)}`;
}

function triggerDownload(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function TrainingPlanView({
  focus,
  plan,
  targetRace,
  hasCustomAiPlan,
  activities,
  health,
  aiPlanLoading,
  aiWorkoutLoading,
  aiWorkoutDay,
  aiError,
  todayDay,
  zones,
  customizedDays,
  onChangeFocus,
  onGenerateAiPlan,
  onGenerateSingleWorkout,
  onSaveCustomWorkout,
  onToggleDayRest,
  onResetDay,
  onClearTargetRace,
  onResetToBasePlan,
  onOpenCoachForWorkout,
  onNotify,
}: TrainingPlanViewProps) {
  const todayName = normalizeDayName(todayDay ?? getTodayDayName(), getTodayDayName());
  const remainingDays = useMemo(() => getRemainingDaysOfWeek(todayName), [todayName]);
  const visibleSchedule = useMemo(
    () => filterRemainingSchedule(plan.schedule, todayName),
    [plan.schedule, todayName]
  );

  const [customGoal, setCustomGoal] = useState('');
  const [workoutDay, setWorkoutDay] = useState<string>(remainingDays[0] ?? todayName);
  const [workoutPrompt, setWorkoutPrompt] = useState('');
  const [workoutFormError, setWorkoutFormError] = useState<string | null>(null);
  const [editingWorkout, setEditingWorkout] = useState<DailyWorkout | null>(null);

  useEffect(() => {
    if (!remainingDays.includes(workoutDay)) {
      setWorkoutDay(remainingDays[0] ?? todayName);
    }
  }, [remainingDays, todayName, workoutDay]);

  const handleSubmitSingleWorkout = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = workoutPrompt.trim();
    if (!cleaned) {
      setWorkoutFormError('Describe the workout to build (40 min Zone 2 easy run)');
      return;
    }
    setWorkoutFormError(null);
    onGenerateSingleWorkout(workoutDay, cleaned);
  };

  const handleExport = (w: DailyWorkout, format: 'tcx' | 'json') => {
    const slug = `${w.day}-${w.name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
    if (format === 'tcx') {
      const xml = buildGarminWorkoutTcx(w);
      triggerDownload(xml, `racekit-${slug}.tcx`, 'application/xml');
      onNotify(`Downloaded "${w.name}.tcx" for Garmin watch import`, 'success');
    } else {
      const json = buildGarminWorkoutJson(w);
      triggerDownload(json, `racekit-${slug}.json`, 'application/json');
      onNotify(`Downloaded "${w.name}.json" Garmin Connect workout payload`, 'success');
    }
  };

  const watchContextSummary =
    activities.length > 0 || health
      ? `Synced watch data (${activities.length} runs${
          health?.hrv_last_night ? ` · HRV ${health.hrv_last_night} ms` : ''
        }${health?.sleep_score ? ` · Sleep ${health.sleep_score}` : ''})`
      : 'Using PRs & VDOT pace zones';

  const scheduleStats = useMemo(() => computeScheduleStats(visibleSchedule), [visibleSchedule]);
  const dynamicTotalMiles = scheduleStats.totalMiles;
  const dynamicLongRun = scheduleStats.longestRunMiles;
  const qualityCount = scheduleStats.qualityCount;
  const raceCount = scheduleStats.raceCount;
  const easyRecoveryCount = scheduleStats.easyRecoveryCount;
  const crossTrainCount = scheduleStats.crossTrainCount;
  const restCount = scheduleStats.restCount;
  const remainingRangeLabel = formatRemainingRange(remainingDays);

  const distributionSegments = useMemo(
    () =>
      [
        { key: 'quality', label: 'Quality', count: qualityCount, barClass: 'bg-[#EF4444]/75', dotClass: 'bg-[#EF4444]' },
        { key: 'race', label: 'Race', count: raceCount, barClass: 'bg-[#F59E0B]/80', dotClass: 'bg-[#F59E0B]' },
        { key: 'easy', label: 'Easy / recovery', count: easyRecoveryCount, barClass: 'bg-[#22C55E]/70', dotClass: 'bg-[#22C55E]' },
        { key: 'cross', label: 'Cross-train', count: crossTrainCount, barClass: 'bg-[#7c93c3]/75', dotClass: 'bg-[#7c93c3]' },
        { key: 'rest', label: 'Rest', count: restCount, barClass: 'bg-[#222C3D]', dotClass: 'bg-[#94A3B8]' },
      ].filter((seg) => seg.count > 0),
    [qualityCount, raceCount, easyRecoveryCount, crossTrainCount, restCount]
  );

  const controlsBusy = aiPlanLoading || aiWorkoutLoading;

  return (
    <div className="space-y-6">
      {/* Header & training focus tabs */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-[28px] font-medium text-[#F8FAFC]">
              Workouts &amp; schedule
            </h1>
            <p className="mt-1 text-xs text-[#94A3B8] tabular-nums">
              {plan.title} ·{' '}
              <span className="font-mono font-medium text-[#CBD5E1]">
                {dynamicTotalMiles.toFixed(1)} mi scheduled
              </span>
              {aiPlanLoading ? (
                <span className="ml-2 inline-flex items-center gap-1 text-[#CBD5E1] font-medium">
                  <RefreshCw className="h-4 w-4 animate-spin" strokeWidth={1.5} />
                  Generating…
                </span>
              ) : plan.ai_generated ? (
                <span className="ml-2 text-[#22C55E] font-medium">· Adapted</span>
              ) : null}
            </p>
          </div>

          {hasCustomAiPlan && (
            <button
              type="button"
              onClick={onResetToBasePlan}
              className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-4 py-2 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC] active:scale-[0.98]"
            >
              <RotateCcw className="h-4 w-4" strokeWidth={1.5} />
              Reset plan
            </button>
          )}
        </div>

        <div role="group" aria-label="Training focus" className="flex flex-wrap items-center gap-2 border-b border-[rgba(237,237,237,0.08)] pb-3">
          {(Object.keys(TRAINING_FOCUS_LABELS) as TrainingFocusId[]).map((id) => {
            const active = focus === id;
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                disabled={controlsBusy}
                onClick={() => {
                  onChangeFocus(id);
                  onGenerateAiPlan(customGoal, id);
                }}
                className={`rk-focus shrink-0 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? 'bg-[#F8FAFC] text-[#0B0F17]'
                    : 'text-[#CBD5E1] hover:bg-[#222C3D] hover:text-[#F8FAFC]'
                }`}
              >
                {TRAINING_FOCUS_LABELS[id]}
              </button>
            );
          })}
        </div>
      </section>

      {/* Plan builder */}
      <section className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#18202E] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[#CBD5E1]">
            <SlidersHorizontal className="h-4 w-4 shrink-0" strokeWidth={1.5} />
            <h2 className="text-sm font-medium text-[#F8FAFC]">Plan builder</h2>
          </div>
          <span className="text-xs font-mono text-[#94A3B8] tabular-nums">
            {watchContextSummary}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            aria-label="Custom instructions for training plan"
            value={customGoal}
            onChange={(e) => setCustomGoal(e.target.value)}
            placeholder="5 runs/wk, Tuesday track intervals"
            className="rk-focus min-w-[240px] flex-1 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] focus:border-[#1A9FFF]"
          />
          <button
            type="button"
            onClick={() => onGenerateAiPlan(customGoal)}
            disabled={controlsBusy}
            className="rk-focus inline-flex shrink-0 items-center gap-2 rounded-lg bg-[#1A9FFF] px-4 py-2 text-xs font-medium text-[#0B0F17] whitespace-nowrap transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {aiPlanLoading && <RefreshCw className="h-4 w-4 animate-spin" strokeWidth={1.5} />}
            {aiPlanLoading ? 'Building week…' : 'Generate plan'}
          </button>
        </div>

        <form
          onSubmit={handleSubmitSingleWorkout}
          className="flex flex-wrap items-center gap-2 border-t border-[rgba(237,237,237,0.08)] pt-4"
        >
          <label htmlFor="modify-day-select" className="text-xs font-medium text-[#94A3B8]">
            Modify day
          </label>
          <select
            id="modify-day-select"
            value={workoutDay}
            onChange={(e) => setWorkoutDay(e.target.value)}
            className="rk-focus rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-3 py-2 text-xs font-medium text-[#F8FAFC] transition-colors duration-150 ease-[var(--ease-rk)] focus:border-[#1A9FFF]"
          >
            {remainingDays.map((d) => (
              <option key={d} value={d}>
                {d === todayName ? `${d} (Today)` : d}
              </option>
            ))}
          </select>
          <input
            type="text"
            aria-label="Workout description for selected day"
            value={workoutPrompt}
            onChange={(e) => {
              setWorkoutPrompt(e.target.value);
              if (workoutFormError) setWorkoutFormError(null);
            }}
            placeholder="5 mile tempo or rest day"
            className="rk-focus min-w-[200px] flex-1 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] focus:border-[#1A9FFF]"
          />
          <button
            type="submit"
            disabled={controlsBusy}
            className="rk-focus inline-flex shrink-0 items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-4 py-2 text-xs font-medium text-[#F8FAFC] whitespace-nowrap transition-colors duration-150 ease-[var(--ease-rk)] hover:border-[rgba(237,237,237,0.16)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {aiWorkoutLoading ? (
              <RefreshCw className="h-4 w-4 animate-spin" strokeWidth={1.5} />
            ) : (
              <Plus className="h-4 w-4" strokeWidth={1.5} />
            )}
            {aiWorkoutLoading ? 'Updating…' : 'Modify day'}
          </button>
        </form>

        {workoutFormError && (
          <p className="px-1 text-xs text-[#F59E0B]">{workoutFormError}</p>
        )}

        {aiError && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-[#EF4444]/30 bg-[#EF4444]/10 p-3 text-xs text-[#F8FAFC]"
          >
            <AlertCircle className="h-4 w-4 shrink-0 text-[#EF4444]" strokeWidth={1.5} />
            <span>{aiError}</span>
          </div>
        )}
      </section>

      {/* Target race taper banner */}
      {targetRace && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#F59E0B]/10 px-4 py-3 text-xs text-[#F8FAFC]">
          <div className="flex items-center gap-2">
            <Flag className="h-4 w-4 shrink-0 text-[#F59E0B]" strokeWidth={1.5} />
            <span>
              <span className="font-medium text-[#F59E0B]">Target race taper</span> ·{' '}
              {targetRace.name} ({targetRace.dist}) on{' '}
              <span className="font-medium">{targetRace.day}</span>
            </span>
          </div>
          <button
            type="button"
            onClick={onClearTargetRace}
            className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#F59E0B]/15 px-3 py-1 text-xs font-medium text-[#F59E0B] transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-[#F59E0B]/25 active:scale-[0.98]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
            Clear
          </button>
        </div>
      )}

      {/* Remaining week horizontal summary strip */}
      <section className="rk-rise-in rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#18202E] p-5 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 className="text-sm font-medium text-[#F8FAFC]">Remaining week</h2>
              <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
                {visibleSchedule.length} {visibleSchedule.length === 1 ? 'day' : 'days'}
                {remainingRangeLabel ? ` (${remainingRangeLabel})` : ''}
              </span>
            </div>
            {plan.aerobic_deficit_focus && (
              <p className="mt-1 text-xs text-[#CBD5E1]">{plan.aerobic_deficit_focus}</p>
            )}
          </div>

          <div className="flex flex-wrap items-baseline gap-4 font-mono tabular-nums">
            <div className="flex items-baseline gap-2">
              <span className="text-xs text-[#94A3B8]">Active</span>
              <span className="text-sm font-medium text-[#F8FAFC]">
                {scheduleStats.activeDays}
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-xs text-[#94A3B8]">Long run</span>
              <span className="text-sm font-medium text-[#F8FAFC]">
                {dynamicLongRun.toFixed(1)} mi
              </span>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-3xl font-medium text-[#F8FAFC]">
                {dynamicTotalMiles.toFixed(1)}
              </span>
              <span className="text-xs text-[#94A3B8]">mi</span>
            </div>
          </div>
        </div>

        {/* Muted stacked session distribution bar */}
        <div className="space-y-2">
          <div
            className="flex h-2 w-full overflow-hidden rounded-[4px] bg-[#222C3D] gap-1"
            aria-label="Session distribution for remaining week"
          >
            {distributionSegments.map((seg) => (
              <div
                key={seg.key}
                className={`${seg.barClass} h-full transition-opacity duration-150 ease-[var(--ease-rk)]`}
                style={{ flexGrow: seg.count }}
                title={`${seg.label} (${seg.count})`}
              />
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#CBD5E1]">
            {distributionSegments.map((seg) => (
              <span key={seg.key} className="inline-flex items-center gap-2">
                <span className={`h-1.5 w-1.5 rounded-full ${seg.dotClass}`} />
                <span>{seg.label}</span>
                <span className="font-mono text-[#F8FAFC] tabular-nums">{seg.count}</span>
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Remaining-week workout cards */}
      <div
        className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
        data-testid="schedule-grid"
      >
        {visibleSchedule.map((w) => {
          const normDay = normalizeDayName(w.day, w.day);
          const isToday = normDay === todayName;
          const isPinned = Boolean(w.is_pinned || w.user_customized || customizedDays?.[normDay]);
          const typeMeta = WORKOUT_TYPE_META[w.workout_type] ?? WORKOUT_TYPE_META.easy;
          const isUpdatingThisCard =
            aiWorkoutLoading &&
            Boolean(aiWorkoutDay) &&
            normalizeDayName(aiWorkoutDay ?? '', '') === normDay;
          const showBreakdown =
            w.workout_type !== 'rest' &&
            w.workout_type !== 'cross_train' &&
            w.warmup_miles != null &&
            w.main_miles != null &&
            w.cooldown_miles != null &&
            (w.warmup_miles > 0 || w.cooldown_miles > 0);

          return (
            <article
              key={normDay}
              data-testid={`workout-card-${normDay.toLowerCase()}`}
              className="rk-fade-in relative flex flex-col justify-between rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#18202E] p-5 transition-colors duration-150 ease-[var(--ease-rk)]"
            >
              {(isToday || isPinned || w.workout_type === 'race' || w.ai_generated) && (
                <span
                  aria-hidden="true"
                  className={`absolute inset-y-4 left-0 w-[2px] rounded-[4px] ${
                    isToday
                      ? 'bg-[#1A9FFF]'
                      : isPinned || w.workout_type === 'race'
                        ? 'bg-[#F59E0B]'
                        : 'bg-[#22C55E]'
                  }`}
                />
              )}
              {isUpdatingThisCard && (
                <div className="absolute inset-0 z-10 flex flex-col items-center justify-center rounded-2xl bg-[#18202E]/95 p-4 text-center">
                  <RefreshCw className="mb-2 h-4 w-4 animate-spin text-[#CBD5E1]" strokeWidth={1.5} />
                  <span className="text-xs font-medium text-[#F8FAFC]">Updating {normDay}…</span>
                  <span className="mt-1 text-xs text-[#94A3B8]">
                    Applying pacing &amp; targets
                  </span>
                </div>
              )}

              <div>
                {/* Day header row */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-[#F8FAFC]">{normDay}</span>
                    {isToday && (
                      <span className="rounded-lg bg-[#1A9FFF]/15 px-2 py-1 text-xs font-medium text-[#1A9FFF]">
                        Today
                      </span>
                    )}
                    {isPinned && (
                      <span className="inline-flex items-center gap-1 rounded-lg bg-[#F59E0B]/12 px-2 py-1 text-xs font-medium text-[#F59E0B]">
                        <Pin className="h-4 w-4" strokeWidth={1.5} />
                        Pinned
                      </span>
                    )}
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-2 py-1 text-xs font-medium ${typeMeta.textClass}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${typeMeta.dotClass}`} />
                    {typeMeta.label}
                  </span>
                </div>

                {/* Workout distance */}
                <div className="mt-4">
                  <div className="font-mono text-3xl font-medium text-[#F8FAFC] tabular-nums">
                    {w.workout_type === 'rest'
                      ? 'Rest day'
                      : w.workout_type === 'cross_train' && w.distance_miles <= 0
                        ? 'Cross-train'
                        : `${w.distance_miles.toFixed(1)} mi`}
                  </div>
                  {showBreakdown && (
                    <div className="mt-1 font-mono text-xs text-[#94A3B8] tabular-nums">
                      {w.warmup_miles!.toFixed(1)} WU · {w.main_miles!.toFixed(1)} Main ·{' '}
                      {w.cooldown_miles!.toFixed(1)} CD
                    </div>
                  )}
                  <h3 className="mt-1 text-sm font-medium text-[#F8FAFC]">{w.name}</h3>
                </div>

                {/* Pace & HR targets */}
                {w.workout_type !== 'rest' &&
                  (w.distance_miles > 0 || w.workout_type === 'cross_train') && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 font-mono text-xs tabular-nums">
                      <span className="rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-2 py-1 text-[#CBD5E1]">
                        {w.pace_target}
                      </span>
                      <span className="rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-2 py-1 text-[#CBD5E1]">
                        HR {w.hr_cap}
                      </span>
                    </div>
                  )}

                <p className="mt-3 text-xs leading-relaxed text-[#CBD5E1] whitespace-pre-line">
                  {w.description}
                </p>
                <div className="mt-3 border-t border-[rgba(237,237,237,0.08)] pt-3 text-xs text-[#94A3B8]">
                  {w.injury_prevention_note}
                </div>
              </div>

              {/* Action buttons */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[rgba(237,237,237,0.08)] pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  {w.distance_miles > 0 && (
                    <button
                      type="button"
                      onClick={() => handleExport(w, 'tcx')}
                      className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-3 py-1 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC] active:scale-[0.98]"
                    >
                      <Download className="h-4 w-4" strokeWidth={1.5} />
                      Watch
                    </button>
                  )}
                  {onSaveCustomWorkout && (
                    <button
                      type="button"
                      onClick={() => setEditingWorkout(w)}
                      className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-3 py-1 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC] active:scale-[0.98]"
                    >
                      <Pencil className="h-4 w-4" strokeWidth={1.5} />
                      Edit
                    </button>
                  )}
                  {onToggleDayRest && (
                    <button
                      type="button"
                      onClick={() => onToggleDayRest(w)}
                      className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-3 py-1 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC] active:scale-[0.98]"
                    >
                      {w.workout_type === 'rest' ? 'Add run' : 'Set rest'}
                    </button>
                  )}
                  {isPinned && onResetDay && (
                    <button
                      type="button"
                      onClick={() => onResetDay(normDay)}
                      title={`Reset ${normDay} to default`}
                      aria-label={`Reset ${normDay} to default`}
                      className="rk-focus inline-flex items-center rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-2 py-1 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC] active:scale-[0.98]"
                    >
                      <RotateCcw className="h-4 w-4" strokeWidth={1.5} />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onOpenCoachForWorkout(
                      `Review my ${normDay} session ("${w.name}", ${w.distance_miles.toFixed(1)} mi) against my synced watch data and adjust the workout if needed.`
                    )
                  }
                  className="rk-focus inline-flex items-center gap-2 rounded-lg px-2 py-1 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-[#222C3D] hover:text-[#F8FAFC] active:scale-[0.98]"
                >
                  <MessageSquare className="h-4 w-4" strokeWidth={1.5} />
                  Tweak
                </button>
              </div>
            </article>
          );
        })}
      </div>

      {editingWorkout && onSaveCustomWorkout && (
        <DayEditorModal
          isOpen={Boolean(editingWorkout)}
          workout={editingWorkout}
          availableDays={remainingDays}
          zones={zones}
          isCustomized={Boolean(
            editingWorkout.is_pinned ||
              editingWorkout.user_customized ||
              customizedDays?.[normalizeDayName(editingWorkout.day, '')]
          )}
          onSave={(updated) => {
            onSaveCustomWorkout(updated.day, updated);
            setEditingWorkout(null);
          }}
          onResetDay={(day) => {
            onResetDay?.(day);
            setEditingWorkout(null);
          }}
          onClose={() => setEditingWorkout(null)}
        />
      )}
    </div>
  );
}
