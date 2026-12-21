import { useState, useEffect } from 'react';
import { Check, RotateCcw, X } from 'lucide-react';
import type { DailyWorkout, TrainingZones, WorkoutType } from '../lib/types';
import { DAYS_OF_WEEK } from '../lib/trainingPlans';

interface DayEditorModalProps {
  isOpen: boolean;
  workout: DailyWorkout | null;
  zones?: TrainingZones | null;
  availableDays?: readonly string[];
  isCustomized: boolean;
  onClose: () => void;
  onSave: (updated: DailyWorkout) => void;
  onResetDay: (day: string) => void;
}

interface TypeOption {
  id: string;
  value: WorkoutType;
  subType?: 'tempo' | 'intervals';
  label: string;
  defaultPace: (z?: TrainingZones | null) => string;
  defaultHr: string;
  defaultDist: number;
}

const TYPE_OPTIONS: TypeOption[] = [
  {
    id: 'easy',
    value: 'easy',
    label: 'Easy run (Zone 2)',
    defaultPace: (z) => z?.easy?.label ?? '7:40–8:15/mi',
    defaultHr: '< 145 bpm (Zone 2)',
    defaultDist: 4.0,
  },
  {
    id: 'recovery',
    value: 'recovery',
    label: 'Recovery run (Zone 1–2)',
    defaultPace: (z) => z?.recovery?.label ?? '8:45–9:15/mi',
    defaultHr: '< 140 bpm (Zone 1–2)',
    defaultDist: 3.0,
  },
  {
    id: 'tempo',
    value: 'workout',
    subType: 'tempo',
    label: 'Tempo / threshold',
    defaultPace: (z) => `${z?.threshold?.label ?? '6:20–6:35/mi'} (Threshold)`,
    defaultHr: '< 185 bpm (LT)',
    defaultDist: 5.5,
  },
  {
    id: 'intervals',
    value: 'workout',
    subType: 'intervals',
    label: 'Intervals / speed',
    defaultPace: (z) => `${z?.interval?.label ?? '5:50–6:05/mi'} (Interval)`,
    defaultHr: 'Max effort reps',
    defaultDist: 5.0,
  },
  {
    id: 'long_run',
    value: 'long_run',
    label: 'Long run',
    defaultPace: (z) => z?.easy?.label ?? '7:45–8:15/mi',
    defaultHr: '< 150 bpm (Zone 2)',
    defaultDist: 7.5,
  },
  {
    id: 'race',
    value: 'race',
    label: 'Race day',
    defaultPace: () => 'Goal race pace',
    defaultHr: 'Race effort',
    defaultDist: 5.6,
  },
  {
    id: 'cross_train',
    value: 'cross_train',
    label: 'Strength / cross-train',
    defaultPace: () => 'Strength & prehab',
    defaultHr: 'Controlled effort',
    defaultDist: 0.0,
  },
  {
    id: 'rest',
    value: 'rest',
    label: 'Rest & mobility',
    defaultPace: () => 'Off',
    defaultHr: 'Rest',
    defaultDist: 0.0,
  },
];

function inferOptionId(w: DailyWorkout | null): string {
  if (!w) return 'easy';
  if (w.workout_type !== 'workout') return w.workout_type;
  const lower = w.name.toLowerCase();
  if (
    lower.includes('interval') ||
    lower.includes('speed') ||
    lower.includes('track') ||
    lower.includes('vo2') ||
    lower.includes('rep')
  ) {
    return 'intervals';
  }
  return 'tempo';
}

function computeSplitMiles(
  type: WorkoutType,
  total: number
): { warmup: number; main: number; cooldown: number } {
  const safeTotal = Math.max(0, Number(total.toFixed(1)));
  if (type === 'rest') return { warmup: 0, main: 0, cooldown: 0 };
  if (type === 'cross_train') return { warmup: 0, main: safeTotal, cooldown: 0 };
  if (safeTotal === 0) return { warmup: 0, main: 0, cooldown: 0 };

  let wu = 0;
  let cd = 0;
  const isQuality = type === 'workout' || type === 'race';

  if (safeTotal < 2.5) {
    if (isQuality && safeTotal >= 1.0) {
      wu = Number((safeTotal * 0.2).toFixed(1));
      cd = Number((safeTotal * 0.2).toFixed(1));
    }
  } else if (isQuality) {
    const baseWu = 1.5;
    const baseCd = 1.0;
    if (safeTotal >= 3.0) {
      wu = baseWu;
      cd = baseCd;
    } else {
      const scale = (safeTotal - 1.0) / (baseWu + baseCd);
      wu = Number((baseWu * scale).toFixed(1));
      cd = Number((baseCd * scale).toFixed(1));
    }
  } else if (safeTotal >= 3.0) {
    wu = 0.5;
    cd = 0.5;
  }

  const main = Math.max(0, Number((safeTotal - wu - cd).toFixed(2)));
  return { warmup: wu, main, cooldown: cd };
}

function initializeSplitsFromWorkout(
  w: DailyWorkout | null
): { warmup: number; main: number; cooldown: number } {
  if (!w) return computeSplitMiles('easy', 4.0);
  if (w.workout_type === 'rest') return { warmup: 0, main: 0, cooldown: 0 };

  const dist = Math.max(0, Number((w.distance_miles || 0).toFixed(2)));
  if (w.workout_type === 'cross_train') {
    return { warmup: 0, main: dist, cooldown: 0 };
  }

  const hasExplicitWuCd = w.warmup_miles != null || w.cooldown_miles != null;
  if (hasExplicitWuCd) {
    const wu = Math.max(0, Number((w.warmup_miles ?? 0).toFixed(2)));
    const cd = Math.max(0, Number((w.cooldown_miles ?? 0).toFixed(2)));
    const main =
      w.main_miles != null
        ? Math.max(0, Number(w.main_miles.toFixed(2)))
        : Math.max(0, Number((dist - wu - cd).toFixed(2)));
    return { warmup: wu, main, cooldown: cd };
  }

  if (w.main_miles != null) {
    const main = Math.max(0, Number(w.main_miles.toFixed(2)));
    const remaining = Math.max(0, Number((dist - main).toFixed(2)));
    if (remaining === 0) return { warmup: 0, main, cooldown: 0 };
    const wu = Number((remaining / 2).toFixed(2));
    const cd = Math.max(0, Number((remaining - wu).toFixed(2)));
    return { warmup: wu, main, cooldown: cd };
  }

  return computeSplitMiles(w.workout_type, dist);
}

export function DayEditorModal({
  isOpen,
  workout,
  zones,
  availableDays,
  isCustomized,
  onClose,
  onSave,
  onResetDay,
}: DayEditorModalProps) {
  const selectableDays = availableDays && availableDays.length > 0 ? availableDays : DAYS_OF_WEEK;
  const initialSplits = initializeSplitsFromWorkout(workout);

  const [day, setDay] = useState(workout?.day ?? 'Monday');
  const [workoutType, setWorkoutType] = useState<WorkoutType>(workout?.workout_type ?? 'easy');
  const [selectedOptionId, setSelectedOptionId] = useState<string>(() => inferOptionId(workout));
  const [name, setName] = useState(workout?.name ?? '');
  const [distance, setDistance] = useState(workout?.distance_miles ?? 4.0);
  const [warmup, setWarmup] = useState(initialSplits.warmup);
  const [mainMiles, setMainMiles] = useState(initialSplits.main);
  const [cooldown, setCooldown] = useState(initialSplits.cooldown);
  const [paceTarget, setPaceTarget] = useState(workout?.pace_target ?? '');
  const [hrCap, setHrCap] = useState(workout?.hr_cap ?? '');
  const [description, setDescription] = useState(workout?.description ?? '');
  const [injuryNote, setInjuryNote] = useState(workout?.injury_prevention_note ?? '');

  useEffect(() => {
    if (workout) {
      const splits = initializeSplitsFromWorkout(workout);
      setDay(workout.day);
      setWorkoutType(workout.workout_type);
      setSelectedOptionId(inferOptionId(workout));
      setName(workout.name);
      setDistance(workout.distance_miles);
      setWarmup(splits.warmup);
      setMainMiles(splits.main);
      setCooldown(splits.cooldown);
      setPaceTarget(workout.pace_target);
      setHrCap(workout.hr_cap);
      setDescription(workout.description);
      setInjuryNote(workout.injury_prevention_note);
    }
  }, [workout]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !workout) return null;

  const isNonRun = workoutType === 'rest' || workoutType === 'cross_train';

  const handleTypeSelect = (opt: TypeOption) => {
    setSelectedOptionId(opt.id);
    setWorkoutType(opt.value);
    setPaceTarget(opt.defaultPace(zones));
    setHrCap(opt.defaultHr);

    if (opt.value === 'rest') {
      setDistance(0);
      setWarmup(0);
      setMainMiles(0);
      setCooldown(0);
      setName('Rest & mobility day');
      setDescription('Zero running. 20 min foam rolling, hip mobility, and tissue recovery.');
      setInjuryNote('Rest enables tissue remodeling and glycogen supercompensation.');
    } else if (opt.value === 'cross_train') {
      setDistance(0);
      setWarmup(0);
      setMainMiles(0);
      setCooldown(0);
      setName('Strength & cross-training');
      setDescription('Full body resistance, core stability, single-leg balance, and mobility work.');
      setInjuryNote('Builds injury resilience without running impact.');
    } else {
      const targetDist = distance > 0 ? distance : opt.defaultDist;
      const { warmup: wu, main, cooldown: cd } = computeSplitMiles(opt.value, targetDist);
      setDistance(Number(targetDist.toFixed(1)));
      setWarmup(wu);
      setMainMiles(main);
      setCooldown(cd);

      if (opt.value === 'race') {
        setName('Race day execution');
        setDescription(
          `• Warmup: ${wu.toFixed(1)} mi progressive warm-up + drills + strides.\n• Main set: ${main.toFixed(1)} mi race effort at goal pace.\n• Cooldown: ${cd.toFixed(1)} mi easy flush.`
        );
        setInjuryNote('Pre-race hydration and dynamic mobility. Double-knot racing shoes.');
      } else if (opt.value === 'workout') {
        setName(opt.subType === 'intervals' ? 'Track speed intervals' : 'Threshold quality session');
        setDescription(
          `• Warmup: ${wu.toFixed(1)} mi progressive jog + dynamic drills + strides.\n• Main set: ${main.toFixed(1)} mi quality effort at target pace.\n• Cooldown: ${cd.toFixed(1)} mi easy flush.`
        );
        setInjuryNote('Controlled effort; finish feeling you could do one more rep.');
      } else if (opt.value === 'long_run') {
        setName('Aerobic long run');
        setDescription(
          `• Warmup: ${wu.toFixed(1)} mi gentle ramp.\n• Main set: ${main.toFixed(1)} mi continuous Zone 2 aerobic running.\n• Cooldown: ${cd.toFixed(1)} mi walk + mobility.`
        );
        setInjuryNote('Keep strictly conversational; hydrate every 20–30 minutes.');
      } else if (opt.value === 'recovery') {
        setName('Active recovery shakeout');
        setDescription(
          `• Warmup: ${wu.toFixed(1)} mi light jog.\n• Main set: ${main.toFixed(1)} mi conversational recovery flush.\n• Cooldown: ${cd.toFixed(1)} mi walk and stretching.`
        );
        setInjuryNote('Promotes blood flow without sympathetic strain.');
      } else {
        setName('Zone 2 aerobic base run');
        setDescription(
          `• Warmup: ${wu.toFixed(1)} mi progressive jog.\n• Main set: ${main.toFixed(1)} mi continuous aerobic base running.\n• Cooldown: ${cd.toFixed(1)} mi walk and light stretching.`
        );
        setInjuryNote('Builds capillary density and aerobic base.');
      }
    }
  };

  const handleTotalDistanceChange = (newTotal: number) => {
    const val = Math.max(0, Number(newTotal.toFixed(1)));
    setDistance(val);
    const { warmup: wu, main, cooldown: cd } = computeSplitMiles(workoutType, val);
    setWarmup(wu);
    setMainMiles(main);
    setCooldown(cd);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const finalDist =
      workoutType === 'rest'
        ? 0
        : workoutType === 'cross_train'
          ? Math.max(0, Number(distance.toFixed(1)))
          : Number((warmup + mainMiles + cooldown).toFixed(1));

    const updated: DailyWorkout = {
      day,
      name: name.trim() || (workoutType === 'rest' ? 'Rest day' : 'Custom run'),
      workout_type: workoutType,
      distance_miles: finalDist,
      warmup_miles: isNonRun ? 0 : warmup,
      main_miles: workoutType === 'rest' ? 0 : workoutType === 'cross_train' ? finalDist : mainMiles,
      cooldown_miles: isNonRun ? 0 : cooldown,
      pace_target: paceTarget.trim() || (workoutType === 'rest' ? 'Off' : 'Conversational pace'),
      hr_cap: hrCap.trim() || (workoutType === 'rest' ? 'Rest' : '< 150 bpm'),
      description: description.trim() || 'Customized workout session.',
      injury_prevention_note: injuryNote.trim() || 'Listen to body signals and stay hydrated.',
      is_pinned: true,
      user_customized: true,
      ai_generated: true,
      adaptation_reason: `Athlete customized ${day} (${finalDist.toFixed(1)} mi, ${workoutType}).`,
    };

    onSave(updated);
    onClose();
  };

  const inputClass =
    'rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] focus:border-[#1A9FFF]';

  const breakdownInputClass =
    'rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#18202E] px-3 py-2 font-mono text-xs text-[#F8FAFC] tabular-nums transition-colors duration-150 ease-[var(--ease-rk)] focus:border-[#1A9FFF]';

  return (
    <div
      className="rk-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="day-editor-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="rk-rise-in relative w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#18202E] p-6 space-y-5 shadow-[0_16px_48px_rgba(0,0,0,0.45)]">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[rgba(237,237,237,0.08)] pb-4">
          <div>
            <h2 id="day-editor-title" className="text-base font-medium text-[#F8FAFC]">
              Edit {day} workout
            </h2>
            <p className="mt-1 text-xs text-[#94A3B8]">
              Saved and pinned across plan regenerations
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rk-focus rounded-lg p-2 text-[#94A3B8] transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-[#222C3D] hover:text-[#F8FAFC] active:scale-[0.98]"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Day of week selector */}
          <div>
            <span
              id="day-editor-day-label"
              className="mb-2 block text-xs font-medium text-[#CBD5E1]"
            >
              Day of week
            </span>
            <div
              role="group"
              aria-labelledby="day-editor-day-label"
              className="grid grid-cols-4 gap-2 sm:grid-cols-7"
            >
              {selectableDays.map((d) => {
                const active = day === d;
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDay(d)}
                    className={`rk-focus rounded-lg border px-2 py-2 text-center text-xs font-medium transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                      active
                        ? 'border-[#1A9FFF] bg-[#1A9FFF]/12 text-[#1A9FFF]'
                        : 'border-[rgba(237,237,237,0.08)] bg-[#222C3D] text-[#CBD5E1] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC]'
                    }`}
                  >
                    {d.slice(0, 3)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Workout category selector */}
          <div>
            <span
              id="day-editor-type-label"
              className="mb-2 block text-xs font-medium text-[#CBD5E1]"
            >
              Workout category
            </span>
            <div
              role="group"
              aria-labelledby="day-editor-type-label"
              className="grid grid-cols-2 gap-2 sm:grid-cols-4"
            >
              {TYPE_OPTIONS.map((opt) => {
                const isSelected = selectedOptionId === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => handleTypeSelect(opt)}
                    className={`rk-focus flex flex-col justify-between rounded-lg border p-3 text-left transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                      isSelected
                        ? 'border-[#1A9FFF] bg-[#1A9FFF]/10 text-[#F8FAFC]'
                        : 'border-[rgba(237,237,237,0.08)] bg-[#222C3D] text-[#CBD5E1] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC]'
                    }`}
                  >
                    <span className="text-xs font-medium">{opt.label}</span>
                    <span className="mt-1 font-mono text-xs text-[#CBD5E1] tabular-nums">
                      {opt.value === 'rest'
                        ? '0.0 mi off'
                        : opt.value === 'cross_train'
                          ? 'Non-impact'
                          : `${opt.defaultDist.toFixed(1)} mi`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Title & total distance */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <label
                htmlFor="day-editor-name"
                className="mb-1 block text-xs font-medium text-[#CBD5E1]"
              >
                Workout title
              </label>
              <input
                id="day-editor-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Zone 2 aerobic base run"
                className={inputClass}
              />
            </div>

            <div>
              <label
                htmlFor="day-editor-distance"
                className="mb-1 block text-xs font-medium text-[#CBD5E1]"
              >
                Total distance (mi)
              </label>
              <input
                id="day-editor-distance"
                type="number"
                step="0.1"
                min="0"
                max="50"
                value={distance}
                disabled={workoutType === 'rest'}
                onChange={(e) => handleTotalDistanceChange(parseFloat(e.target.value) || 0)}
                className={`${inputClass} font-mono font-medium tabular-nums disabled:opacity-40`}
              />
            </div>
          </div>

          {/* Distance breakdown (runs only) */}
          {!isNonRun && (
            <div className="space-y-3 rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#111621] p-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#CBD5E1]">Distance breakdown</span>
                <span className="font-mono font-medium text-[#F8FAFC] tabular-nums">
                  Total {(warmup + mainMiles + cooldown).toFixed(1)} mi
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label
                    htmlFor="day-editor-warmup"
                    className="mb-1 block text-xs text-[#94A3B8]"
                  >
                    Warmup (mi)
                  </label>
                  <input
                    id="day-editor-warmup"
                    type="number"
                    step="0.1"
                    min="0"
                    value={warmup}
                    onChange={(e) => {
                      const w = Math.max(0, parseFloat(e.target.value) || 0);
                      setWarmup(w);
                      setDistance(Number((w + mainMiles + cooldown).toFixed(1)));
                    }}
                    className={breakdownInputClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="day-editor-main"
                    className="mb-1 block text-xs text-[#94A3B8]"
                  >
                    Main set (mi)
                  </label>
                  <input
                    id="day-editor-main"
                    type="number"
                    step="0.1"
                    min="0"
                    value={mainMiles}
                    onChange={(e) => {
                      const m = Math.max(0, parseFloat(e.target.value) || 0);
                      setMainMiles(m);
                      setDistance(Number((warmup + m + cooldown).toFixed(1)));
                    }}
                    className={breakdownInputClass}
                  />
                </div>
                <div>
                  <label
                    htmlFor="day-editor-cooldown"
                    className="mb-1 block text-xs text-[#94A3B8]"
                  >
                    Cooldown (mi)
                  </label>
                  <input
                    id="day-editor-cooldown"
                    type="number"
                    step="0.1"
                    min="0"
                    value={cooldown}
                    onChange={(e) => {
                      const c = Math.max(0, parseFloat(e.target.value) || 0);
                      setCooldown(c);
                      setDistance(Number((warmup + mainMiles + c).toFixed(1)));
                    }}
                    className={breakdownInputClass}
                  />
                </div>
              </div>
            </div>
          )}

          {/* Pace target & HR cap */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="day-editor-pace"
                className="mb-1 block text-xs font-medium text-[#CBD5E1]"
              >
                Pace target
              </label>
              <input
                id="day-editor-pace"
                type="text"
                value={paceTarget}
                onChange={(e) => setPaceTarget(e.target.value)}
                placeholder="7:40–8:15/mi"
                className={inputClass}
              />
            </div>
            <div>
              <label
                htmlFor="day-editor-hr"
                className="mb-1 block text-xs font-medium text-[#CBD5E1]"
              >
                Heart rate cap
              </label>
              <input
                id="day-editor-hr"
                type="text"
                value={hrCap}
                onChange={(e) => setHrCap(e.target.value)}
                placeholder="< 145 bpm"
                className={inputClass}
              />
            </div>
          </div>

          {/* Description */}
          <div>
            <label
              htmlFor="day-editor-description"
              className="mb-1 block text-xs font-medium text-[#CBD5E1]"
            >
              Structure &amp; description
            </label>
            <textarea
              id="day-editor-description"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className={`${inputClass} leading-relaxed`}
            />
          </div>

          {/* Guardrail note */}
          <div>
            <label
              htmlFor="day-editor-injury"
              className="mb-1 block text-xs font-medium text-[#CBD5E1]"
            >
              Guardrail / form cue
            </label>
            <input
              id="day-editor-injury"
              type="text"
              value={injuryNote}
              onChange={(e) => setInjuryNote(e.target.value)}
              placeholder="Keep effort in Zone 2"
              className={inputClass}
            />
          </div>

          {/* Footer actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[rgba(237,237,237,0.08)] pt-4">
            {isCustomized && day === workout.day ? (
              <button
                type="button"
                onClick={() => {
                  onResetDay(day);
                  onClose();
                }}
                className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-4 py-2 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC] active:scale-[0.98]"
              >
                <RotateCcw className="h-4 w-4" strokeWidth={1.5} />
                Reset
              </button>
            ) : (
              <span className="text-xs text-[#94A3B8]">
                Pins this day to your schedule
              </span>
            )}

            <div className="ml-auto flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rk-focus rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#222C3D] px-4 py-2 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:border-[rgba(237,237,237,0.16)] hover:text-[#F8FAFC] active:scale-[0.98]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#1A9FFF] px-4 py-2 text-xs font-medium text-[#0B0F17] transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98]"
              >
                <Check className="h-4 w-4" strokeWidth={1.5} />
                Save
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
