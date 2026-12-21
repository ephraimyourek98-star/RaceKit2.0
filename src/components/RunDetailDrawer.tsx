import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Compass,
  Loader2,
  MessageSquareText,
  TrendingUp,
  X,
} from 'lucide-react';
import { formatPace, formatTime } from '../lib/predictionEngine';
import { analyzeRun } from '../lib/runAnalysis';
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
  { z: 1, name: 'Z1', desc: 'Recovery', color: '#85858b' },
  { z: 2, name: 'Z2', desc: 'Aerobic', color: '#4cc38a' },
  { z: 3, name: 'Z3', desc: 'Tempo', color: '#7c93c3' },
  { z: 4, name: 'Z4', desc: 'Threshold', color: '#d99b38' },
  { z: 5, name: 'Z5', desc: 'VO2 max', color: '#FF5A36' },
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

function speedToPaceFmt(mps: number | null | undefined): string {
  if (mps == null || !Number.isFinite(mps) || mps <= 0.5) return '—';
  return formatPace(1609.344 / mps);
}

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-xs">
      <span className="text-[#85858b]">{label}</span>
      <span className="font-mono font-medium tabular-nums text-[#ededed] text-right whitespace-nowrap">
        {value}
      </span>
    </div>
  );
}

export function RunDetailDrawer({
  activity,
  allActivities,
  health,
  zones,
  unitSystem,
  onClose,
  onSelectActivity,
  onAskCoach,
}: RunDetailDrawerProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [detail, setDetail] = useState<NormalizedActivityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const currentIdx = activity ? allActivities.findIndex((a) => a.id === activity.id) : -1;
  const prevRun = currentIdx >= 0 && currentIdx < allActivities.length - 1 ? allActivities[currentIdx + 1] : null;
  const nextRun = currentIdx > 0 ? allActivities[currentIdx - 1] : null;

  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [activity?.id]);

  // Fetch full activity detail + timeseries on demand when drawer opens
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
      else if (e.key === 'ArrowLeft' && prevRun) onSelectActivity(prevRun);
      else if (e.key === 'ArrowRight' && nextRun) onSelectActivity(nextRun);
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [activity, prevRun, nextRun, onClose, onSelectActivity]);

  if (!activity) return null;

  const debrief = analyzeRun(activity, { health, zones, allActivities });
  const isMetric = unitSystem === 'metric';

  const garminIdNum = activity.id.replace(/^garmin-/, '');
  const garminUrl =
    garminIdNum && !Number.isNaN(Number(garminIdNum)) && /^\d+$/.test(garminIdNum)
      ? `https://connect.garmin.com/modern/activity/${garminIdNum}`
      : null;

  const ds = detail?.summary ?? null;
  const splits = detail?.splits ?? [];
  const hrZones = detail?.hr_zones ?? [];
  const powerZones = detail?.power_zones ?? [];
  const weather = detail?.weather ?? null;
  const timeseries = detail?.timeseries ?? [];

  const totalHrZoneSec = hrZones.reduce((acc, z) => acc + z.secs_in_zone, 0);
  const totalPowerZoneSec = powerZones.reduce((acc, z) => acc + z.secs_in_zone, 0);

  const verdictColor =
    debrief.verdict === 'Strong' || debrief.verdict === 'Easy Win'
      ? 'text-sage'
      : debrief.verdict === 'Push Carefully'
        ? 'text-amber'
        : 'text-ink-secondary';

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

  const hasPower =
    ds && (ds.avg_power_w !== null || ds.norm_power_w !== null || ds.max_power_w !== null || totalPowerZoneSec > 0);

  // Override stale summary-sync split warnings when live per-mile splits are loaded
  const isStaleSplitMsg = (text: string) =>
    /not included in this summary sync|summary sync.*split|no per-mile splits|per-mile splits are not/i.test(text);

  const displayWell = [...debrief.well];
  const displayBad = debrief.bad.filter((b) => !(splits.length > 0 && isStaleSplitMsg(`${b.title} ${b.detail}`)));
  const displayFixes = debrief.fixes.filter(
    (f) => !(splits.length > 0 && isStaleSplitMsg(`${f.action} ${f.target}`))
  );

  if (splits.length > 0) {
    // Only compare full splits (>= 0.8 mi / 1280m) so stub end splits (e.g. 0.02 mi) never skew fade checks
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

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50"
      role="dialog"
      aria-modal="true"
      aria-label={`Run debrief for ${activity.name}`}
      data-testid="run-detail-drawer"
    >
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/70 rk-fade-in"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Drawer Panel — locked viewport flex column for reliable scrolling */}
      <aside className="rk-drawer-in fixed inset-y-0 right-0 z-10 flex h-[100dvh] w-full max-w-2xl flex-col border-l border-white/[0.08] bg-[#0f0f10]">
        {/* Header Bar */}
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-white/[0.08] bg-[#0f0f10] px-6 pt-4 pb-4">
          <div className="flex min-w-0 items-center gap-2 text-xs text-[#a1a1a6]">
            <span className="truncate">{niceDate}</span>
            <span className="text-[#85858b]">·</span>
            <span className="shrink-0 font-medium text-[#ededed]">{debrief.categoryLabel}</span>
            {detailLoading && (
              <span className="inline-flex shrink-0 items-center gap-1.5 text-[#85858b]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.5} />
                Loading detail
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => prevRun && onSelectActivity(prevRun)}
              disabled={!prevRun}
              aria-label="Older run"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-[#a1a1a6] transition-colors hover:bg-[#19191b] hover:text-[#ededed] disabled:opacity-30"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => nextRun && onSelectActivity(nextRun)}
              disabled={!nextRun}
              aria-label="Newer run"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-[#a1a1a6] transition-colors hover:bg-[#19191b] hover:text-[#ededed] disabled:opacity-30"
            >
              <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close run debrief"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-[#a1a1a6] transition-colors hover:bg-[#19191b] hover:text-[#ededed]"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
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
                <h2 className="break-words text-2xl font-medium leading-tight tracking-tight text-[#ededed]">
                  {activity.name}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[#a1a1a6]">
                  {debrief.headline}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-mono text-3xl font-medium leading-none tabular-nums text-[#ededed]">
                  {debrief.score}
                  <span className="ml-1 text-xs font-normal text-[#85858b]">/100</span>
                </div>
                <div className={`mt-1 text-xs font-medium leading-tight ${verdictColor}`}>{debrief.verdict}</div>
              </div>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-[#85858b]">{debrief.summary}</p>
          </div>

          {/* Primary Summary Strip — unclipped, generous width */}
          <div className="flex flex-wrap items-baseline gap-x-8 gap-y-4 border-y border-white/[0.08] pt-4 pb-4">
            <div className="min-w-0">
              <div className="text-[11px] leading-tight text-[#85858b]">Distance</div>
              <div className="mt-1 font-mono text-2xl font-semibold leading-tight tracking-tight tabular-nums text-[#ededed] whitespace-nowrap">
                {isMetric ? `${debrief.distKm.toFixed(2)} km` : `${debrief.distMi.toFixed(2)} mi`}
              </div>
            </div>
            <div className="min-w-0 sm:border-l sm:border-white/[0.08] sm:pl-8">
              <div className="text-[11px] leading-tight text-[#85858b]">Avg Pace</div>
              <div className="mt-1 font-mono text-2xl font-semibold leading-tight tracking-tight tabular-nums text-[#ededed] whitespace-nowrap">
                {isMetric ? debrief.paceKmFmt : debrief.paceFmt}
              </div>
            </div>
            <div className="min-w-0 sm:border-l sm:border-white/[0.08] sm:pl-8">
              <div className="text-[11px] leading-tight text-[#85858b]">Duration</div>
              <div className="mt-1 font-mono text-2xl font-semibold leading-tight tracking-tight tabular-nums text-[#ededed] whitespace-nowrap">
                {formatTime(ds?.duration_s ?? activity.duration_s)}
              </div>
            </div>
          </div>

          {detailError && (
            <p className="text-xs text-[#85858b]">
              Full Garmin detail unavailable right now ({detailError}). Showing summary sync data.
            </p>
          )}

          {/* GPS Route Map (prefers full-precision GPX routeTrack, falls back to timeseries) */}
          {((detail?.routeTrack?.length ?? 0) >= 2 || timeseries.length > 0) && (
            <ActivityRouteMap
              routeTrack={detail?.routeTrack}
              timeseries={timeseries}
              splits={splits}
            />
          )}

          {/* Synced Elevation / HR / Pace Charts */}
          {timeseries.length > 0 && (
            <section className="space-y-3 border-t border-white/[0.08] pt-6">
              <h3 className="text-xs font-medium text-[#ededed]">Telemetry</h3>
              <ActivityTelemetryCharts timeseries={timeseries} distanceMi={debrief.distMi} />
            </section>
          )}

          {/* Per-Split Table (lapDTOs) */}
          {splits.length > 0 && (
            <section className="space-y-3 border-t border-white/[0.08] pt-6">
              <div className="flex items-baseline justify-between">
                <h3 className="text-xs font-medium text-[#ededed]">Splits ({splits.length})</h3>
                <span className="font-mono text-[11px] tabular-nums text-[#85858b]">US units</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-left font-mono text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-white/[0.08] font-sans text-[#85858b]">
                      <th scope="col" className="pb-2 pr-3 font-normal">Split</th>
                      <th scope="col" className="pb-2 px-2 text-right font-normal">Pace</th>
                      <th scope="col" className="pb-2 px-2 text-right font-normal">GAP</th>
                      <th scope="col" className="pb-2 px-2 text-right font-normal">HR (avg/max)</th>
                      <th scope="col" className="pb-2 px-2 text-right font-normal">Elev (+/-)</th>
                      <th scope="col" className="pb-2 px-2 text-right font-normal">Cad</th>
                      <th scope="col" className="pb-2 pl-2 text-right font-normal">Pwr</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.06]">
                    {splits.map((s) => (
                      <tr key={s.index}>
                        <td className="py-2 pr-3 text-[#ededed] whitespace-nowrap">
                          {s.label}
                          <span className="ml-1.5 text-[#85858b]">{s.distance_mi.toFixed(2)} mi</span>
                        </td>
                        <td className="py-2 px-2 text-right font-medium text-[#ededed] whitespace-nowrap">
                          {s.pace_s_per_mi != null ? formatPace(s.pace_s_per_mi) : '—'}
                        </td>
                        <td className="py-2 px-2 text-right text-[#a1a1a6] whitespace-nowrap">
                          {s.gap_s_per_mi != null ? formatPace(s.gap_s_per_mi) : '—'}
                        </td>
                        <td className="py-2 px-2 text-right text-[#a1a1a6] whitespace-nowrap">
                          {s.avg_hr != null ? Math.round(s.avg_hr) : '—'}
                          {' / '}
                          {s.max_hr != null ? Math.round(s.max_hr) : '—'}
                        </td>
                        <td className="py-2 px-2 text-right text-[#85858b] whitespace-nowrap">
                          {s.elev_gain_ft != null ? `+${s.elev_gain_ft}` : '—'}
                          {' / '}
                          {s.elev_loss_ft != null ? `-${s.elev_loss_ft}` : '—'} ft
                        </td>
                        <td className="py-2 px-2 text-right text-[#a1a1a6] whitespace-nowrap">
                          {s.avg_cadence != null ? `${Math.round(s.avg_cadence)}` : '—'}
                        </td>
                        <td className="py-2 pl-2 text-right text-[#a1a1a6] whitespace-nowrap">
                          {s.avg_power_w != null ? `${Math.round(s.avg_power_w)} W` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Heart Rate & Power Zones */}
          {(hrZones.length > 0 || hasPower) && (
            <section className="space-y-4 border-t border-white/[0.08] pt-6">
              <h3 className="text-xs font-medium text-[#ededed]">Heart Rate &amp; Power Zones</h3>

              {hrZones.length > 0 && (
                <div className="space-y-2">
                  {hrZones.map((z) => {
                    const meta = ZONE_META.find((m) => m.z === z.zone_number) ?? {
                      name: `Z${z.zone_number}`,
                      desc: '',
                      color: '#85858b',
                    };
                    const pct = totalHrZoneSec > 0 ? (z.secs_in_zone / totalHrZoneSec) * 100 : 0;
                    return (
                      <div key={z.zone_number} className="grid grid-cols-[64px_1fr_72px] items-center gap-3 text-xs">
                        <span className="font-mono tabular-nums text-[#a1a1a6]">
                          {meta.name} {z.low_bpm > 0 ? `${z.low_bpm}+` : ''}
                        </span>
                        <div className="h-2 overflow-hidden rounded-sm bg-white/[0.06]">
                          <div
                            className="h-full transition-all"
                            style={{ width: `${Math.max(pct, z.secs_in_zone > 0 ? 1 : 0)}%`, backgroundColor: meta.color }}
                          />
                        </div>
                        <span className="text-right font-mono tabular-nums text-[#ededed]">
                          {fmtDurShort(z.secs_in_zone)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {hasPower && ds && (
                <div className="space-y-2 pt-2">
                  <div className="flex flex-wrap gap-x-6 gap-y-1 font-mono text-xs tabular-nums text-[#a1a1a6]">
                    <span>Avg <strong className="text-[#ededed]">{ds.avg_power_w != null ? `${Math.round(ds.avg_power_w)} W` : '—'}</strong></span>
                    <span>Norm <strong className="text-[#ededed]">{ds.norm_power_w != null ? `${Math.round(ds.norm_power_w)} W` : '—'}</strong></span>
                    <span>Max <strong className="text-[#ededed]">{ds.max_power_w != null ? `${Math.round(ds.max_power_w)} W` : '—'}</strong></span>
                  </div>
                  {powerZones.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      {powerZones.map((pz) => {
                        const pct = totalPowerZoneSec > 0 ? (pz.secs_in_zone / totalPowerZoneSec) * 100 : 0;
                        return (
                          <div key={pz.zone_number} className="grid grid-cols-[64px_1fr_72px] items-center gap-3 text-xs">
                            <span className="font-mono tabular-nums text-[#85858b]">P{pz.zone_number}</span>
                            <div className="h-1.5 overflow-hidden rounded-sm bg-white/[0.06]">
                              <div className="h-full bg-[#7c93c3]" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="text-right font-mono tabular-nums text-[#a1a1a6]">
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
          <section className="space-y-6 border-t border-white/[0.08] pt-6">
            <div className="grid grid-cols-1 gap-x-8 gap-y-6 sm:grid-cols-2">
              {/* Training Effect & Load */}
              <div>
                <h3 className="mb-1 text-xs font-medium text-[#ededed]">Training Effect &amp; Load</h3>
                <div className="divide-y divide-white/[0.06]">
                  <StatRow
                    label="Aerobic / Anaerobic TE"
                    value={`${(ds?.aerobic_te ?? activity.aerobic_te) != null ? (ds?.aerobic_te ?? activity.aerobic_te)!.toFixed(1) : '—'} / ${(ds?.anaerobic_te ?? activity.anaerobic_te) != null ? (ds?.anaerobic_te ?? activity.anaerobic_te)!.toFixed(1) : '—'}`}
                  />
                  <StatRow label="Effect label" value={ds?.te_label ?? '—'} />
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

              {/* Pacing & Timing */}
              <div>
                <h3 className="mb-1 text-xs font-medium text-[#ededed]">Pacing &amp; Timing</h3>
                <div className="divide-y divide-white/[0.06]">
                  <StatRow
                    label="Avg pace"
                    value={ds?.avg_speed_mps != null ? speedToPaceFmt(ds.avg_speed_mps) : debrief.paceFmt}
                  />
                  <StatRow label="GAP" value={speedToPaceFmt(ds?.gap_speed_mps)} />
                  <StatRow label="Max pace" value={speedToPaceFmt(ds?.max_speed_mps)} />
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

              {/* Running Dynamics */}
              <div>
                <h3 className="mb-1 text-xs font-medium text-[#ededed]">Running Dynamics</h3>
                <div className="divide-y divide-white/[0.06]">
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

              {/* Elevation, Weather & Gear */}
              <div>
                <h3 className="mb-1 text-xs font-medium text-[#ededed]">Elevation, Weather &amp; Gear</h3>
                <div className="divide-y divide-white/[0.06]">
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
                    label="Humidity / Dew point"
                    value={`${weather?.humidity_pct != null ? `${Math.round(weather.humidity_pct)}%` : '—'} / ${weather?.dew_point_f != null ? `${Math.round(weather.dew_point_f)}°F` : '—'}`}
                  />
                  <StatRow
                    label="Wind"
                    value={weather?.wind_mph != null ? `${Math.round(weather.wind_mph)} mph${weather.wind_dir ? ` ${weather.wind_dir}` : ''}` : '—'}
                  />
                  <StatRow label="Condition" value={weather?.condition ?? '—'} />
                  <StatRow
                    label="Calories (BMR)"
                    value={ds?.calories != null ? `${Math.round(ds.calories)}${ds.bmr_calories != null ? ` (${Math.round(ds.bmr_calories)})` : ''}` : '—'}
                  />
                  <StatRow
                    label="Sweat loss / Steps"
                    value={`${ds?.water_estimated_ml != null ? `${Math.round(ds.water_estimated_ml)} ml` : '—'} / ${ds?.steps != null ? Math.round(ds.steps).toLocaleString() : '—'}`}
                  />
                  <StatRow label="Shoe" value={ds?.gear_name ?? '—'} />
                </div>
              </div>
            </div>
          </section>

          {/* Coaching Sections */}
          <div className="space-y-6">
            <section className="border-t border-white/[0.08] pt-6">
              <div className="flex items-center gap-2 text-xs font-medium text-[#ededed]">
                <Check className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
                <span>What you did well</span>
              </div>
              <div className="mt-3 space-y-3">
                {displayWell.map((w) => (
                  <div key={w.title}>
                    <div className="text-sm font-medium text-[#ededed]">{w.title}</div>
                    <p className="mt-1 text-xs leading-relaxed text-[#a1a1a6]">{w.detail}</p>
                  </div>
                ))}
              </div>
            </section>

            <section className="border-t border-white/[0.08] pt-6">
              <div className="flex items-center gap-2 text-xs font-medium text-[#ededed]">
                <AlertTriangle className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
                <span>Where to improve</span>
              </div>
              <div className="mt-3 space-y-3">
                {displayBad.map((b) => (
                  <div key={b.title}>
                    <div className="text-sm font-medium text-[#ededed]">{b.title}</div>
                    <p className="mt-1 text-xs leading-relaxed text-[#a1a1a6]">{b.detail}</p>
                  </div>
                ))}
              </div>
            </section>

            {displayFixes.length > 0 && (
              <section className="border-t border-white/[0.08] pt-6">
                <div className="flex items-center gap-2 text-xs font-medium text-[#ededed]">
                  <Compass className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
                  <span>How to fix it</span>
                </div>
                <div className="mt-3 space-y-2.5">
                  {displayFixes.map((f) => (
                    <div key={f.action} className="border-l-2 border-[#FF5A36]/60 pl-3 py-0.5">
                      <div className="text-sm font-medium text-[#ededed]">{f.action}</div>
                      <div className="mt-0.5 font-mono text-xs tabular-nums text-[#FF5A36]">
                        Target · {f.target}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="border-t border-white/[0.08] pt-6">
              <div className="flex items-center gap-2 text-xs font-medium text-[#ededed]">
                <TrendingUp className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
                <span>What it helped</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.helped.map((h) => (
                  <div key={h.system}>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-[#ededed]">{h.system}</span>
                      <span className="text-xs font-medium text-[#7c93c3]">
                        {h.level.charAt(0).toUpperCase() + h.level.slice(1).toLowerCase()}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[#a1a1a6]">{h.impact}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {splits.length === 0 && !detailLoading && (
            <p className="border-t border-white/[0.08] pt-5 text-xs leading-relaxed text-[#85858b]">
              Coaching feedback is computed from this run&apos;s summary metrics.
            </p>
          )}
        </div>

        {/* Bottom Action Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-white/[0.08] bg-[#0f0f10] px-6 py-4">
          {garminUrl ? (
            <a
              href={garminUrl}
              target="_blank"
              rel="noreferrer"
              className="rk-focus inline-flex items-center gap-2 rounded-lg py-1 text-xs font-medium text-[#a1a1a6] transition-colors hover:text-[#ededed]"
            >
              <span>Open in Garmin Connect</span>
              <ArrowUpRight className="h-4 w-4" strokeWidth={1.5} />
            </a>
          ) : (
            <span className="text-xs text-[#85858b]">{activity.source_label}</span>
          )}
          <button
            type="button"
            onClick={() => {
              onAskCoach(debrief.coachPrompt);
              onClose();
            }}
            className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#FF5A36] px-4 py-2 text-xs font-medium text-[#0f0f10] transition-opacity hover:opacity-90 active:scale-[0.98]"
          >
            <MessageSquareText className="h-4 w-4" strokeWidth={1.5} />
            <span>Ask coach</span>
          </button>
        </div>
      </aside>
    </div>,
    document.body
  );
}
