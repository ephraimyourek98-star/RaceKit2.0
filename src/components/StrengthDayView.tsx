import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Dumbbell,
  Loader2,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import type { ExerciseHistorySummary, StrengthActivitySummary } from '../lib/watchData';
import {
  analyzeTodayPractice,
  classifySplitBucket,
  getLocalDateKey,
  type SplitBucket,
} from '../lib/strengthPrescription';
import type { HealthSnapshot, WatchActivity } from '../lib/types';

export interface StrengthExercise {
  name: string;
  sets: number;
  repsOrDuration: string;
  targetWeightLbs: number;
  restSec: number;
  cue?: string;
}

export interface GeneratedStrengthSession {
  focus: string;
  rationale: string;
  estimated_minutes: number;
  effort_label?: string;
  exercises: StrengthExercise[];
  provider?: string;
  model?: string;
  generated_at?: string;
  context_fingerprint?: string;
}

interface EquipmentState {
  tags: string[];
  notes: string;
}

interface LocalSplitEntry {
  date: string;
  split: SplitBucket;
  focus: string;
  source: 'generated';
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
        tags:
          Array.isArray(parsed.tags) && parsed.tags.length > 0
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
  const todayKey = getLocalDateKey();
  const sessionStorageKey = `racekit_strength_session_${userKey}_${todayKey}`;

  const [equipment, setEquipment] = useState<EquipmentState>(() => loadEquipment(userKey));
  const [draftEquipment, setDraftEquipment] = useState<EquipmentState>(() => loadEquipment(userKey));
  const [editingGear, setEditingGear] = useState(false);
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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  const reqSeqRef = useRef(0);
  const inFlightFingerprintRef = useRef<string | null>(null);

  useEffect(() => {
    const loaded = loadEquipment(userKey);
    setEquipment(loaded);
    setDraftEquipment(loaded);
  }, [userKey]);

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

  const practice = useMemo(
    () => analyzeTodayPractice(activities, strengthActivities, todayKey),
    [activities, strengthActivities, todayKey]
  );

  const weeklyCounts = useMemo(() => {
    const cutoffMs = Date.parse(`${todayKey}T12:00:00Z`) - 7 * 86400 * 1000;
    const counts = { upper: 0, legs: 0, core: 0 };
    const garminDates = new Set<string>();
    for (const act of strengthActivities) {
      const dateStr = String(act.date ?? '').slice(0, 10);
      const ms = Date.parse(`${dateStr}T12:00:00Z`);
      if (!Number.isFinite(ms) || ms < cutoffMs) continue;
      garminDates.add(dateStr);
      const exNames = act.sets.map((s) => s.exercise).filter(Boolean);
      counts[classifySplitBucket(act.name, exNames)] += 1;
    }
    const localLog = loadSplitLog(userKey, todayKey);
    for (const entry of localLog) {
      if (entry.date === todayKey || garminDates.has(entry.date)) continue;
      counts[entry.split] += 1;
    }
    return counts;
  }, [strengthActivities, todayKey, userKey]);

  const contextFingerprint = useMemo(() => {
    const gearKey = [...equipment.tags]
      .map((t) => t.trim().toLowerCase())
      .sort()
      .join(',');
    const notesKey = equipment.notes.trim().toLowerCase();
    return [
      'v2',
      todayKey,
      practice.practice_tier,
      practice.run_count,
      practice.total_distance_mi.toFixed(1),
      practice.already_lifted_today ? 'lifted' : 'nolift',
      gearKey,
      notesKey,
    ].join('|');
  }, [equipment, practice, todayKey]);

  const prescribeTodaySession = useCallback(
    async (targetFingerprint: string) => {
      const seq = ++reqSeqRef.current;
      inFlightFingerprintRef.current = targetFingerprint;
      setLoading(true);
      setError(null);
      try {
        const recentSessions = strengthActivities.slice(0, 5).map((act) => ({
          date: act.date,
          name: act.name,
          exercises: Array.from(new Set(act.sets.map((s) => s.exercise).filter(Boolean))),
        }));

        const res = await fetch('/api/strength/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            equipment: equipment.tags,
            equipment_notes: equipment.notes,
            strength_history: strengthHistory,
            recent_sessions: recentSessions,
            today_run: practice.today_run,
            today_practice: practice,
            load_7d: {
              miles: practice.weekly_run_miles_7d,
              minutes: practice.weekly_run_minutes_7d,
              hard_days: practice.hard_days_7d,
            },
            readiness: health
              ? {
                  score: health.readiness?.score ?? null,
                  level: health.readiness?.level ?? null,
                  acwr_ratio: health.acwr_ratio ?? null,
                  acwr_status: health.acwr_status ?? null,
                }
              : null,
            focus_mode: 'auto',
            weekly_split_counts: weeklyCounts,
          }),
        });

        const data = (await res.json()) as GeneratedStrengthSession & { error?: string };
        if (seq !== reqSeqRef.current) return;

        if (!res.ok) {
          throw new Error(data.error || `Unable to build today’s lift (HTTP ${res.status})`);
        }

        const localLog = loadSplitLog(userKey, todayKey);
        const generatedSplit = classifySplitBucket(
          data.focus,
          (data.exercises ?? []).map((ex) => ex.name)
        );
        const nextLog = [
          ...localLog.filter((e) => e.date !== todayKey),
          { date: todayKey, split: generatedSplit, focus: data.focus, source: 'generated' as const },
        ];
        saveSplitLog(userKey, nextLog);

        setSession({
          ...data,
          effort_label: data.effort_label ?? practice.target_effort_label,
          generated_at: new Date().toISOString(),
          context_fingerprint: targetFingerprint,
        });
        setCheckedSets({});
      } catch (err) {
        if (seq !== reqSeqRef.current) return;
        const msg = err instanceof Error ? err.message : 'Unable to build today’s lift';
        setError(msg);
        onNotify?.(msg, 'error');
      } finally {
        if (seq === reqSeqRef.current) {
          inFlightFingerprintRef.current = null;
          setLoading(false);
        }
      }
    },
    [equipment, health, onNotify, practice, strengthActivities, strengthHistory, todayKey, userKey, weeklyCounts]
  );

  // Automatically prescribe today's exact lift on load and whenever today's synced practice or saved gear changes
  useEffect(() => {
    if (session?.context_fingerprint === contextFingerprint) return;
    if (inFlightFingerprintRef.current === contextFingerprint) return;
    const timer = window.setTimeout(() => {
      void prescribeTodaySession(contextFingerprint);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [contextFingerprint, prescribeTodaySession, session?.context_fingerprint]);

  const handleAddDraftEquipment = (raw: string) => {
    const items = raw
      .split(/[,\n;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (items.length === 0) return;
    const lower = new Set(draftEquipment.tags.map((t) => t.toLowerCase()));
    const added = items.filter((item) => {
      if (lower.has(item.toLowerCase())) return false;
      lower.add(item.toLowerCase());
      return true;
    });
    if (added.length > 0) {
      setDraftEquipment({ ...draftEquipment, tags: [...draftEquipment.tags, ...added] });
    }
    setEquipmentInput('');
  };

  const handleRemoveDraftTag = (tag: string) => {
    const next = draftEquipment.tags.filter((t) => t !== tag);
    setDraftEquipment({ ...draftEquipment, tags: next.length > 0 ? next : ['Bodyweight'] });
  };

  const handleSaveEquipment = () => {
    const cleaned: EquipmentState = {
      tags: draftEquipment.tags.length > 0 ? draftEquipment.tags : ['Bodyweight'],
      notes: draftEquipment.notes.trim(),
    };
    setEquipment(cleaned);
    setDraftEquipment(cleaned);
    saveEquipment(userKey, cleaned);
    setEditingGear(false);
    onNotify?.('Equipment updated for today’s lift', 'success');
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
    <div className="space-y-7 rk-fade-in">
      {/* Header — zero choice, zero regenerate */}
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-2xl font-medium tracking-tight text-[#ededed]">
            Today&apos;s lift
          </h1>
          <span className="font-mono text-xs tabular-nums text-[#85858b]">
            Built from today&apos;s practice · {todayKey}
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            if (!editingGear) setDraftEquipment(equipment);
            setEditingGear((v) => !v);
          }}
          className="rk-focus inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-[#141415] px-3 py-1.5 text-xs font-medium text-[#a1a1a6] transition-colors hover:border-white/[0.2] hover:text-[#ededed]"
        >
          <span>{editingGear ? 'Close gear' : `Gear (${equipment.tags.length})`}</span>
          {editingGear ? (
            <ChevronUp className="h-3.5 w-3.5" strokeWidth={1.5} />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.5} />
          )}
        </button>
      </header>

      {/* Practice-to-Lift Telemetry Strip */}
      <section
        aria-label="Practice load and prescription context"
        className="flex flex-wrap items-center gap-y-3 border-b border-white/[0.08] pb-4"
      >
        <div className="pr-6">
          <div className="text-[11px] text-[#85858b]">Today&apos;s Practice</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#ededed]">
            {practice.summary_label}
          </div>
        </div>

        <div className="border-l border-white/[0.08] px-6">
          <div className="text-[11px] text-[#85858b]">Target Effort</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#ededed]">
            {practice.target_duration_label} · {practice.target_effort_label}
          </div>
        </div>

        <div className="border-l border-white/[0.08] px-6">
          <div className="text-[11px] text-[#85858b]">7-Day Balance</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#ededed]">
            {practice.weekly_run_miles_7d.toFixed(1)} mi · {weeklyCounts.upper}U / {weeklyCounts.legs}L lifts
          </div>
        </div>

        <div className="border-l border-white/[0.08] pl-6">
          <div className="text-[11px] text-[#85858b]">Readiness / ACWR</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#ededed]">
            {health?.readiness?.score != null ? health.readiness.score : '—'}
            {' / '}
            {health?.acwr_ratio != null ? health.acwr_ratio.toFixed(2) : '—'}
          </div>
        </div>
      </section>

      {/* Collapsible Equipment Editor */}
      {editingGear && (
        <section className="space-y-3 rounded-xl border border-white/[0.08] bg-[#141415] p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium text-[#ededed]">Available Equipment</h2>
            <span className="text-xs text-[#85858b]">
              Saved to profile — updating automatically refreshes today&apos;s lift
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {draftEquipment.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                aria-pressed="true"
                aria-label={`Remove ${tag}`}
                onClick={() => handleRemoveDraftTag(tag)}
                className="rk-focus inline-flex items-center gap-1.5 rounded-md border border-[#FF5A36]/55 bg-[#FF5A36]/14 px-2.5 py-1 text-xs font-medium text-[#ededed] transition-colors hover:border-[#FF5A36]/80 hover:bg-[#FF5A36]/20"
              >
                <span>{tag}</span>
                <X className="h-3.5 w-3.5 text-[#FF5A36]" strokeWidth={1.75} />
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            {QUICK_EQUIPMENT_PRESETS.filter(
              (p) => !draftEquipment.tags.some((t) => t.toLowerCase() === p.toLowerCase())
            ).map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed="false"
                onClick={() => handleAddDraftEquipment(preset)}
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
                handleAddDraftEquipment(equipmentInput);
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={equipmentInput}
                onChange={(e) => setEquipmentInput(e.target.value)}
                placeholder="Add gear (e.g. dumbbells up to 35 lbs)"
                className="rk-focus flex-1 rounded-lg border border-white/[0.08] bg-[#0f0f10] px-3 py-2 text-xs text-[#ededed] placeholder:text-[#85858b]"
              />
              <button
                type="submit"
                className="rk-focus rounded-lg border border-white/[0.08] bg-[#19191b] px-3 py-2 text-xs font-medium text-[#ededed] hover:bg-[#232325]"
              >
                Add
              </button>
            </form>

            <input
              type="text"
              value={draftEquipment.notes}
              onChange={(e) => setDraftEquipment({ ...draftEquipment, notes: e.target.value })}
              placeholder="Optional weights/details (e.g. pairs 10–35 lb)"
              aria-label="Equipment details"
              className="rk-focus rounded-lg border border-white/[0.08] bg-[#0f0f10] px-3 py-2 text-xs text-[#ededed] placeholder:text-[#85858b]"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setDraftEquipment(equipment);
                setEditingGear(false);
              }}
              className="rk-focus rounded-lg border border-white/[0.08] px-3 py-1.5 text-xs text-[#a1a1a6] hover:text-[#ededed]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveEquipment}
              className="rk-focus rounded-lg bg-[#ededed] px-4 py-1.5 text-xs font-medium text-[#0f0f10] hover:opacity-90"
            >
              Save gear
            </button>
          </div>
        </section>
      )}

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e5484d]/30 bg-[#141415] px-4 py-3 text-xs text-[#e5484d]">
          <span>{error}</span>
          <button
            type="button"
            disabled={loading}
            onClick={() => void prescribeTodaySession(contextFingerprint)}
            className="rk-focus inline-flex items-center gap-1.5 rounded-md border border-[#e5484d]/40 px-2.5 py-1 text-xs font-medium text-[#ededed] hover:bg-[#e5484d]/15 disabled:opacity-50"
          >
            <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
            Try again
          </button>
        </div>
      )}

      {/* Active Prescribed Session */}
      {loading && !session ? (
        <section className="flex items-center gap-3 border-y border-white/[0.08] py-10 text-xs text-[#a1a1a6]">
          <Loader2 className="h-4 w-4 animate-spin text-[#FF5A36]" strokeWidth={1.5} />
          <span>Prescribing today&apos;s lift from your practice load...</span>
        </section>
      ) : session ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-lg font-medium text-[#ededed]">{session.focus}</h2>
                {loading && (
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#FF5A36]">
                    <Loader2 className="h-3 w-3 animate-spin" strokeWidth={1.75} />
                    Updating for latest practice
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-[#a1a1a6]">{session.rationale}</p>
            </div>
            <div className="font-mono text-xs tabular-nums text-[#85858b]">
              {doneSets}/{totalSets} sets · ~{session.estimated_minutes} min
              {session.effort_label ? ` · ${session.effort_label}` : ''}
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
                    <td className="py-3.5 pr-4">
                      <div className="text-sm font-medium text-[#ededed]">{ex.name}</div>
                      {ex.cue && (
                        <div className="mt-0.5 font-mono text-[11px] text-[#85858b]">{ex.cue}</div>
                      )}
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
          <span>Waiting for today&apos;s prescribed session...</span>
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
