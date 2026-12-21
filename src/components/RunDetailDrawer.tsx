import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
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
import { formatPace, formatTime } from '../lib/predictionEngine';
import {
  analyzeRun,
  formatTrainingEffectLabel,
  isTrackWorkoutActivity,
} from '../lib/runAnalysis';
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

function speedToPaceFmt(mps: number | null | undefined, useMetric: boolean): string {
  if (mps == null || !Number.isFinite(mps) || mps <= 0.5) return '—';
  return useMetric
    ? `${formatPace(1000 / mps)}/km`
    : `${formatPace(1609.344 / mps)}/mi`;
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

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-xs">
      <span className="text-[#94A3B8]">{label}</span>
      <span className="font-medium tabular-nums text-[#F8FAFC] text-right whitespace-nowrap">
        {value}
      </span>
    </div>
  );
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
  unitSystem,
  onClose,
  onSelectActivity,
}: RunDetailDrawerProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const coachPanelRef = useRef<HTMLDivElement | null>(null);
  const [detail, setDetail] = useState<NormalizedActivityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [splitFilter, setSplitFilter] = useState<'work' | 'all'>('work');

  // Inline Run Coach state (lives directly on runs until full Coach tab returns in summer)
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
    if (!rawId || activity.source !== 'garmlink_mcp') {
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }

    const controller = new AbortController();
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);

    fetch(`/api/garmlink/activity/${encodeURIComponent(rawId)}/detail`, {
      credentials: 'same-origin',
      signal: controller.signal,
    })
      .then(async (res) => {
        const data = (await res.json()) as NormalizedActivityDetail & { error?: string };
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        return data;
      })
      .then((data) => {
        setDetail(data);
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

  const ds = detail?.summary ?? null;
  const splits = detail?.splits ?? [];
  const intervals = detail?.intervals ?? null;
  const hrZones = detail?.hr_zones ?? [];
  const powerZones = detail?.power_zones ?? [];
  const weather = detail?.weather ?? null;
  const timeseries = detail?.timeseries ?? [];

  const isTrack = isTrackWorkoutActivity(activity);
  const isMetric = unitSystem === 'metric';
  // Track workouts always show splits in km/m; other runs show miles (or km if toggled)
  const useMetricSplits = isTrack || isMetric;

  const workSplits = splits.filter((s) => s.split_role === 'work');
  const hasIntervalSplits = workSplits.length >= 2;
  const visibleSplits = hasIntervalSplits && splitFilter === 'work' ? workSplits : splits;

  const debrief = analyzeRun(activity, {
    health,
    zones,
    allActivities,
    intervals,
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

  // Real split pacing feedback (uses work reps for intervals, or full splits >= 0.8 mi for continuous runs)
  const isStaleSplitMsg = (text: string) =>
    /not included in this summary sync|summary sync.*split|no per-mile splits|per-mile splits are not/i.test(text);

  const displayWell = [...debrief.well];
  const displayBad = debrief.bad.filter((b) => !(splits.length > 0 && isStaleSplitMsg(`${b.title} ${b.detail}`)));
  const displayFixes = debrief.fixes.filter(
    (f) => !(splits.length > 0 && isStaleSplitMsg(`${f.action} ${f.target}`))
  );

  if (hasIntervalSplits) {
    const validReps = workSplits.filter((s) => s.pace_s_per_km != null && Number.isFinite(s.pace_s_per_km));
    if (validReps.length >= 2) {
      let fastest = validReps[0];
      let slowest = validReps[0];
      for (const r of validReps) {
        if (r.pace_s_per_km! < fastest.pace_s_per_km!) fastest = r;
        if (r.pace_s_per_km! > slowest.pace_s_per_km!) slowest = r;
      }
      const fastFmt = `${formatPace(fastest.pace_s_per_km!)}/km`;
      const slowFmt = `${formatPace(slowest.pace_s_per_km!)}/km`;
      displayWell.unshift({
        title: `Interval range: ${fastFmt} fastest rep`,
        detail: `${validReps.length} active reps ranged from ${fastFmt} (${fastest.distance_m} m) to ${slowFmt} (${slowest.distance_m} m).`,
      });
    }
  } else if (splits.length > 0) {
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
          detail: `Full splits stayed within ${spreadS}s/mi (${formatPace(fastest.pace_s_per_mi!)} on split ${fastest.label} to ${formatPace(slowest.pace_s_per_mi!)} on split ${slowest.label}).`,
        });
      } else if (deltaS <= -4) {
        displayWell.unshift({
          title: 'Negative split finish',
          detail: `Second half averaged ${formatPace(secondAvg)}/mi vs ${formatPace(firstAvg)}/mi early (fastest split ${fastest.label} at ${formatPace(fastest.pace_s_per_mi!)}/mi).`,
        });
      } else if (deltaS >= 8) {
        displayBad.unshift({
          title: 'Positive split fade',
          detail: `Slowed from ${formatPace(firstAvg)}/mi in the first half to ${formatPace(secondAvg)}/mi late (${spreadS}s/mi spread: split ${fastest.label} ${formatPace(fastest.pace_s_per_mi!)}/mi vs split ${slowest.label} ${formatPace(slowest.pace_s_per_mi!)}/mi).`,
        });
        displayFixes.unshift({
          action: `Open closer to average pace instead of surging split ${fastest.label}`,
          target: `${formatPace(Math.round(avgPaceS))}/mi through mile 1`,
        });
      } else {
        displayBad.unshift({
          title: 'Mile-to-mile pace swing',
          detail: `${spreadS}s/mi spread between split ${fastest.label} (${formatPace(fastest.pace_s_per_mi!)}/mi) and split ${slowest.label} (${formatPace(slowest.pace_s_per_mi!)}/mi).`,
        });
        displayFixes.unshift({
          action: 'Smooth out effort surges across rolling splits',
          target: 'Split spread <= 12s/mi',
        });
      }
    }
  }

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
        ? workSplits.map((r, i) => ({
            rep: i + 1,
            distance_m: r.distance_m,
            time: fmtDurShort(r.duration_s),
            pace_per_km: r.pace_s_per_km ? `${formatPace(r.pace_s_per_km)}/km` : '—',
            avg_hr: r.avg_hr,
          }))
        : splits.slice(0, 12).map((s) => ({
            split: s.label,
            distance: useMetricSplits ? `${s.distance_m}m` : `${s.distance_mi.toFixed(2)} mi`,
            pace: useMetricSplits
              ? s.pace_s_per_km ? `${formatPace(s.pace_s_per_km)}/km` : '—'
              : s.pace_s_per_mi ? `${formatPace(s.pace_s_per_mi)}/mi` : '—',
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
              category: debrief.categoryLabel,
              distanceFormatted: useMetricSplits
                ? `${debrief.distKm.toFixed(2)} km`
                : `${debrief.distMi.toFixed(2)} mi`,
              durationFormatted: formatTime(ds?.duration_s ?? activity.duration_s),
              avgPaceFormatted:
                intervals?.work_pace_s_per_km && useMetricSplits
                  ? `${formatPace(intervals.work_pace_s_per_km)}/km (work reps)`
                  : useMetricSplits
                    ? debrief.paceKmFmt
                    : debrief.paceFmt,
              avgHr: activity.avg_hr,
              maxHr: activity.max_hr,
              trainingEffectLabel: formattedTeLabel,
              workReps: intervals ? intervals.work_count : null,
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

  const workPacePrimary =
    intervals && intervals.work_pace_s_per_km && intervals.work_pace_s_per_mi
      ? useMetricSplits
        ? `${formatPace(intervals.work_pace_s_per_km)}/km`
        : `${formatPace(intervals.work_pace_s_per_mi)}/mi`
      : null;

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

          {/* Primary Summary Strip — highlights fast Work Rep Pace on intervals while keeping full totals */}
          <div className="flex flex-wrap items-start gap-x-8 gap-y-4 rounded-xl border border-white/[0.11] bg-[#18202E] px-5 py-4">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[#94A3B8]">Total Distance</div>
              <div className="mt-1 text-2xl font-semibold leading-tight tabular-nums text-[#F8FAFC] whitespace-nowrap">
                {useMetricSplits
                  ? `${debrief.distKm.toFixed(2)} km`
                  : `${debrief.distMi.toFixed(2)} mi`}
              </div>
              {intervals && (
                <div className="mt-0.5 text-[11px] tabular-nums text-[#CBD5E1]">
                  {(intervals.work_distance_m / 1000).toFixed(2)} km work · {intervals.work_count} reps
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
                {workPacePrimary ?? (useMetricSplits ? debrief.paceKmFmt : debrief.paceFmt)}
              </div>
              {workPacePrimary && (
                <div className="mt-0.5 text-[11px] tabular-nums text-[#94A3B8]">
                  Overall {useMetricSplits ? debrief.paceKmFmt : debrief.paceFmt} w/ rest
                </div>
              )}
            </div>

            <div className="min-w-0 sm:border-l sm:border-white/[0.11] sm:pl-8">
              <div className="text-[11px] font-medium text-[#94A3B8]">Total Time</div>
              <div className="mt-1 text-2xl font-semibold leading-tight tabular-nums text-[#F8FAFC] whitespace-nowrap">
                {formatTime(ds?.duration_s ?? activity.duration_s)}
              </div>
              {intervals && (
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

          {/* Synced Garmin-Style Telemetry Charts */}
          {timeseries.length > 0 && (
            <section className="space-y-3 border-t border-white/[0.11] pt-6">
              <h3 className="text-xs font-semibold text-[#F8FAFC]">Telemetry</h3>
              <ActivityTelemetryCharts
                timeseries={timeseries}
                distanceMi={debrief.distMi}
                useMetric={useMetricSplits}
              />
            </section>
          )}

          {/* Per-Split Table — Track in km/m (Work reps first), Road/XC in miles */}
          {splits.length > 0 && (
            <section className="space-y-3 border-t border-white/[0.11] pt-6">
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
                  {isTrack ? 'Track · Metric (m / km)' : useMetricSplits ? 'Kilometers' : 'Miles'}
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
                      <th scope="col" className="py-2 px-2 text-right font-medium">
                        Pace ({useMetricSplits ? '/km' : '/mi'})
                      </th>
                      <th scope="col" className="py-2 px-2 text-right font-medium">HR (avg/max)</th>
                      <th scope="col" className="py-2 px-2 text-right font-medium">Cad</th>
                      <th scope="col" className="py-2 pl-2 text-right font-medium">Pwr</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.08]">
                    {visibleSplits.map((s, rowIdx) => {
                      const isRestRow =
                        s.split_role === 'recovery' ||
                        s.split_role === 'rest' ||
                        s.split_role === 'cooldown';
                      const distText = useMetricSplits
                        ? s.distance_m < 1000
                          ? `${s.distance_m} m`
                          : `${(s.distance_m / 1000).toFixed(2)} km`
                        : `${s.distance_mi.toFixed(2)} mi`;
                      const paceVal = useMetricSplits
                        ? s.pace_s_per_km ?? (s.pace_s_per_mi != null ? s.pace_s_per_mi / 1.609344 : null)
                        : s.pace_s_per_mi;
                      return (
                        <tr key={`${s.index}-${rowIdx}`} className={isRestRow ? 'opacity-55' : ''}>
                          <td className="py-2.5 pr-3 text-[#F8FAFC] whitespace-nowrap">
                            <span className="font-semibold">
                              {hasIntervalSplits && splitFilter === 'work' ? rowIdx + 1 : s.label}
                            </span>
                            <span className="ml-2 text-[#CBD5E1]">{distText}</span>
                            {hasIntervalSplits && splitFilter === 'all' && s.split_role && s.split_role !== 'lap' && (
                              <span
                                className={`ml-2 rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${
                                  s.split_role === 'work'
                                    ? 'bg-[#1A9FFF]/20 text-[#1A9FFF]'
                                    : 'bg-white/[0.08] text-[#94A3B8]'
                                }`}
                              >
                                {s.split_role === 'recovery' ? 'Rec' : s.split_role}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#CBD5E1] whitespace-nowrap">
                            {fmtDurShort(s.duration_s)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-semibold text-[#1A9FFF] whitespace-nowrap">
                            {paceVal != null ? formatPace(paceVal) : '—'}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[#CBD5E1] whitespace-nowrap">
                            {s.avg_hr != null ? Math.round(s.avg_hr) : '—'}
                            {' / '}
                            {s.max_hr != null ? Math.round(s.max_hr) : '—'}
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
                    <span>Avg <strong className="text-[#F8FAFC]">{ds.avg_power_w != null ? `${Math.round(ds.avg_power_w)} W` : '—'}</strong></span>
                    <span>Norm <strong className="text-[#F8FAFC]">{ds.norm_power_w != null ? `${Math.round(ds.norm_power_w)} W` : '—'}</strong></span>
                    <span>Max <strong className="text-[#F8FAFC]">{ds.max_power_w != null ? `${Math.round(ds.max_power_w)} W` : '—'}</strong></span>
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

          {/* Full Garmin Stats Breakdown */}
          <section className="space-y-6 border-t border-white/[0.11] pt-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
                <h3 className="mb-1 text-xs font-semibold text-[#F8FAFC]">Training Effect &amp; Load</h3>
                <div className="divide-y divide-white/[0.08]">
                  <StatRow
                    label="Aerobic / Anaerobic TE"
                    value={`${(ds?.aerobic_te ?? activity.aerobic_te) != null ? (ds?.aerobic_te ?? activity.aerobic_te)!.toFixed(1) : '—'} / ${(ds?.anaerobic_te ?? activity.anaerobic_te) != null ? (ds?.anaerobic_te ?? activity.anaerobic_te)!.toFixed(1) : '—'}`}
                  />
                  <StatRow label="Primary benefit" value={formattedTeLabel} />
                  <StatRow
                    label="Training load"
                    value={ds?.activity_training_load != null ? String(Math.round(ds.activity_training_load)) : '—'}
                  />
                  <StatRow
                    label="Body Battery Δ"
                    value={ds?.diff_body_battery != null ? `${ds.diff_body_battery > 0 ? '+' : ''}${Math.round(ds.diff_body_battery)}` : '—'}
                  />
                  <StatRow
                    label="VO2max"
                    value={ds?.vo2max != null ? ds.vo2max.toFixed(1) : '—'}
                  />
                  <StatRow
                    label="Intensity min (mod/vig)"
                    value={`${ds?.moderate_intensity_min != null ? Math.round(ds.moderate_intensity_min) : '—'} / ${ds?.vigorous_intensity_min != null ? Math.round(ds.vigorous_intensity_min) : '—'}`}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
                <h3 className="mb-1 text-xs font-semibold text-[#F8FAFC]">Pacing &amp; Timing</h3>
                <div className="divide-y divide-white/[0.08]">
                  {workPacePrimary && (
                    <StatRow label="Work rep pace" value={workPacePrimary} />
                  )}
                  <StatRow
                    label={workPacePrimary ? 'Overall pace (w/ rest)' : 'Avg pace'}
                    value={ds?.avg_speed_mps != null ? speedToPaceFmt(ds.avg_speed_mps, useMetricSplits) : (useMetricSplits ? debrief.paceKmFmt : debrief.paceFmt)}
                  />
                  <StatRow label="GAP" value={speedToPaceFmt(ds?.gap_speed_mps, useMetricSplits)} />
                  <StatRow label="Max pace" value={speedToPaceFmt(ds?.max_speed_mps, useMetricSplits)} />
                  <StatRow
                    label="Moving / Timer / Elapsed"
                    value={`${fmtDurShort(ds?.moving_duration_s)} / ${fmtDurShort(ds?.duration_s ?? activity.duration_s)} / ${fmtDurShort(ds?.elapsed_duration_s)}`}
                  />
                  <StatRow
                    label="Fastest 1K / 1 mi / 5K"
                    value={`${fmtDurShort(ds?.fastest_1000_s)} / ${fmtDurShort(ds?.fastest_1609_s)} / ${fmtDurShort(ds?.fastest_5000_s)}`}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
                <h3 className="mb-1 text-xs font-semibold text-[#F8FAFC]">Running Dynamics</h3>
                <div className="divide-y divide-white/[0.08]">
                  <StatRow
                    label="Cadence (avg / max)"
                    value={`${(ds?.avg_cadence ?? activity.avg_cadence) != null ? Math.round((ds?.avg_cadence ?? activity.avg_cadence)!) : '—'} / ${ds?.max_cadence != null ? Math.round(ds.max_cadence) : '—'} spm`}
                  />
                  <StatRow
                    label="Stride length"
                    value={ds?.stride_length_m != null ? `${ds.stride_length_m.toFixed(2)} m` : debrief.estStrideM != null ? `~${debrief.estStrideM} m` : '—'}
                  />
                  <StatRow
                    label="Ground contact time"
                    value={ds?.ground_contact_time_ms != null ? `${Math.round(ds.ground_contact_time_ms)} ms` : '—'}
                  />
                  <StatRow
                    label="Vertical oscillation"
                    value={ds?.vertical_oscillation_cm != null ? `${ds.vertical_oscillation_cm.toFixed(1)} cm` : '—'}
                  />
                  <StatRow
                    label="Vertical ratio"
                    value={ds?.vertical_ratio_pct != null ? `${ds.vertical_ratio_pct.toFixed(1)}%` : '—'}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-white/[0.11] bg-[#18202E] p-4">
                <h3 className="mb-1 text-xs font-semibold text-[#F8FAFC]">Elevation, Weather &amp; Gear</h3>
                <div className="divide-y divide-white/[0.08]">
                  <StatRow
                    label="Elev gain / loss"
                    value={`${(ds?.elev_gain_ft ?? activity.elevation_gain_ft) != null ? `+${Math.round((ds?.elev_gain_ft ?? activity.elevation_gain_ft)!)}` : '—'} / ${ds?.elev_loss_ft != null ? `-${ds.elev_loss_ft}` : '—'} ft`}
                  />
                  <StatRow
                    label="Elev min / max"
                    value={`${ds?.min_elev_ft != null ? ds.min_elev_ft : '—'} / ${ds?.max_elev_ft != null ? ds.max_elev_ft : '—'} ft`}
                  />
                  <StatRow
                    label="Temp (feels like)"
                    value={weather?.temp_f != null ? `${Math.round(weather.temp_f)}°F${weather.apparent_temp_f != null ? ` (${Math.round(weather.apparent_temp_f)}°F)` : ''}` : '—'}
                  />
                  <StatRow
                    label="Humidity / Wind"
                    value={`${weather?.humidity_pct != null ? `${Math.round(weather.humidity_pct)}%` : '—'} / ${weather?.wind_mph != null ? `${Math.round(weather.wind_mph)} mph${weather.wind_dir ? ` ${weather.wind_dir}` : ''}` : '—'}`}
                  />
                  <StatRow
                    label="Calories / Sweat"
                    value={`${ds?.calories != null ? Math.round(ds.calories) : '—'} kcal / ${ds?.water_estimated_ml != null ? `${Math.round(ds.water_estimated_ml)} ml` : '—'}`}
                  />
                  <StatRow label="Shoe" value={ds?.gear_name ?? '—'} />
                </div>
              </div>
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
                <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
                  {coachMsgs.map((m, idx) => (
                    <div
                      key={idx}
                      className={
                        m.role === 'user'
                          ? 'ml-auto max-w-[85%] rounded-lg bg-[#1A9FFF]/18 border border-[#1A9FFF]/35 px-3 py-2 text-xs text-[#F8FAFC]'
                          : 'rounded-lg bg-[#111621] border border-white/[0.09] px-3 py-2.5 text-xs leading-relaxed text-[#CBD5E1]'
                      }
                    >
                      {m.role === 'user' ? (
                        m.content
                      ) : (
                        <ReactMarkdown>{m.content}</ReactMarkdown>
                      )}
                    </div>
                  ))}
                  {coachSending && (
                    <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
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
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={coachDraft}
                  onChange={(e) => setCoachDraft(e.target.value)}
                  placeholder="Ask about this run's splits, effort, or recovery..."
                  className="rk-focus flex-1 rounded-lg border border-white/[0.11] bg-[#111621] px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#94A3B8]"
                />
                <button
                  type="submit"
                  disabled={coachSending || !coachDraft.trim()}
                  className="rk-focus inline-flex items-center gap-1.5 rounded-lg bg-[#1A9FFF] px-3 py-2 text-xs font-semibold text-[#0B0F17] hover:opacity-90 disabled:opacity-40"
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
