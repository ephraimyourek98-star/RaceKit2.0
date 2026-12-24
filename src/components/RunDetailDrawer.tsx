import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Compass,
  Loader2,
  MessageSquareText,
  Send,
  TrendingUp,
  X,
} from 'lucide-react';
import { formatTime } from '../lib/predictionEngine';
import {
  analyzeRun,
  formatTrackMeters,
  formatTrainingEffectLabel,
  isTrackWorkoutActivity,
} from '../lib/runAnalysis';
import { applyWorkoutOverride, refineActivityDetailIntervals, type SplitRole } from '../lib/intervalDetection';
import type { NormalizedActivityDetail } from '../lib/watchData';
import type { HealthSnapshot, TrainingZones, WatchActivity } from '../lib/types';
import { ActivityRouteMap, ActivityTelemetryCharts } from './TelemetryCharts';

interface RunDetailDrawerProps {
  activity: WatchActivity | null;
  allActivities: WatchActivity[];
  health: HealthSnapshot | null;
  zones?: TrainingZones | null;
  unitSystem: 'us' | 'metric';
  onClose: () => void;
  onSelectActivity: (activity: WatchActivity) => void;
  onAskCoach: (prompt: string) => void;
}

const ZONE_META = [
  { z: 1, name: 'Z1', desc: 'Recovery', color: '#94A3B8' },
  { z: 2, name: 'Z2', desc: 'Aerobic', color: '#22C55E' },
  { z: 3, name: 'Z3', desc: 'Tempo', color: '#1A9FFF' },
  { z: 4, name: 'Z4', desc: 'Threshold', color: '#F59E0B' },
  { z: 5, name: 'Z5', desc: 'VO2 max', color: '#EF4444' },
];

function fmtDurShort(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return '—';
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${m}:${String(r).padStart(2, '0')}`;
}

/** Format seconds-per-mile cleanly as M:SS/mi. */
function fmtPaceMi(secPerMi: number | null | undefined): string {
  if (secPerMi == null || !Number.isFinite(secPerMi) || secPerMi <= 0) return '—';
  let m = Math.floor(secPerMi / 60);
  let s = Math.round(secPerMi % 60);
  if (s === 60) {
    m += 1;
    s = 0;
  }
  return `${m}:${String(s).padStart(2, '0')}/mi`;
}

function speedToPaceMiFmt(mps: number | null | undefined): string | null {
  if (mps == null || !Number.isFinite(mps) || mps <= 0.5) return null;
  return fmtPaceMi(1609.344 / mps);
}

function teBadgeClasses(raw: string | null | undefined): string {
  const k = String(raw ?? '').toUpperCase();
  if (/ANAEROBIC|SPRINT|SPEED/.test(k)) {
    return 'border-[#C084FC]/40 bg-[#C084FC]/15 text-[#E9D5FF]';
  }
  if (/VO2|OVERREACHING/.test(k)) {
    return 'border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]';
  }
  if (/THRESHOLD|TEMPO/.test(k)) {
    return 'border-[#F59E0B]/40 bg-[#F59E0B]/15 text-[#FDE68A]';
  }
  if (/AEROBIC|BASE|RECOVERY/.test(k)) {
    return 'border-[#1A9FFF]/40 bg-[#1A9FFF]/15 text-[#BAE6FD]';
  }
  return 'border-white/[0.14] bg-[#222C3D] text-[#CBD5E1]';
}

function normalizeCoachMarkdown(md: string): string {
  // Ensure a blank line before markdown tables so GFM parses them reliably
  return md
    .replace(/([^\n])\n(\|[^\n]+\|\s*\n\|\s*:?-{2,})/g, '$1\n\n$2')
    .trim();
}

function CoachMarkdown({ content }: { content: string }) {
  return (
    <div className="space-y-2.5 text-[12.5px] leading-relaxed text-[#CBD5E1]">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h4 className="pt-1 text-sm font-semibold tracking-tight text-[#F8FAFC]">{children}</h4>
          ),
          h2: ({ children }) => (
            <h4 className="pt-1.5 text-[13px] font-semibold tracking-tight text-[#F8FAFC]">{children}</h4>
          ),
          h3: ({ children }) => (
            <h5 className="pt-1 text-xs font-semibold uppercase tracking-wide text-[#94A3B8]">{children}</h5>
          ),
          p: ({ children }) => <p className="leading-relaxed text-[#CBD5E1]">{children}</p>,
          strong: ({ children }) => <strong className="font-semibold text-[#F8FAFC]">{children}</strong>,
          ul: ({ children }) => (
            <ul className="list-disc space-y-1.5 pl-4 text-[#CBD5E1] marker:text-[#1A9FFF]">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1.5 pl-4 text-[#CBD5E1] marker:text-[#1A9FFF]">{children}</ol>
          ),
          li: ({ children }) => <li className="pl-0.5 leading-relaxed">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="rounded-r-lg border-l-2 border-[#1A9FFF] bg-[#1A9FFF]/[0.07] py-1.5 pl-3 pr-2.5 text-[#E2E8F0]">
              {children}
            </blockquote>
          ),
          code: ({ children }) => (
            <code className="rounded bg-white/[0.09] px-1.5 py-0.5 font-mono text-[11px] text-[#7DD3FC]">
              {children}
            </code>
          ),
          hr: () => <hr className="my-2 border-white/[0.1]" />,
          table: ({ children }) => (
            <div className="my-2 overflow-x-auto rounded-lg border border-white/[0.11] bg-[#0B0F17]/90">
              <table className="w-full border-collapse text-left text-[11px] tabular-nums">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="border-b border-white/[0.11] bg-[#18202E] text-[10.5px] uppercase tracking-wide text-[#94A3B8]">
              {children}
            </thead>
          ),
          tbody: ({ children }) => <tbody className="divide-y divide-white/[0.07]">{children}</tbody>,
          tr: ({ children }) => <tr className="transition-colors hover:bg-white/[0.03]">{children}</tr>,
          th: ({ children }) => <th className="whitespace-nowrap px-2.5 py-2 font-semibold">{children}</th>,
          td: ({ children }) => <td className="px-2.5 py-1.5 align-top text-[#CBD5E1]">{children}</td>,
        }}
      >
        {normalizeCoachMarkdown(content)}
      </ReactMarkdown>
    </div>
  );
}

function StatCard({
  title,
  rows,
}: {
  title: string;
  rows: Array<{ label: string; value: string | null | undefined }>;
}) {
  const visible = rows.filter(
    (r): r is { label: string; value: string } =>
      typeof r.value === 'string' && r.value.trim().length > 0 && r.value.trim() !== '—'
  );
  if (visible.length === 0) return null;
  return (
    <div className="rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
      <h3 className="mb-1 text-xs font-semibold text-[#F8FAFC]">{title}</h3>
      <div className="divide-y divide-white/[0.08]">
        {visible.map((r) => (
          <div key={r.label} className="flex items-baseline justify-between gap-4 py-2 text-xs">
            <span className="text-[#94A3B8]">{r.label}</span>
            <span className="font-medium tabular-nums text-[#F8FAFC] text-right whitespace-nowrap">
              {r.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const WORKOUT_OVERRIDES_STORAGE_KEY = 'racekit_workout_overrides_v1';

interface SavedWorkoutOverride {
  note?: string;
  roles?: Record<number, SplitRole>;
}

function loadWorkoutOverrides(): Record<string, SavedWorkoutOverride> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(WORKOUT_OVERRIDES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, SavedWorkoutOverride>) : {};
  } catch {
    return {};
  }
}

function saveWorkoutOverrideForActivity(activityId: string, entry: SavedWorkoutOverride | null): void {
  if (typeof window === 'undefined') return;
  try {
    const map = loadWorkoutOverrides();
    if (!entry || (!entry.note?.trim() && (!entry.roles || Object.keys(entry.roles).length === 0))) {
      delete map[activityId];
    } else {
      map[activityId] = entry;
    }
    window.localStorage.setItem(WORKOUT_OVERRIDES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

interface InlineMsg {
  role: 'user' | 'assistant';
  content: string;
}

export function RunDetailDrawer({
  activity,
  allActivities,
  health,
  zones,
  onClose,
  onSelectActivity,
}: RunDetailDrawerProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const coachPanelRef = useRef<HTMLDivElement | null>(null);
  const [detail, setDetail] = useState<NormalizedActivityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [splitFilter, setSplitFilter] = useState<'work' | 'all'>('work');
  const [workoutNote, setWorkoutNote] = useState('');
  const [workoutDraft, setWorkoutDraft] = useState('');
  const [manualRoles, setManualRoles] = useState<Record<number, SplitRole>>({});

  // Inline Run Coach state
  const [coachOpen, setCoachOpen] = useState(false);
  const [coachDraft, setCoachDraft] = useState('');
  const [coachMsgs, setCoachMsgs] = useState<InlineMsg[]>([]);
  const [coachSending, setCoachSending] = useState(false);

  const currentIdx = activity ? allActivities.findIndex((a) => a.id === activity.id) : -1;
  const prevRun = currentIdx >= 0 && currentIdx < allActivities.length - 1 ? allActivities[currentIdx + 1] : null;
  const nextRun = currentIdx > 0 ? allActivities[currentIdx - 1] : null;

  useEffect(() => {
    setSplitFilter('work');
    setCoachOpen(false);
    setCoachMsgs([]);
    setCoachDraft('');
    if (activity?.id) {
      const saved = loadWorkoutOverrides()[activity.id];
      const note = saved?.note ?? '';
      setWorkoutNote(note);
      setWorkoutDraft(note);
      setManualRoles(saved?.roles ?? {});
    } else {
      setWorkoutNote('');
      setWorkoutDraft('');
      setManualRoles({});
    }
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [activity?.id]);

  useEffect(() => {
    if (!activity) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    const rawId = activity.id.replace(/^garmin-/, '');
    if (!rawId || (activity.source !== 'garmlink_mcp' && activity.source !== 'garmin_direct')) {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }

    const controller = new AbortController();
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);

    const detailBase = activity.source === 'garmin_direct' ? '/api/garmin/activity' : '/api/garmlink/activity';
    fetch(`${detailBase}/${encodeURIComponent(rawId)}/detail`, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = (await res.json()) as NormalizedActivityDetail & { error?: string };
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
      })
      .then((data) => {
        setDetail(refineActivityDetailIntervals(null, data));
        setDetailLoading(false);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setDetailError(err instanceof Error ? err.message : 'Detail unavailable');
        setDetailLoading(false);
      });

    return () => controller.abort();
  }, [activity?.id, activity?.source]);

  useEffect(() => {
    if (!activity) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && prevRun && !coachOpen) onSelectActivity(prevRun);
      else if (e.key === 'ArrowRight' && nextRun && !coachOpen) onSelectActivity(nextRun);
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [activity, prevRun, nextRun, onClose, onSelectActivity, coachOpen]);

  if (!activity) return null;

  const hasWorkoutOverride = Boolean(workoutNote.trim() || Object.keys(manualRoles).length > 0);
  const isFloatWorkout = /\bfloat/i.test(workoutNote);
  const effectiveDetail = detail
    ? hasWorkoutOverride
      ? applyWorkoutOverride(detail, workoutNote, manualRoles)
      : detail
    : null;

  const handleApplyWorkoutNote = (nextNoteRaw: string) => {
    const cleaned = nextNoteRaw.trim();
    setWorkoutNote(cleaned);
    setWorkoutDraft(cleaned);
    setManualRoles({});
    saveWorkoutOverrideForActivity(activity.id, cleaned ? { note: cleaned } : null);
  };

  const handleResetWorkoutOverride = () => {
    setWorkoutNote('');
    setWorkoutDraft('');
    setManualRoles({});
    saveWorkoutOverrideForActivity(activity.id, null);
  };

  const handleToggleLapRole = (splitIndex: number, currentRole: SplitRole | undefined) => {
    const nextRole: SplitRole = currentRole === 'work' ? 'recovery' : 'work';
    const nextRoles: Record<number, SplitRole> = { ...manualRoles, [splitIndex]: nextRole };
    setManualRoles(nextRoles);
    saveWorkoutOverrideForActivity(activity.id, {
      ...(workoutNote.trim() ? { note: workoutNote.trim() } : {}),
      roles: nextRoles,
    });
  };

  const ds = effectiveDetail?.summary ?? null;
  const splits = effectiveDetail?.splits ?? [];
  const intervals = effectiveDetail?.intervals ?? null;
  const hrZones = effectiveDetail?.hr_zones ?? [];
  const powerZones = effectiveDetail?.power_zones ?? [];
  const weather = effectiveDetail?.weather ?? null;
  const timeseries = effectiveDetail?.timeseries ?? [];

  // Track workouts: distances strictly in meters (m). Non-track runs: miles (mi).
  // ALL paces everywhere: strictly min/mile (/mi).
  const isTrack = isTrackWorkoutActivity(activity);

  const workSplits = splits.filter((s) => s.split_role === 'work');
  const floatSplits = splits.filter((s) => s.split_role === 'recovery' || s.split_role === 'rest');
  const hasIntervalSplits = Boolean(
    intervals && ((intervals.work_count >= 2 && workSplits.length >= 2) || (hasWorkoutOverride && workSplits.length >= 1))
  );
  const visibleSplits = hasIntervalSplits && splitFilter === 'work' ? workSplits : splits;

  const debrief = analyzeRun(activity, {
    health,
    zones,
    allActivities,
    intervals: effectiveDetail ? intervals : undefined,
    splits: effectiveDetail ? splits : undefined,
    teLabel: ds?.te_label,
  });

  const garminIdNum = activity.id.replace(/^garmin-/, '');
  const garminUrl =
    garminIdNum && !Number.isNaN(Number(garminIdNum)) && /^\d+$/.test(garminIdNum)
      ? `https://connect.garmin.com/modern/activity/${garminIdNum}`
      : null;

  const totalHrZoneSec = hrZones.reduce((acc, z) => acc + z.secs_in_zone, 0);
  const totalPowerZoneSec = powerZones.reduce((acc, z) => acc + z.secs_in_zone, 0);
  const hasPower =
    ds && (ds.avg_power_w !== null || ds.norm_power_w !== null || ds.max_power_w !== null || totalPowerZoneSec > 0);
  const formattedTeLabel = formatTrainingEffectLabel(ds?.te_label);

  const verdictColor =
    debrief.verdict === 'Strong' || debrief.verdict === 'Easy Win'
      ? 'text-[#22C55E]'
      : debrief.verdict === 'Push Carefully'
        ? 'text-[#F59E0B]'
        : 'text-[#CBD5E1]';

  const niceDate = (() => {
    try {
      const d = new Date(`${activity.date}T12:00:00`);
      if (Number.isNaN(d.getTime())) return activity.date || '—';
      return d.toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    } catch {
      return activity.date || '—';
    }
  })();

  // Real split pacing feedback (always in /mi)
  const isStaleSplitMsg = (text: string) =>
    /not included in this summary sync|summary sync.*split|no per-mile splits|per-mile splits are not/i.test(text);

  const displayWell = [...debrief.well];
  const displayBad = debrief.bad.filter((b) => !(splits.length > 0 && isStaleSplitMsg(`${b.title} ${b.detail}`)));
  const displayFixes = debrief.fixes.filter(
    (f) => !(splits.length > 0 && isStaleSplitMsg(`${f.action} ${f.target}`))
  );

  if (hasIntervalSplits) {
    const validReps = workSplits.filter((s) => s.pace_s_per_mi != null && Number.isFinite(s.pace_s_per_mi));
    if (validReps.length >= 2) {
      let fastest = validReps[0];
      let slowest = validReps[0];
      for (const r of validReps) {
        if (r.pace_s_per_mi! < fastest.pace_s_per_mi!) fastest = r;
        if (r.pace_s_per_mi! > slowest.pace_s_per_mi!) slowest = r;
      }
      const fastFmt = fmtPaceMi(fastest.pace_s_per_mi!);
      const slowFmt = fmtPaceMi(slowest.pace_s_per_mi!);
      const fastDist = isTrack ? formatTrackMeters(fastest.distance_m) : `${fastest.distance_mi.toFixed(2)} mi`;
      const slowDist = isTrack ? formatTrackMeters(slowest.distance_m) : `${slowest.distance_mi.toFixed(2)} mi`;
      displayWell.unshift({
        title: `Interval range: ${fastFmt} fastest rep`,
        detail: `${validReps.length} active reps ranged from ${fastFmt} (${fastDist}) to ${slowFmt} (${slowDist}).`,
      });
    }
  } else if (splits.length > 0 && !debrief.structureInsight) {
    const fullSplits = splits.filter(
      (s) =>
        (s.distance_mi >= 0.8 || s.distance_m >= 1280) &&
        s.pace_s_per_mi != null &&
        Number.isFinite(s.pace_s_per_mi)
    );
    if (fullSplits.length >= 2) {
      let fastest = fullSplits[0];
      let slowest = fullSplits[0];
      for (const s of fullSplits) {
        if (s.pace_s_per_mi! < fastest.pace_s_per_mi!) fastest = s;
        if (s.pace_s_per_mi! > slowest.pace_s_per_mi!) slowest = s;
      }
      const spreadS = Math.round(slowest.pace_s_per_mi! - fastest.pace_s_per_mi!);
      const half = Math.floor(fullSplits.length / 2);
      const firstAvg = fullSplits.slice(0, half).reduce((a, s) => a + s.pace_s_per_mi!, 0) / half;
      const secondAvg =
        fullSplits.slice(half).reduce((a, s) => a + s.pace_s_per_mi!, 0) / (fullSplits.length - half);
      const deltaS = secondAvg - firstAvg;
      const avgPaceS = fullSplits.reduce((a, s) => a + s.pace_s_per_mi!, 0) / fullSplits.length;

      if (spreadS <= 10) {
        displayWell.unshift({
          title: 'Even pacing across splits',
          detail: `Full splits stayed within ${spreadS}s/mi (${fmtPaceMi(fastest.pace_s_per_mi!)} on split ${fastest.label} to ${fmtPaceMi(slowest.pace_s_per_mi!)} on split ${slowest.label}).`,
        });
      } else if (deltaS <= -4) {
        displayWell.unshift({
          title: 'Negative split finish',
          detail: `Second half averaged ${fmtPaceMi(secondAvg)} vs ${fmtPaceMi(firstAvg)} early (fastest split ${fastest.label} at ${fmtPaceMi(fastest.pace_s_per_mi!)}).`,
        });
      } else if (deltaS >= 8) {
        displayBad.unshift({
          title: 'Positive split fade',
          detail: `Slowed from ${fmtPaceMi(firstAvg)} in the first half to ${fmtPaceMi(secondAvg)} late (${spreadS}s/mi spread: split ${fastest.label} ${fmtPaceMi(fastest.pace_s_per_mi!)} vs split ${slowest.label} ${fmtPaceMi(slowest.pace_s_per_mi!)}).`,
        });
        displayFixes.unshift({
          action: `Open closer to average pace instead of surging split ${fastest.label}`,
          target: `${fmtPaceMi(Math.round(avgPaceS))} through mile 1`,
        });
      } else {
        displayBad.unshift({
          title: 'Mile-to-mile pace swing',
          detail: `${spreadS}s/mi spread between split ${fastest.label} (${fmtPaceMi(fastest.pace_s_per_mi!)}) and split ${slowest.label} (${fmtPaceMi(slowest.pace_s_per_mi!)}).`,
        });
        displayFixes.unshift({
          action: 'Smooth out effort surges across rolling splits',
          target: 'Split spread <= 12s/mi',
        });
      }
    }
  }

  const workPacePrimary =
    hasIntervalSplits && intervals?.work_pace_s_per_mi
      ? fmtPaceMi(intervals.work_pace_s_per_mi)
      : hasIntervalSplits && intervals?.work_pace_s_per_km
        ? fmtPaceMi(intervals.work_pace_s_per_km * 1.609344)
        : null;

  // Build populated-only stat rows (hide every empty "—" metric)
  const aerobicTe = ds?.aerobic_te ?? activity.aerobic_te ?? null;
  const anaerobicTe = ds?.anaerobic_te ?? activity.anaerobic_te ?? null;
  const teStr =
    aerobicTe != null && anaerobicTe != null
      ? `${aerobicTe.toFixed(1)} / ${anaerobicTe.toFixed(1)}`
      : aerobicTe != null
        ? `${aerobicTe.toFixed(1)} aero`
        : anaerobicTe != null
          ? `${anaerobicTe.toFixed(1)} anaero`
          : null;
  const modMin = ds?.moderate_intensity_min ?? null;
  const vigMin = ds?.vigorous_intensity_min ?? null;
  const intensityStr =
    modMin != null || vigMin != null
      ? `${modMin != null ? Math.round(modMin) : 0} mod / ${vigMin != null ? Math.round(vigMin) : 0} vig`
      : null;

  const teLoadRows = [
    { label: 'Aerobic / Anaerobic TE', value: teStr },
    {
      label: 'Primary benefit',
      value: debrief.structureInsight?.garminBenefitMisread
        ? `${debrief.structureInsight.adjustedBenefitLabel} (Garmin: ${formattedTeLabel})`
        : formattedTeLabel !== '—'
          ? formattedTeLabel
          : debrief.structureInsight?.adjustedBenefitLabel ?? null,
    },
    {
      label: 'Training load',
      value: ds?.activity_training_load != null ? String(Math.round(ds.activity_training_load)) : null,
    },
    {
      label: 'Body Battery Δ',
      value:
        ds?.diff_body_battery != null && ds.diff_body_battery !== 0
          ? `${ds.diff_body_battery > 0 ? '+' : ''}${Math.round(ds.diff_body_battery)}`
          : null,
    },
    { label: 'VO2max', value: ds?.vo2max != null ? ds.vo2max.toFixed(1) : null },
    { label: 'Intensity minutes', value: intensityStr },
  ];

  const fastestParts: string[] = [];
  if (ds?.fastest_1000_s != null && ds.fastest_1000_s > 0) fastestParts.push(`1K ${fmtDurShort(ds.fastest_1000_s)}`);
  if (ds?.fastest_1609_s != null && ds.fastest_1609_s > 0) fastestParts.push(`1mi ${fmtDurShort(ds.fastest_1609_s)}`);
  if (ds?.fastest_5000_s != null && ds.fastest_5000_s > 0) fastestParts.push(`5K ${fmtDurShort(ds.fastest_5000_s)}`);

  const timingParts: string[] = [];
  if (ds?.moving_duration_s != null && ds.moving_duration_s > 0) timingParts.push(fmtDurShort(ds.moving_duration_s));
  const timerDur = ds?.duration_s ?? activity.duration_s;
  if (timerDur > 0) timingParts.push(fmtDurShort(timerDur));
  if (ds?.elapsed_duration_s != null && ds.elapsed_duration_s > 0 && Math.abs(ds.elapsed_duration_s - timerDur) >= 2) {
    timingParts.push(fmtDurShort(ds.elapsed_duration_s));
  }

  const pacingRows = [
    { label: 'Work rep pace', value: workPacePrimary },
    {
      label: workPacePrimary ? 'Overall pace (w/ rest)' : 'Avg pace',
      value: ds?.avg_speed_mps != null ? speedToPaceMiFmt(ds.avg_speed_mps) : debrief.paceFmt,
    },
    { label: 'GAP', value: speedToPaceMiFmt(ds?.gap_speed_mps) },
    { label: 'Max pace', value: speedToPaceMiFmt(ds?.max_speed_mps) },
    {
      label: timingParts.length === 3 ? 'Moving / Timer / Elapsed' : timingParts.length === 2 ? 'Moving / Timer' : 'Duration',
      value: timingParts.length > 0 ? timingParts.join(' / ') : null,
    },
    {
      label: 'Fastest splits',
      value: fastestParts.length > 0 ? fastestParts.join(' · ') : null,
    },
  ];

  const avgCad = ds?.avg_cadence ?? activity.avg_cadence ?? null;
  const maxCad = ds?.max_cadence ?? null;
  const cadStr =
    avgCad != null && maxCad != null
      ? `${Math.round(avgCad)} / ${Math.round(maxCad)} spm`
      : avgCad != null
        ? `${Math.round(avgCad)} spm`
        : maxCad != null
          ? `Max ${Math.round(maxCad)} spm`
          : null;

  const dynamicsRows = [
    { label: avgCad != null && maxCad != null ? 'Cadence (avg / max)' : 'Cadence', value: cadStr },
    {
      label: 'Stride length',
      value:
        ds?.stride_length_m != null
          ? `${ds.stride_length_m.toFixed(2)} m`
          : debrief.estStrideM != null
            ? `~${debrief.estStrideM} m`
            : null,
    },
    {
      label: 'Ground contact time',
      value: ds?.ground_contact_time_ms != null ? `${Math.round(ds.ground_contact_time_ms)} ms` : null,
    },
    {
      label: 'Vertical oscillation',
      value: ds?.vertical_oscillation_cm != null ? `${ds.vertical_oscillation_cm.toFixed(1)} cm` : null,
    },
    {
      label: 'Vertical ratio',
      value: ds?.vertical_ratio_pct != null ? `${ds.vertical_ratio_pct.toFixed(1)}%` : null,
    },
  ];

  const elevGain = ds?.elev_gain_ft ?? activity.elevation_gain_ft ?? null;
  const elevLoss = ds?.elev_loss_ft ?? null;
  const hasNonZeroElev = (elevGain != null && elevGain > 0) || (elevLoss != null && elevLoss > 0);
  const elevGainLossStr = hasNonZeroElev
    ? `+${Math.round(elevGain ?? 0)} / -${Math.round(elevLoss ?? 0)} ft`
    : null;
  const elevMinMaxStr =
    ds?.min_elev_ft != null && ds?.max_elev_ft != null && ds.max_elev_ft !== ds.min_elev_ft
      ? `${ds.min_elev_ft} / ${ds.max_elev_ft} ft`
      : null;

  const humWindParts: string[] = [];
  if (weather?.humidity_pct != null) humWindParts.push(`${Math.round(weather.humidity_pct)}%`);
  if (weather?.wind_mph != null) {
    humWindParts.push(`${Math.round(weather.wind_mph)} mph${weather.wind_dir ? ` ${weather.wind_dir}` : ''}`);
  }

  const calSweatParts: string[] = [];
  if (ds?.calories != null && ds.calories > 0) calSweatParts.push(`${Math.round(ds.calories)} kcal`);
  if (ds?.water_estimated_ml != null && ds.water_estimated_ml > 0) calSweatParts.push(`${Math.round(ds.water_estimated_ml)} ml`);

  const envGearRows = [
    { label: 'Elev gain / loss', value: elevGainLossStr },
    { label: 'Elev min / max', value: elevMinMaxStr },
    {
      label: 'Temp (feels like)',
      value:
        weather?.temp_f != null
          ? `${Math.round(weather.temp_f)}°F${weather.apparent_temp_f != null ? ` (${Math.round(weather.apparent_temp_f)}°F)` : ''}`
          : null,
    },
    {
      label: humWindParts.length === 2 ? 'Humidity / Wind' : weather?.humidity_pct != null ? 'Humidity' : 'Wind',
      value: humWindParts.length > 0 ? humWindParts.join(' / ') : null,
    },
    {
      label: calSweatParts.length === 2 ? 'Calories / Sweat' : ds?.calories != null ? 'Calories' : 'Sweat loss',
      value: calSweatParts.length > 0 ? calSweatParts.join(' / ') : null,
    },
    { label: 'Shoe', value: ds?.gear_name ?? null },
  ];

  const sendInlineCoach = async (text: string) => {
    const cleaned = text.trim();
    if (!cleaned || coachSending) return;
    setCoachOpen(true);
    setCoachDraft('');
    const nextHistory: InlineMsg[] = [...coachMsgs, { role: 'user', content: cleaned }];
    setCoachMsgs(nextHistory);
    setCoachSending(true);
    try {
      const repLines = hasIntervalSplits
        ? splits.slice(0, 28).map((s) => ({
            lap: s.label,
            role:
              s.split_role === 'work'
                ? 'work'
                : s.split_role === 'recovery'
                  ? isFloatWorkout
                    ? 'float'
                    : 'recovery'
                  : s.split_role ?? 'lap',
            distance: isTrack ? formatTrackMeters(s.distance_m) : `${s.distance_mi.toFixed(2)} mi`,
            time: fmtDurShort(s.duration_s),
            pace: fmtPaceMi(s.pace_s_per_mi),
            avg_hr: s.avg_hr,
          }))
        : splits.slice(0, 12).map((s) => ({
            split: s.label,
            distance: isTrack ? formatTrackMeters(s.distance_m) : `${s.distance_mi.toFixed(2)} mi`,
            pace: fmtPaceMi(s.pace_s_per_mi),
            avg_hr: s.avg_hr,
          }));

      const res = await fetch('/api/ai/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          message: cleaned,
          history: nextHistory.slice(0, -1),
          context: {
            focused_run: {
              date: activity.date,
              name: activity.name,
              category: workoutNote.trim()
                ? `${debrief.categoryLabel} — Athlete workout: ${workoutNote.trim()}`
                : debrief.categoryLabel,
              workoutDescription: workoutNote.trim() || null,
              distanceFormatted: isTrack
                ? formatTrackMeters(activity.distance_m)
                : `${debrief.distMi.toFixed(2)} mi`,
              durationFormatted: formatTime(ds?.duration_s ?? activity.duration_s),
              avgPaceFormatted: workPacePrimary
                ? `${workPacePrimary} (work reps)`
                : debrief.paceFmt,
              avgHr: activity.avg_hr,
              maxHr: activity.max_hr,
              trainingEffectLabel: formattedTeLabel !== '—' ? formattedTeLabel : null,
              workReps: hasIntervalSplits && intervals ? intervals.work_count : null,
              floatOrRestCount: hasIntervalSplits ? floatSplits.length : null,
              splits: repLines,
            },
            health,
            zones,
          },
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (!res.ok) throw new Error(data.error || `Coach error (HTTP ${res.status})`);
      setCoachMsgs((prev) => [...prev, { role: 'assistant', content: data.reply || 'No response returned.' }]);
    } catch (err) {
      setCoachMsgs((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: err instanceof Error ? err.message : 'Unable to reach coach right now.',
        },
      ]);
    } finally {
      setCoachSending(false);
    }
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50"
      role="dialog"
      aria-modal="true"
      aria-label={`Run debrief for ${activity.name}`}
      data-testid="run-detail-drawer"
    >
      <div
        className="fixed inset-0 bg-black/75 rk-fade-in"
        onClick={onClose}
        aria-hidden="true"
      />

      <aside className="rk-drawer-in fixed inset-y-0 right-0 z-10 flex h-[100dvh] w-full max-w-2xl flex-col border-l border-white/[0.11] bg-[#0B0F17]">
        {/* Header Bar */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-white/[0.11] bg-[#0B0F17] px-6 pt-4 pb-4">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-[#CBD5E1]">
            <span className="truncate">{niceDate}</span>
            <span className="text-[#94A3B8]">·</span>
            <span className="shrink-0 font-semibold text-[#F8FAFC]">{debrief.categoryLabel}</span>
            {formattedTeLabel !== '—' && (
              <span
                className={`inline-flex shrink-0 items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${teBadgeClasses(ds?.te_label)}`}
              >
                {formattedTeLabel}
              </span>
            )}
            {detailLoading && (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[#94A3B8]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
                Loading
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => prevRun && onSelectActivity(prevRun)}
              disabled={!prevRun}
              aria-label="Older run"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-[#CBD5E1] transition-colors hover:bg-[#18202E] hover:text-[#F8FAFC] disabled:opacity-30"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => nextRun && onSelectActivity(nextRun)}
              disabled={!nextRun}
              aria-label="Newer run"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-[#CBD5E1] transition-colors hover:bg-[#18202E] hover:text-[#F8FAFC] disabled:opacity-30"
            >
              <ArrowRight className="h-4 w-4" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close run debrief"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-[#CBD5E1] transition-colors hover:bg-[#18202E] hover:text-[#F8FAFC]"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div
          ref={scrollContainerRef}
          className="min-h-0 flex-1 space-y-7 overflow-y-auto overscroll-contain px-6 pt-5 pb-6"
        >
          {/* Hero Verdict */}
          <div className="min-w-0 pt-1">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <h2 className="break-words text-2xl font-semibold leading-tight tracking-tight text-[#F8FAFC]">
                  {activity.name}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[#CBD5E1]">
                  {debrief.headline}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-3xl font-semibold leading-none tabular-nums text-[#F8FAFC]">
                  {debrief.score}
                  <span className="ml-1 text-xs font-normal text-[#94A3B8]">/100</span>
                </div>
                <div className={`mt-1 text-xs font-semibold leading-tight ${verdictColor}`}>
                  {debrief.verdict}
                </div>
              </div>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-[#94A3B8]">{debrief.summary}</p>
          </div>

          {/* Primary Summary Strip — Track distance in meters, ALL paces in /mi */}
          <div className="flex flex-wrap items-start gap-x-8 gap-y-4 rounded-xl border border-white/[0.11] bg-[#18202E] px-5 py-4">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[#94A3B8]">Total Distance</div>
              <div className="mt-1 text-2xl font-semibold leading-tight tabular-nums text-[#F8FAFC] whitespace-nowrap">
                {isTrack
                  ? formatTrackMeters(activity.distance_m)
                  : `${debrief.distMi.toFixed(2)} mi`}
              </div>
              {hasIntervalSplits && intervals && (
                <div className="mt-0.5 text-[11px] tabular-nums text-[#CBD5E1]">
                  {isTrack
                    ? formatTrackMeters(intervals.work_distance_m)
                    : `${(intervals.work_distance_m / 1609.344).toFixed(2)} mi`}{' '}
                  work · {intervals.work_count} reps
                </div>
              )}
            </div>

            <div className="min-w-0 sm:border-l sm:border-white/[0.11] sm:pl-8">
              <div className="text-[11px] font-medium text-[#94A3B8]">
                {workPacePrimary ? 'Work Rep Pace' : 'Avg Pace'}
              </div>
              <div
                className={`mt-1 text-2xl font-semibold leading-tight tabular-nums whitespace-nowrap ${
                  workPacePrimary ? 'text-[#1A9FFF]' : 'text-[#F8FAFC]'
                }`}
              >
                {workPacePrimary ?? debrief.paceFmt}
              </div>
              {workPacePrimary && (
                <div className="mt-0.5 text-[11px] tabular-nums text-[#94A3B8]">
                  Overall {debrief.paceFmt} w/ rest
                </div>
              )}
            </div>

            <div className="min-w-0 sm:border-l sm:border-white/[0.11] sm:pl-8">
              <div className="text-[11px] font-medium text-[#94A3B8]">Total Time</div>
              <div className="mt-1 text-2xl font-semibold leading-tight tabular-nums text-[#F8FAFC] whitespace-nowrap">
                {formatTime(ds?.duration_s ?? activity.duration_s)}
              </div>
              {hasIntervalSplits && intervals && (
                <div className="mt-0.5 text-[11px] tabular-nums text-[#94A3B8]">
                  {fmtDurShort(intervals.work_duration_s)} work · {fmtDurShort(intervals.rest_duration_s)} rest
                </div>
              )}
            </div>
          </div>

          {detailError && (
            <p className="text-xs text-[#94A3B8]">
              Full Garmin detail unavailable right now ({detailError}). Showing summary sync data.
            </p>
          )}

          {/* GPS Route Map */}
          {((detail?.routeTrack?.length ?? 0) >= 2 || timeseries.length > 0) && (
            <ActivityRouteMap
              routeTrack={detail?.routeTrack}
              timeseries={timeseries}
              splits={splits}
            />
          )}

          {/* Synced Garmin-Style Telemetry Charts (Pace ALWAYS /mi, distance in meters on track) */}
          {timeseries.length > 0 && (
            <section className="space-y-3 border-t border-white/[0.11] pt-6">
              <h3 className="text-xs font-semibold text-[#F8FAFC]">Telemetry</h3>
              <ActivityTelemetryCharts
                timeseries={timeseries}
                distanceMi={debrief.distMi}
                distanceM={activity.distance_m}
                isTrack={isTrack}
              />
            </section>
          )}

          {/* Per-Split Table — Track distances strictly in meters, ALL paces in /mi */}
          {splits.length > 0 && (
            <section className="space-y-3 border-t border-white/[0.11] pt-6">
              {/* Athlete Workout Structure Override */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleApplyWorkoutNote(workoutDraft);
                }}
                className="rounded-xl border border-white/[0.11] bg-[#18202E] p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={workoutDraft}
                    onChange={(e) => setWorkoutDraft(e.target.value)}
                    placeholder="Describe workout (e.g. 6x1000 w/ 200m float, 8x400 w/ 90s rest, or continuous)"
                    className="rk-focus min-w-[220px] flex-1 rounded-lg border border-white/[0.12] bg-[#0B0F17] px-3 py-1.5 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
                  />
                  <button
                    type="submit"
                    className="rk-focus rounded-lg bg-[#1A9FFF] px-3 py-1.5 text-xs font-semibold text-[#0B0F17] transition-opacity hover:opacity-90"
                  >
                    Apply
                  </button>
                  {hasWorkoutOverride && (
                    <button
                      type="button"
                      onClick={handleResetWorkoutOverride}
                      className="rk-focus rounded-lg border border-white/[0.12] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:bg-white/[0.06] hover:text-[#F8FAFC]"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <p className="mt-1.5 text-[11px] text-[#94A3B8]">
                  Tells RaceKit &amp; AI Coach which laps are work vs. float/rest — or switch to{' '}
                  <button
                    type="button"
                    onClick={() => setSplitFilter('all')}
                    className="text-[#CBD5E1] underline decoration-white/30 underline-offset-2 hover:text-[#F8FAFC]"
                  >
                    All laps
                  </button>{' '}
                  and click any lap tag to flip it.
                </p>
              </form>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <h3 className="text-xs font-semibold text-[#F8FAFC]">
                    {hasIntervalSplits && splitFilter === 'work'
                      ? `Interval Reps (${workSplits.length})`
                      : `Splits (${splits.length})`}
                  </h3>
                  {hasIntervalSplits && (
                    <div className="inline-flex rounded-lg border border-white/[0.11] bg-[#18202E] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setSplitFilter('work')}
                        className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                          splitFilter === 'work'
                            ? 'bg-[#1A9FFF] text-[#0B0F17]'
                            : 'text-[#CBD5E1] hover:text-[#F8FAFC]'
                        }`}
                      >
                        Work reps ({workSplits.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSplitFilter('all')}
                        className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                          splitFilter === 'all'
                            ? 'bg-[#1A9FFF] text-[#0B0F17]'
                            : 'text-[#CBD5E1] hover:text-[#F8FAFC]'
                        }`}
                      >
                        All laps ({splits.length})
                      </button>
                    </div>
                  )}
                </div>
                <span className="text-[11px] font-medium tabular-nums text-[#94A3B8]">
                  {isTrack ? 'Track · Meters · Pace /mi' : 'Miles · Pace /mi'}
                </span>
              </div>

              <div className="overflow-x-auto rounded-xl border border-white/[0.11] bg-[#18202E] px-4 py-2">
                <table className="w-full min-w-[540px] border-collapse text-left text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-white/[0.11] text-[#94A3B8]">
                      <th scope="col" className="py-2 pr-3 font-medium">
                        {hasIntervalSplits && splitFilter === 'work' ? 'Rep' : 'Split'}
                      </th>
                      <th scope="col" className="py-2 px-2 text-right font-medium">Time</th>
                      <th scope="col" className="py-2 px-2 text-right font-medium">Pace (/mi)</th>
                      <th scope="col" className="py-2 px-2 text-right font-medium">HR (avg/max)</th>
                      <th scope="col" className="py-2 px-2 text-right font-medium">Cad</th>
                      <th scope="col" className="py-2 pl-2 text-right font-medium">Pwr</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.08]">
                    {visibleSplits.map((s, rowIdx) => {
                      const isRestRow =
                        hasIntervalSplits &&
                        (s.split_role === 'recovery' ||
                          s.split_role === 'rest' ||
                          s.split_role === 'cooldown');
                      const distText = isTrack
                        ? formatTrackMeters(s.distance_m)
                        : `${s.distance_mi.toFixed(2)} mi`;
                      return (
                        <tr key={`${s.index}-${rowIdx}`} className={isRestRow ? 'opacity-55' : ''}>
                          <td className="py-2.5 pr-3 text-[#F8FAFC] whitespace-nowrap">
                            <span className="font-semibold">
                              {hasIntervalSplits && splitFilter === 'work' ? rowIdx + 1 : s.label}
                            </span>
                            <span className="ml-2 text-[#CBD5E1]">{distText}</span>
                            {(!hasIntervalSplits || splitFilter === 'all') && (
                              <button
                                type="button"
                                onClick={() => handleToggleLapRole(s.index, s.split_role)}
                                title="Click to toggle Work vs. Float/Rec"
                                className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase transition-colors ${
                                  s.split_role === 'work'
                                    ? 'bg-[#1A9FFF]/20 text-[#1A9FFF] hover:bg-[#1A9FFF]/30'
                                    : 'bg-white/[0.08] text-[#94A3B8] hover:bg-white/[0.15] hover:text-[#F8FAFC]'
                                }`}
                              >
                                {s.split_role === 'recovery'
                                  ? isFloatWorkout
                                    ? 'Float'
                                    : 'Rec'
                                  : s.split_role && s.split_role !== 'lap'
                                    ? s.split_role
                                    : 'Lap'}
                              </button>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#CBD5E1] whitespace-nowrap">
                            {fmtDurShort(s.duration_s)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-semibold text-[#1A9FFF] whitespace-nowrap">
                            {fmtPaceMi(s.pace_s_per_mi)}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#CBD5E1] whitespace-nowrap">
                            {s.avg_hr != null ? Math.round(s.avg_hr) : '—'}
                            {s.max_hr != null ? ` / ${Math.round(s.max_hr)}` : ''}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#CBD5E1] whitespace-nowrap">
                            {s.avg_cadence != null ? `${Math.round(s.avg_cadence)}` : '—'}
                          </td>
                          <td className="py-2.5 pl-2 text-right text-[#CBD5E1] whitespace-nowrap">
                            {s.avg_power_w != null ? `${Math.round(s.avg_power_w)} W` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Heart Rate & Power Zones */}
          {(hrZones.length > 0 || hasPower) && (
            <section className="space-y-4 border-t border-white/[0.11] pt-6">
              <h3 className="text-xs font-semibold text-[#F8FAFC]">Heart Rate &amp; Power Zones</h3>

              {hrZones.length > 0 && (
                <div className="space-y-2 rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
                  {hrZones.map((z) => {
                    const meta = ZONE_META.find((m) => m.z === z.zone_number) ?? {
                      name: `Z${z.zone_number}`,
                      desc: '',
                      color: '#94A3B8',
                    };
                    const pct = totalHrZoneSec > 0 ? (z.secs_in_zone / totalHrZoneSec) * 100 : 0;
                    return (
                      <div key={z.zone_number} className="grid grid-cols-[68px_1fr_72px] items-center gap-3 text-xs">
                        <span className="font-medium tabular-nums text-[#CBD5E1]">
                          {meta.name} {z.low_bpm > 0 ? `${z.low_bpm}+` : ''}
                        </span>
                        <div className="h-2.5 overflow-hidden rounded bg-white/[0.08]">
                          <div
                            className="h-full transition-all"
                            style={{ width: `${Math.max(pct, z.secs_in_zone > 0 ? 1.5 : 0)}%`, backgroundColor: meta.color }}
                          />
                        </div>
                        <span className="text-right font-medium tabular-nums text-[#F8FAFC]">
                          {fmtDurShort(z.secs_in_zone)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {hasPower && ds && (
                <div className="space-y-2 rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
                  <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs tabular-nums text-[#CBD5E1]">
                    {ds.avg_power_w != null && (
                      <span>Avg <strong className="text-[#F8FAFC]">{Math.round(ds.avg_power_w)} W</strong></span>
                    )}
                    {ds.norm_power_w != null && (
                      <span>Norm <strong className="text-[#F8FAFC]">{Math.round(ds.norm_power_w)} W</strong></span>
                    )}
                    {ds.max_power_w != null && (
                      <span>Max <strong className="text-[#F8FAFC]">{Math.round(ds.max_power_w)} W</strong></span>
                    )}
                  </div>
                  {powerZones.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      {powerZones.map((pz) => {
                        const pct = totalPowerZoneSec > 0 ? (pz.secs_in_zone / totalPowerZoneSec) * 100 : 0;
                        return (
                          <div key={pz.zone_number} className="grid grid-cols-[68px_1fr_72px] items-center gap-3 text-xs">
                            <span className="tabular-nums text-[#94A3B8]">P{pz.zone_number}</span>
                            <div className="h-2 overflow-hidden rounded bg-white/[0.08]">
                              <div className="h-full bg-[#F59E0B]" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="text-right tabular-nums text-[#CBD5E1]">
                              {fmtDurShort(pz.secs_in_zone)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {/* Full Garmin Stats Breakdown — only populated metrics shown */}
          <section className="space-y-6 border-t border-white/[0.11] pt-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <StatCard title="Training Effect & Load" rows={teLoadRows} />
              <StatCard title="Pacing & Timing" rows={pacingRows} />
              <StatCard title="Running Dynamics" rows={dynamicsRows} />
              <StatCard title="Elevation, Weather & Gear" rows={envGearRows} />
            </div>
          </section>

          {/* Coaching Sections */}
          <div className="space-y-6">
            <section className="border-t border-white/[0.11] pt-6">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                <Check className="h-4 w-4 text-[#22C55E]" strokeWidth={1.75} />
                <span>What you did well</span>
              </div>
              <div className="mt-3 space-y-3">
                {displayWell.map((w) => (
                  <div key={w.title}>
                    <div className="text-sm font-medium text-[#F8FAFC]">{w.title}</div>
                    <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]">{w.detail}</p>
                  </div>
                ))}
              </div>
            </section>

            {displayBad.length > 0 && (
              <section className="border-t border-white/[0.11] pt-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                  <AlertTriangle className="h-4 w-4 text-[#F59E0B]" strokeWidth={1.75} />
                  <span>Where to improve</span>
                </div>
                <div className="mt-3 space-y-3">
                  {displayBad.map((b) => (
                    <div key={b.title}>
                      <div className="text-sm font-medium text-[#F8FAFC]">{b.title}</div>
                      <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]">{b.detail}</p>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {displayFixes.length > 0 && (
              <section className="border-t border-white/[0.11] pt-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                  <Compass className="h-4 w-4 text-[#1A9FFF]" strokeWidth={1.75} />
                  <span>How to fix it</span>
                </div>
                <div className="mt-3 space-y-2.5">
                  {displayFixes.map((f) => (
                    <div key={f.action} className="border-l-2 border-[#1A9FFF] pl-3 py-0.5">
                      <div className="text-sm font-medium text-[#F8FAFC]">{f.action}</div>
                      <div className="mt-0.5 text-xs font-medium tabular-nums text-[#1A9FFF]">
                        Target · {f.target}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="border-t border-white/[0.11] pt-6">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                <TrendingUp className="h-4 w-4 text-[#60A5FA]" strokeWidth={1.75} />
                <span>What it helped</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.helped.map((h) => (
                  <div key={h.system}>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-[#F8FAFC]">{h.system}</span>
                      <span className="text-xs font-medium text-[#60A5FA]">
                        {h.level.charAt(0).toUpperCase() + h.level.slice(1).toLowerCase()}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[#CBD5E1]">{h.impact}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Inline Run Coach Chat */}
          {coachOpen && (
            <section
              ref={coachPanelRef}
              className="space-y-3 rounded-xl border border-[#1A9FFF]/35 bg-[#18202E] p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                  <MessageSquareText className="h-4 w-4 text-[#1A9FFF]" strokeWidth={1.75} />
                  <span>Run Coach · {activity.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCoachOpen(false)}
                  className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]"
                >
                  Hide
                </button>
              </div>

              {coachMsgs.length === 0 && (
                <div className="flex flex-wrap gap-2">
                  {[
                    'Break down my pacing on this session',
                    'How hard should I go tomorrow after this?',
                    'What did this workout build for track?',
                  ].map((q) => (
                    <button
                      key={q}
                      type="button"
                      disabled={coachSending}
                      onClick={() => void sendInlineCoach(q)}
                      className="rounded-lg border border-white/[0.11] bg-[#222C3D] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:border-[#1A9FFF]/50 hover:text-[#F8FAFC]"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              )}

              {coachMsgs.length > 0 && (
                <div className="max-h-[460px] space-y-3 overflow-y-auto pr-1">
                  {coachMsgs.map((m, idx) => (
                    <div
                      key={idx}
                      className={
                        m.role === 'user'
                          ? 'ml-auto max-w-[85%] rounded-xl border border-[#1A9FFF]/35 bg-[#1A9FFF]/15 px-3.5 py-2 text-xs font-medium text-[#F8FAFC]'
                          : 'rounded-xl border border-white/[0.1] bg-[#0F1520] px-4 py-3.5'
                      }
                    >
                      {m.role === 'user' ? m.content : <CoachMarkdown content={m.content} />}
                    </div>
                  ))}
                  {coachSending && (
                    <div className="flex items-center gap-2 px-1 text-xs text-[#94A3B8]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1A9FFF]" />
                      Analyzing this run...
                    </div>
                  )}
                </div>
              )}

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendInlineCoach(coachDraft);
                }}
                className="flex min-w-0 gap-2"
              >
                <input
                  type="text"
                  value={coachDraft}
                  onChange={(e) => setCoachDraft(e.target.value)}
                  placeholder="Ask about this run's splits, effort, or recovery..."
                  className="rk-focus min-w-0 flex-1 rounded-lg border border-white/[0.11] bg-[#111621] px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#94A3B8]"
                />
                <button
                  type="submit"
                  disabled={coachSending || !coachDraft.trim()}
                  className="rk-focus inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#1A9FFF] px-3 py-2 text-xs font-semibold text-[#0B0F17] hover:opacity-90 disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" strokeWidth={1.75} />
                  Send
                </button>
              </form>
            </section>
          )}
        </div>

        {/* Bottom Action Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-white/[0.11] bg-[#0B0F17] px-6 py-4">
          {garminUrl ? (
            <a
              href={garminUrl}
              target="_blank"
              rel="noreferrer"
              className="rk-focus inline-flex items-center gap-2 rounded-lg py-1 text-xs font-medium text-[#CBD5E1] transition-colors hover:text-[#F8FAFC]"
            >
              <span>Open in Garmin Connect</span>
              <ArrowUpRight className="h-4 w-4" strokeWidth={1.75} />
            </a>
          ) : (
            <span className="text-xs text-[#94A3B8]">{activity.source_label}</span>
          )}
          <button
            type="button"
            onClick={() => {
              setCoachOpen(true);
              window.setTimeout(() => {
                coachPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
              }, 60);
            }}
            className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#1A9FFF] px-4 py-2 text-xs font-semibold text-[#0B0F17] transition-opacity hover:opacity-90 active:scale-[0.98]"
          >
            <MessageSquareText className="h-4 w-4" strokeWidth={1.75} />
            <span>{coachOpen ? 'Coach open' : 'Ask coach about this run'}</span>
          </button>
        </div>
      </aside>
    </div>,
    document.body
  );
}
