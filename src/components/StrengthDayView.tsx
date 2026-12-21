import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Dumbbell,
  Loader2,
  Plus,
  Sparkles,
  X,
} from 'lucide-react';
import {
  computeRunningLoadContext,
  type ExerciseHistorySummary,
  type StrengthActivitySummary,
} from '../lib/watchData';
import type { HealthSnapshot, WatchActivity } from '../lib/types';

export interface StrengthExercise {
  name: string;
  sets: number;
  repsOrDuration: string;
  targetWeightLbs: number;
  restSec: number;
}

export interface GeneratedStrengthSession {
  focus: string;
  rationale: string;
  estimated_minutes: number;
  exercises: StrengthExercise[];
  provider?: string;
  model?: string;
  generated_at?: string;
}

type FocusMode = 'auto' | 'upper_arms' | 'legs_speed' | 'core_mobility' | 'quick_15m';

const FOCUS_PILLS: Array<{ id: FocusMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'upper_arms', label: 'Upper & Arms' },
  { id: 'legs_speed', label: 'Legs & Speed' },
  { id: 'core_mobility', label: 'Core + Mobility' },
  { id: 'quick_15m', label: '15 min Quick' },
];

interface EquipmentState {
  tags: string[];
  notes: string;
}

export interface StrengthDayViewProps {
  activities: WatchActivity[];
  strengthActivities: StrengthActivitySummary[];
  strengthHistory: ExerciseHistorySummary[];
  health: HealthSnapshot | null;
  userKey: string;
  onNotify?: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const DEFAULT_EQUIPMENT_TAGS = ['Bodyweight', 'Dumbbells'];

const QUICK_EQUIPMENT_PRESETS = [
  'Bodyweight',
  'Dumbbells',
  'Pull-up Bar',
  'Resistance Bands',
  'Kettlebell',
  'Bench',
  'Barbell',
  'Medicine Ball',
];

type SplitBucket = 'upper' | 'legs' | 'core';

interface LocalSplitEntry {
  date: string;
  split: SplitBucket;
  focus: string;
  source: 'generated';
}

function classifySplitBucket(label: string, exercises: string[] = []): SplitBucket {
  const txt = `${label} ${exercises.join(' ')}`.toLowerCase();
  const hasLower =
    /\b(leg|legs|lower|squat|lunge|deadlift|rdl|split[\s-]?squat|bulgarian|calf|calves|glute|hamstring|step[\s-]?up|hip[\s-]?thrust|goblet|bridge)\b/.test(
      txt
    );
  const hasUpper =
    /\b(upper|arm|arms|bench|press|push[\s-]?up|dip|chest|row|pull[\s-]?up|chin[\s-]?up|lat|curl|bicep|tricep|shoulder|delt|raise|overhead)\b/.test(
      txt
    );
  const hasCore =
    /\b(core|mobility|plank|hollow|crunch|dead[\s-]?bug|bird[\s-]?dog|pallof|carry|ab\b|abs\b|stretch)\b/.test(
      txt
    );
  if (/^upper|upper\s+body|upper\s*&/i.test(label)) return 'upper';
  if (/^legs|lower|glute|low-impact\s+legs/i.test(label)) return 'legs';
  if (/^core|mobility/i.test(label)) return 'core';
  if (hasLower && !hasUpper) return 'legs';
  if (hasUpper && !hasLower) return 'upper';
  if (hasCore && !hasUpper && !hasLower) return 'core';
  if (hasLower) return 'legs';
  if (hasUpper) return 'upper';
  return 'core';
}

function loadSplitLog(userKey: string, todayKey: string): LocalSplitEntry[] {
  try {
    const raw = localStorage.getItem(`racekit_strength_split_log_${userKey}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as LocalSplitEntry[];
    if (!Array.isArray(parsed)) return [];
    const cutoffMs = Date.parse(`${todayKey}T12:00:00Z`) - 7 * 86400 * 1000;
    return parsed.filter(
      (e) =>
        e &&
        typeof e.date === 'string' &&
        (e.split === 'upper' || e.split === 'legs' || e.split === 'core') &&
        Date.parse(`${e.date}T12:00:00Z`) >= cutoffMs
    );
  } catch {
    return [];
  }
}

function saveSplitLog(userKey: string, entries: LocalSplitEntry[]) {
  try {
    localStorage.setItem(`racekit_strength_split_log_${userKey}`, JSON.stringify(entries));
  } catch {
    // ignore storage errors
  }
}

function loadEquipment(userKey: string): EquipmentState {
  try {
    const raw = localStorage.getItem(`racekit_strength_equipment_${userKey}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<EquipmentState>;
      return {
        tags: Array.isArray(parsed.tags)
          ? parsed.tags.map(String).filter(Boolean)
          : [...DEFAULT_EQUIPMENT_TAGS],
        notes: typeof parsed.notes === 'string' ? parsed.notes : '',
      };
    }
    const profileRaw = localStorage.getItem('racekit_runner_profile');
    if (profileRaw) {
      const profile = JSON.parse(profileRaw) as { equipment?: string[]; equipment_notes?: string };
      if (Array.isArray(profile.equipment) && profile.equipment.length > 0) {
        return {
          tags: profile.equipment.map(String).filter(Boolean),
          notes: typeof profile.equipment_notes === 'string' ? profile.equipment_notes : '',
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return { tags: [...DEFAULT_EQUIPMENT_TAGS], notes: '' };
}

function saveEquipment(userKey: string, state: EquipmentState) {
  try {
    localStorage.setItem(`racekit_strength_equipment_${userKey}`, JSON.stringify(state));
    const profileRaw = localStorage.getItem('racekit_runner_profile');
    if (profileRaw) {
      const profile = JSON.parse(profileRaw) as Record<string, unknown>;
      localStorage.setItem(
        'racekit_runner_profile',
        JSON.stringify({
          ...profile,
          equipment: state.tags,
          equipment_notes: state.notes,
        })
      );
    }
  } catch {
    // ignore storage errors
  }
}

export function StrengthDayView({
  activities,
  strengthActivities,
  strengthHistory,
  health,
  userKey,
  onNotify,
}: StrengthDayViewProps) {
  const todayKey = new Date().toISOString().slice(0, 10);
  const sessionStorageKey = `racekit_strength_session_${userKey}_${todayKey}`;

  const [equipment, setEquipment] = useState<EquipmentState>(() => loadEquipment(userKey));
  const [equipmentInput, setEquipmentInput] = useState('');
  const [session, setSession] = useState<GeneratedStrengthSession | null>(() => {
    try {
      const raw = localStorage.getItem(sessionStorageKey);
      return raw ? (JSON.parse(raw) as GeneratedStrengthSession) : null;
    } catch {
      return null;
    }
  });
  const [checkedSets, setCheckedSets] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(`${sessionStorageKey}_checks`);
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  const [focusMode, setFocusMode] = useState<FocusMode>('auto');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    setEquipment(loadEquipment(userKey));
  }, [userKey]);

  const persistEquipment = (next: EquipmentState) => {
    setEquipment(next);
    saveEquipment(userKey, next);
  };

  useEffect(() => {
    try {
      if (session) localStorage.setItem(sessionStorageKey, JSON.stringify(session));
    } catch {
      // ignore
    }
  }, [session, sessionStorageKey]);

  useEffect(() => {
    try {
      localStorage.setItem(`${sessionStorageKey}_checks`, JSON.stringify(checkedSets));
    } catch {
      // ignore
    }
  }, [checkedSets, sessionStorageKey]);

  const loadContext = useMemo(() => computeRunningLoadContext(activities), [activities]);

  const handleAddEquipment = (raw: string) => {
    const items = raw
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;
    const lower = new Set(equipment.tags.map((t) => t.toLowerCase()));
    const added = items.filter((item) => {
      if (lower.has(item.toLowerCase())) return false;
      lower.add(item.toLowerCase());
      return true;
    });
    if (added.length > 0) {
      persistEquipment({ ...equipment, tags: [...equipment.tags, ...added] });
    }
    setEquipmentInput('');
  };

  const handleRemoveTag = (tag: string) => {
    const next = equipment.tags.filter((t) => t !== tag);
    persistEquipment({ ...equipment, tags: next.length > 0 ? next : ['Bodyweight'] });
  };

  const handleGenerate = async (selectedFocus: FocusMode = focusMode) => {
    setFocusMode(selectedFocus);
    setLoading(true);
    setError(null);
    try {
      const recentSessions = strengthActivities.slice(0, 5).map((act) => ({
        date: act.date,
        name: act.name,
        exercises: Array.from(new Set(act.sets.map((s) => s.exercise).filter(Boolean))),
      }));
      const excludeExercises = session
        ? Array.from(new Set(session.exercises.map((ex) => ex.name).filter(Boolean)))
        : [];

      const cutoffMs = Date.parse(`${todayKey}T12:00:00Z`) - 7 * 86400 * 1000;
      const counts = { upper: 0, legs: 0, core: 0 };
      const garminDates = new Set<string>();
      for (const act of strengthActivities) {
        const ms = Date.parse(`${act.date}T12:00:00Z`);
        if (!Number.isFinite(ms) || ms < cutoffMs) continue;
        garminDates.add(act.date);
        const exNames = act.sets.map((s) => s.exercise).filter(Boolean);
        counts[classifySplitBucket(act.name, exNames)] += 1;
      }
      const localLog = loadSplitLog(userKey, todayKey);
      for (const entry of localLog) {
        if (garminDates.has(entry.date)) continue;
        counts[entry.split] += 1;
      }
      const lastDisplayedSplit = session
        ? classifySplitBucket(
            session.focus,
            session.exercises.map((ex) => ex.name)
          )
        : null;

      const res = await fetch('/api/strength/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          equipment: equipment.tags,
          equipment_notes: equipment.notes,
          strength_history: strengthHistory,
          recent_sessions: recentSessions,
          today_run: loadContext.today_run,
          load_7d: {
            miles: loadContext.weekly_run_miles_7d,
            minutes: loadContext.weekly_run_minutes_7d,
            hard_days: loadContext.hard_days_7d,
          },
          readiness: health
            ? {
                score: health.readiness?.score ?? null,
                level: health.readiness?.level ?? null,
                acwr_ratio: health.acwr_ratio ?? null,
                acwr_status: health.acwr_status ?? null,
              }
            : null,
          focus_mode: selectedFocus,
          exclude_exercises: excludeExercises,
          weekly_split_counts: counts,
          last_displayed_split: lastDisplayedSplit,
        }),
      });

      const data = (await res.json()) as GeneratedStrengthSession & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Generation failed (HTTP ${res.status})`);
      }

      const generatedSplit = classifySplitBucket(
        data.focus,
        (data.exercises ?? []).map((ex) => ex.name)
      );
      const nextLog = [
        ...localLog.filter((e) => e.date !== todayKey),
        { date: todayKey, split: generatedSplit, focus: data.focus, source: 'generated' as const },
      ];
      saveSplitLog(userKey, nextLog);

      setSession({ ...data, generated_at: new Date().toISOString() });
      setCheckedSets({});
      onNotify?.(`Generated ${data.focus}`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to generate strength session';
      setError(msg);
      onNotify?.(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  const toggleSet = (exIdx: number, setIdx: number) => {
    const key = `${exIdx}-${setIdx}`;
    setCheckedSets((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const totalSets = session ? session.exercises.reduce((acc, ex) => acc + ex.sets, 0) : 0;
  const doneSets = session
    ? session.exercises.reduce(
        (acc, ex, exIdx) =>
          acc +
          Array.from({ length: ex.sets }).filter((_, setIdx) => checkedSets[`${exIdx}-${setIdx}`])
            .length,
        0
      )
    : 0;

  return (
    <div className="space-y-8 rk-fade-in">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-2xl font-medium tracking-tight text-[#ededed]">
            Daily strength
          </h1>
          <span className="font-mono text-xs tabular-nums text-[#85858b]">
            Post-practice session
          </span>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void handleGenerate(focusMode)}
          className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#ededed] px-4 py-2 text-xs font-medium text-[#0f0f10] transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.5} />
          ) : (
            <Sparkles className="h-4 w-4" strokeWidth={1.5} />
          )}
          {loading ? 'Generating...' : session ? 'Regenerate' : 'Generate session'}
        </button>
      </header>

      {/* Horizontal Context Strip */}
      <section
        aria-label="Practice load and recovery context"
        className="flex flex-wrap items-center gap-y-3 border-b border-white/[0.08] pb-4"
      >
        <div className="pr-6">
          <div className="text-[11px] text-[#85858b]">Today&apos;s Run</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#ededed]">
            {loadContext.today_run
              ? `${loadContext.today_run.distance_mi} mi · ${loadContext.today_run.intensity}`
              : 'Rest / none synced'}
          </div>
        </div>

        <div className="border-l border-white/[0.08] px-6">
          <div className="text-[11px] text-[#85858b]">7-Day Load</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#ededed]">
            {loadContext.weekly_run_miles_7d.toFixed(1)} mi · {loadContext.hard_days_7d} hard
          </div>
        </div>

        <div className="border-l border-white/[0.08] px-6">
          <div className="text-[11px] text-[#85858b]">Readiness / ACWR</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#ededed]">
            {health?.readiness?.score != null ? health.readiness.score : '—'}
            {' / '}
            {health?.acwr_ratio != null ? health.acwr_ratio.toFixed(2) : '—'}
          </div>
        </div>

        <div className="border-l border-white/[0.08] pl-6">
          <div className="text-[11px] text-[#85858b]">Garmin Lifts</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#ededed]">
            {strengthActivities.length} recent
          </div>
        </div>
      </section>

      {/* Equipment Memory */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-medium text-[#ededed]">My Equipment / Materials</h2>
          <span className="text-xs text-[#85858b]">Saved to profile</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {equipment.tags.map((tag) => (
            <button
              key={tag}
              type="button"
              aria-pressed="true"
              aria-label={`Remove ${tag}`}
              onClick={() => handleRemoveTag(tag)}
              className="rk-focus inline-flex items-center gap-1.5 rounded-md border border-[#FF5A36]/55 bg-[#FF5A36]/14 px-2.5 py-1 text-xs font-medium text-[#ededed] transition-colors hover:border-[#FF5A36]/80 hover:bg-[#FF5A36]/20"
            >
              <span>{tag}</span>
              <X className="h-3.5 w-3.5 text-[#FF5A36]" strokeWidth={1.75} />
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-2">
          {QUICK_EQUIPMENT_PRESETS.filter(
            (p) => !equipment.tags.some((t) => t.toLowerCase() === p.toLowerCase())
          ).map((preset) => (
            <button
              key={preset}
              type="button"
              aria-pressed="false"
              onClick={() => handleAddEquipment(preset)}
              className="rk-focus inline-flex items-center gap-1 rounded-md border border-dashed border-white/[0.12] bg-transparent px-2.5 py-1 text-xs text-[#85858b] transition-colors hover:border-white/[0.25] hover:text-[#ededed]"
            >
              <Plus className="h-3 w-3" strokeWidth={1.5} />
              {preset}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleAddEquipment(equipmentInput);
            }}
            className="flex gap-2"
          >
            <input
              type="text"
              value={equipmentInput}
              onChange={(e) => setEquipmentInput(e.target.value)}
              placeholder="Add gear (e.g. dumbbells to 50 lbs, bands)"
              className="rk-focus flex-1 rounded-lg border border-white/[0.08] bg-[#0f0f10] px-3 py-2 text-xs text-[#ededed] placeholder:text-[#85858b]"
            />
            <button
              type="submit"
              className="rk-focus rounded-lg border border-white/[0.08] bg-[#141415] px-3 py-2 text-xs font-medium text-[#ededed] hover:bg-[#19191b]"
            >
              Add
            </button>
          </form>

          <input
            type="text"
            value={equipment.notes}
            onChange={(e) => persistEquipment({ ...equipment, notes: e.target.value })}
            placeholder="Optional details (e.g. adjustable DBs 5–50 lbs, gym rack)"
            aria-label="Equipment details"
            className="rk-focus rounded-lg border border-white/[0.08] bg-[#0f0f10] px-3 py-2 text-xs text-[#ededed] placeholder:text-[#85858b]"
          />
        </div>
      </section>

      {/* Split Focus Pills */}
      <section aria-label="Strength session focus" className="flex flex-wrap items-center gap-2 border-t border-white/[0.08] pt-5">
        <span className="mr-1 text-xs text-[#85858b]">Focus:</span>
        {FOCUS_PILLS.map((pill) => {
          const active = focusMode === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              disabled={loading}
              aria-pressed={active}
              onClick={() => void handleGenerate(pill.id)}
              className={`rk-focus rounded-full border px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                active
                  ? 'border-[#FF5A36]/60 bg-[#FF5A36]/12 text-[#ededed]'
                  : 'border-white/[0.08] bg-[#141415] text-[#a1a1a6] hover:border-white/[0.2] hover:text-[#ededed]'
              }`}
            >
              {pill.label}
            </button>
          );
        })}
      </section>

      {error && (
        <div className="rounded-lg border border-[#e5484d]/30 bg-[#141415] px-4 py-3 text-xs text-[#e5484d]">
          {error}
        </div>
      )}

      {/* Active Generated Session */}
      {session ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <h2 className="text-lg font-medium text-[#ededed]">{session.focus}</h2>
              <p className="mt-1 text-xs text-[#a1a1a6]">{session.rationale}</p>
            </div>
            <div className="font-mono text-xs tabular-nums text-[#85858b]">
              {doneSets}/{totalSets} sets · ~{session.estimated_minutes} min
              {session.provider ? ` · ${session.provider}` : ''}
            </div>
          </div>

          <div className="overflow-x-auto border-y border-white/[0.08]">
            <table className="w-full min-w-[540px] border-collapse text-left">
              <thead>
                <tr className="border-b border-white/[0.08] text-xs text-[#85858b]">
                  <th scope="col" className="py-2.5 pr-4 font-normal">Exercise</th>
                  <th scope="col" className="py-2.5 px-3 text-right font-normal">Target</th>
                  <th scope="col" className="py-2.5 px-3 text-right font-normal">Load</th>
                  <th scope="col" className="py-2.5 px-3 text-right font-normal">Rest</th>
                  <th scope="col" className="py-2.5 pl-4 text-right font-normal">Sets</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {session.exercises.map((ex, exIdx) => (
                  <tr key={`${ex.name}-${exIdx}`}>
                    <td className="py-3.5 pr-4 text-sm font-medium text-[#ededed]">
                      {ex.name}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums text-[#a1a1a6] whitespace-nowrap">
                      {ex.sets} × {ex.repsOrDuration}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs font-medium tabular-nums text-[#ededed] whitespace-nowrap">
                      {ex.targetWeightLbs > 0 ? `${ex.targetWeightLbs} lb` : 'BW'}
                    </td>
                    <td className="py-3.5 px-3 text-right font-mono text-xs tabular-nums text-[#85858b] whitespace-nowrap">
                      {ex.restSec}s
                    </td>
                    <td className="py-3.5 pl-4">
                      <div className="flex items-center justify-end gap-1.5">
                        {Array.from({ length: ex.sets }).map((_, setIdx) => {
                          const checked = Boolean(checkedSets[`${exIdx}-${setIdx}`]);
                          return (
                            <button
                              key={setIdx}
                              type="button"
                              aria-label={`${ex.name} set ${setIdx + 1}`}
                              aria-pressed={checked}
                              onClick={() => toggleSet(exIdx, setIdx)}
                              className={`rk-focus flex h-6 w-6 items-center justify-center rounded-md border transition-colors ${
                                checked
                                  ? 'border-[#FF5A36] bg-[#FF5A36] text-[#0f0f10]'
                                  : 'border-white/[0.15] bg-[#0f0f10] text-transparent hover:border-white/[0.35]'
                              }`}
                            >
                              <Check className="h-3.5 w-3.5" strokeWidth={2} />
                            </button>
                          );
                        })}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section className="flex items-center gap-3 border-y border-white/[0.08] py-8 text-xs text-[#85858b]">
          <Dumbbell className="h-4 w-4 text-[#FF5A36]" strokeWidth={1.5} />
          <span>
            Save your available equipment above and generate today&apos;s post-practice session.
          </span>
        </section>
      )}

      {/* Collapsible Garmin Strength History */}
      {strengthHistory.length > 0 && (
        <section className="border-t border-white/[0.08] pt-3">
          <button
            type="button"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((v) => !v)}
            className="rk-focus flex w-full items-center justify-between py-2 text-left"
          >
            <span className="text-xs font-medium text-[#ededed]">
              Garmin Strength History ({strengthHistory.length})
            </span>
            {showHistory ? (
              <ChevronUp className="h-4 w-4 text-[#85858b]" strokeWidth={1.5} />
            ) : (
              <ChevronDown className="h-4 w-4 text-[#85858b]" strokeWidth={1.5} />
            )}
          </button>

          {showHistory && (
            <div className="mt-2 overflow-x-auto pb-2">
              <table className="w-full min-w-[420px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-white/[0.08] text-[#85858b]">
                    <th scope="col" className="pb-2 pr-4 font-normal">Exercise</th>
                    <th scope="col" className="pb-2 px-3 text-right font-normal">Last</th>
                    <th scope="col" className="pb-2 px-3 text-right font-normal">Best</th>
                    <th scope="col" className="pb-2 px-3 text-right font-normal">Reps</th>
                    <th scope="col" className="pb-2 pl-3 text-right font-normal">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/[0.06]">
                  {strengthHistory.map((h) => (
                    <tr key={h.exercise}>
                      <td className="py-2 pr-4 font-medium text-[#ededed]">{h.exercise}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[#a1a1a6]">
                        {h.last_weight_lbs > 0 ? `${h.last_weight_lbs} lb` : 'BW'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[#ededed]">
                        {h.best_weight_lbs > 0 ? `${h.best_weight_lbs} lb` : 'BW'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[#85858b]">
                        {h.last_reps ?? '—'}
                      </td>
                      <td className="py-2 pl-3 text-right font-mono tabular-nums text-[#85858b]">
                        {h.last_date}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
