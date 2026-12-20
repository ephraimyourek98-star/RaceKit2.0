import { useEffect, useRef } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Compass,
  MessageSquareText,
  TrendingUp,
  X,
} from 'lucide-react';
import { formatTime } from '../lib/predictionEngine';
import { analyzeRun } from '../lib/runAnalysis';
import type { HealthSnapshot, TrainingZones, WatchActivity } from '../lib/types';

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
  const currentIdx = activity ? allActivities.findIndex((a) => a.id === activity.id) : -1;
  const prevRun = currentIdx >= 0 && currentIdx < allActivities.length - 1 ? allActivities[currentIdx + 1] : null;
  const nextRun = currentIdx > 0 ? allActivities[currentIdx - 1] : null;

  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, [activity?.id]);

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

  const garminIdNum = activity.id.replace('garmin-', '');
  const garminUrl =
    garminIdNum && !Number.isNaN(Number(garminIdNum)) && /^\d+$/.test(garminIdNum)
      ? `https://connect.garmin.com/modern/activity/${garminIdNum}`
      : null;

  const verdictColor =
    debrief.verdict === 'Strong' || debrief.verdict === 'Easy Win'
      ? 'text-sage'
      : debrief.verdict === 'Push Carefully'
        ? 'text-amber'
        : 'text-ink-secondary';

  const primaryStats = [
    {
      label: 'Distance',
      value: isMetric ? `${debrief.distKm.toFixed(2)} km` : `${debrief.distMi.toFixed(2)} mi`,
      sub: isMetric ? `${debrief.distMi.toFixed(2)} mi` : `${debrief.distKm.toFixed(2)} km`,
    },
    {
      label: 'Avg pace',
      value: isMetric ? debrief.paceKmFmt : debrief.paceFmt,
      sub: isMetric ? debrief.paceFmt : debrief.paceKmFmt,
    },
    {
      label: 'Duration',
      value: formatTime(activity.duration_s),
      sub: activity.activity_type,
    },
  ];

  const secondaryStats = [
    {
      label: 'Elevation gain',
      value:
        activity.elevation_gain_ft == null
          ? '—'
          : isMetric
            ? `+${Math.round(activity.elevation_gain_ft * 0.3048)} m`
            : `+${Math.round(activity.elevation_gain_ft)} ft`,
      sub:
        activity.elevation_gain_ft == null
          ? 'Not recorded'
          : isMetric
            ? `${debrief.elevPerKmM} m/km`
            : `${debrief.elevPerMiFt} ft/mi`,
    },
    {
      label: 'Avg heart rate',
      value: activity.avg_hr != null ? `${activity.avg_hr} bpm` : '—',
      sub: debrief.zoneLabel
        ? debrief.pctMaxHr != null
          ? `${debrief.zoneLabel} · ${debrief.pctMaxHr}% max`
          : debrief.zoneLabel
        : debrief.pctMaxHr != null
          ? `${debrief.pctMaxHr}% of max`
          : 'Not recorded',
    },
    {
      label: 'Max heart rate',
      value: activity.max_hr != null ? `${activity.max_hr} bpm` : '—',
      sub: activity.max_hr != null ? 'Peak recorded' : 'Not recorded',
    },
    {
      label: 'Cadence',
      value: activity.avg_cadence != null ? `${activity.avg_cadence} spm` : '—',
      sub: debrief.estStrideM != null ? `~${debrief.estStrideM} m stride` : '—',
    },
    {
      label: 'Training effect',
      value:
        activity.aerobic_te != null || activity.anaerobic_te != null
          ? `${activity.aerobic_te != null ? activity.aerobic_te.toFixed(1) : '—'} / ${
              activity.anaerobic_te != null ? activity.anaerobic_te.toFixed(1) : '—'
            }`
          : '—',
      sub: activity.aerobic_te != null || activity.anaerobic_te != null ? 'Aerobic / anaerobic' : 'Not synced',
    },
  ];

  const niceDate = (() => {
    try {
      const d = new Date(`${activity.date}T12:00:00`);
      if (Number.isNaN(d.getTime())) return activity.date || '—';
      return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    } catch {
      return activity.date || '—';
    }
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Run debrief for ${activity.name}`}
      data-testid="run-detail-drawer"
    >
      {/* Backdrop */}
      <div
        className="bg-black/70 rk-fade-in fixed inset-0"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Drawer Panel */}
      <aside className="rk-drawer-in relative z-10 flex h-full w-full max-w-xl flex-col border-l border-hairline bg-canvas">
        {/* Top bar */}
        <div className="flex items-center justify-between gap-4 border-b border-hairline px-6 py-4">
          <div className="flex min-w-0 items-center gap-2 text-xs text-ink-secondary">
            <span className="truncate">{niceDate}</span>
            <span className="text-ink-muted">·</span>
            <span className="shrink-0 font-medium text-ink">{debrief.categoryLabel}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <div className="mr-2 hidden items-center gap-1 sm:flex">
              <kbd className="rk-keycap">←</kbd>
              <kbd className="rk-keycap">→</kbd>
            </div>
            <button
              type="button"
              onClick={() => prevRun && onSelectActivity(prevRun)}
              disabled={!prevRun}
              aria-label="Older run"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-ink-secondary transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-surface-raised hover:text-ink active:scale-[0.98] disabled:opacity-30"
            >
              <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              onClick={() => nextRun && onSelectActivity(nextRun)}
              disabled={!nextRun}
              aria-label="Newer run"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-ink-secondary transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-surface-raised hover:text-ink active:scale-[0.98] disabled:opacity-30"
            >
              <ArrowRight className="h-4 w-4" strokeWidth={1.5} />
            </button>
            <span className="mx-2 hidden sm:inline-flex">
              <kbd className="rk-keycap">Esc</kbd>
            </span>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close run debrief"
              className="rk-focus flex h-8 w-8 items-center justify-center rounded-lg text-ink-secondary transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-surface-raised hover:text-ink active:scale-[0.98]"
            >
              <X className="h-4 w-4" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div ref={scrollContainerRef} className="flex-1 space-y-8 overflow-y-auto px-6 py-6">
          {/* Hero Verdict */}
          <div>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-2xl font-medium text-ink">{activity.name}</h2>
                <p className="mt-2 text-base font-normal leading-relaxed text-ink-secondary">
                  {debrief.headline}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-mono text-3xl font-medium tabular-nums text-ink">
                  {debrief.score}
                  <span className="ml-1 text-xs font-normal text-ink-muted">/ 100</span>
                </div>
                <div className={`mt-1 text-xs font-medium ${verdictColor}`}>{debrief.verdict}</div>
              </div>
            </div>
            <p className="mt-3 text-sm leading-relaxed text-ink-secondary">{debrief.summary}</p>
          </div>

          {/* Run Telemetry — primary 3-col above secondary 5-item grid */}
          <div>
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-medium text-ink-muted">Run telemetry</span>
              <span className="text-xs text-ink-muted">{activity.source_label}</span>
            </div>

            <div className="grid grid-cols-3 gap-4 border-t border-hairline py-5">
              {primaryStats.map((s) => (
                <div key={s.label} className="min-w-0">
                  <div className="text-xs text-ink-muted">{s.label}</div>
                  <div className="mt-1 font-mono text-xl font-medium tabular-nums text-ink sm:text-2xl">
                    {s.value}
                  </div>
                  <div className="mt-1 truncate text-xs tabular-nums text-ink-muted">{s.sub}</div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-y border-hairline py-5 sm:grid-cols-3">
              {secondaryStats.map((s, idx) => (
                <div key={s.label} className={idx === 4 ? 'col-span-2 sm:col-span-2' : undefined}>
                  <div className="text-xs text-ink-muted">{s.label}</div>
                  <div className="mt-1 font-mono text-base font-medium tabular-nums text-ink">
                    {s.value}
                  </div>
                  <div className="mt-1 text-xs tabular-nums text-ink-muted">{s.sub}</div>
                </div>
              ))}
            </div>

            {/* Single 5-segment effort zone track */}
            {debrief.zoneIndex != null && (
              <div className="mt-5">
                <div className="mb-2 flex items-center justify-between text-xs">
                  <span className="text-ink-muted">Primary effort zone</span>
                  <span className="font-medium text-ink">{debrief.zoneLabel}</span>
                </div>
                <div className="flex h-2 w-full gap-1 overflow-hidden rounded-[4px] bg-[rgba(237,237,237,0.04)]">
                  {ZONE_META.map((zm) => {
                    const active = debrief.zoneIndex === zm.z;
                    return (
                      <div
                        key={zm.z}
                        className="h-full flex-1 transition-colors duration-150 ease-[var(--ease-rk)]"
                        style={{
                          backgroundColor: active ? zm.color : 'rgba(237, 237, 237, 0.08)',
                        }}
                      />
                    );
                  })}
                </div>
                <div className="mt-2 grid grid-cols-5 gap-1">
                  {ZONE_META.map((zm) => {
                    const active = debrief.zoneIndex === zm.z;
                    return (
                      <div
                        key={zm.z}
                        className={`flex justify-between font-mono text-xs tabular-nums ${
                          active ? 'font-medium text-ink' : 'text-ink-muted'
                        }`}
                      >
                        <span>{zm.name}</span>
                        <span className="hidden font-sans font-normal sm:inline">{zm.desc}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Coaching Sections */}
          <div className="space-y-6">
            <section className="border-t border-hairline pt-6">
              <div className="flex items-center gap-2 text-xs font-medium text-ink">
                <Check className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
                <span>What you did well</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.well.map((w) => (
                  <div key={w.title}>
                    <div className="text-sm font-medium text-ink">{w.title}</div>
                    <p className="mt-1 text-xs leading-relaxed text-ink-secondary">{w.detail}</p>
                  </div>
                ))}
              </div>
            </section>

            <section className="border-t border-hairline pt-6">
              <div className="flex items-center gap-2 text-xs font-medium text-ink">
                <AlertTriangle className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
                <span>Where to improve</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.bad.map((b) => (
                  <div key={b.title}>
                    <div className="text-sm font-medium text-ink">{b.title}</div>
                    <p className="mt-1 text-xs leading-relaxed text-ink-secondary">{b.detail}</p>
                  </div>
                ))}
              </div>
            </section>

            <section className="border-t border-hairline pt-6">
              <div className="flex items-center gap-2 text-xs font-medium text-ink">
                <Compass className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
                <span>How to fix it</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.fixes.map((f) => (
                  <div
                    key={f.action}
                    className="rounded-xl border border-hairline bg-surface px-4 py-3"
                  >
                    <div className="text-sm font-medium text-ink">{f.action}</div>
                    <div className="mt-1 font-mono text-xs tabular-nums text-accent">
                      Target · {f.target}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="border-t border-hairline pt-6">
              <div className="flex items-center gap-2 text-xs font-medium text-ink">
                <TrendingUp className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
                <span>What it helped</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.helped.map((h) => (
                  <div key={h.system}>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-ink">{h.system}</span>
                      <span className="text-xs font-medium text-sleep">
                        {h.level.charAt(0).toUpperCase() + h.level.slice(1).toLowerCase()}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-ink-secondary">{h.impact}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <p className="border-t border-hairline pt-5 text-xs leading-relaxed text-ink-muted">
            Coaching feedback is computed directly from this run’s distance, pace, heart rate, elevation, cadence, and recovery context. Per-mile splits aren’t returned by summary sync.
          </p>
        </div>

        {/* Bottom Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-hairline bg-canvas px-6 py-4">
          {garminUrl ? (
            <a
              href={garminUrl}
              target="_blank"
              rel="noreferrer"
              className="rk-focus inline-flex items-center gap-2 rounded-lg py-1 text-xs font-medium text-ink-secondary transition-colors duration-150 ease-[var(--ease-rk)] hover:text-ink"
            >
              <span>Open in Garmin Connect</span>
              <ArrowUpRight className="h-4 w-4" strokeWidth={1.5} />
            </a>
          ) : (
            <span className="text-xs text-ink-muted">{activity.source_label}</span>
          )}
          <button
            type="button"
            onClick={() => {
              onAskCoach(debrief.coachPrompt);
              onClose();
            }}
            className="rk-focus inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-[#0f0f10] transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98]"
          >
            <MessageSquareText className="h-4 w-4" strokeWidth={1.5} />
            <span>Ask coach</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
