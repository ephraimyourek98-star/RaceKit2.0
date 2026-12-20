import { useEffect } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  Compass,
  MessageSquareText,
  Sparkles,
  TrendingUp,
  AlertTriangle,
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
  { z: 1, name: 'Z1', desc: 'Recovery', color: '#71717A' },
  { z: 2, name: 'Z2', desc: 'Aerobic', color: '#34C77B' },
  { z: 3, name: 'Z3', desc: 'Tempo', color: '#7C93C3' },
  { z: 4, name: 'Z4', desc: 'Threshold', color: '#F0A535' },
  { z: 5, name: 'Z5', desc: 'VO2 Max', color: '#FF5A36' },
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
  const currentIdx = activity ? allActivities.findIndex((a) => a.id === activity.id) : -1;
  const prevRun = currentIdx >= 0 && currentIdx < allActivities.length - 1 ? allActivities[currentIdx + 1] : null;
  const nextRun = currentIdx > 0 ? allActivities[currentIdx - 1] : null;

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
      ? 'text-[#34C77B]'
      : debrief.verdict === 'Push Carefully'
        ? 'text-[#F0A535]'
        : 'text-[#F5F5F7]';

  const stats = [
    {
      label: 'Distance',
      value: isMetric ? `${debrief.distKm.toFixed(2)} km` : `${debrief.distMi.toFixed(2)} mi`,
      sub: isMetric ? `${debrief.distMi.toFixed(2)} mi` : `${debrief.distKm.toFixed(2)} km`,
    },
    {
      label: 'Duration',
      value: formatTime(activity.duration_s),
      sub: activity.activity_type,
    },
    {
      label: 'Avg Pace',
      value: isMetric ? debrief.paceKmFmt : debrief.paceFmt,
      sub: isMetric ? debrief.paceFmt : debrief.paceKmFmt,
    },
    {
      label: 'Elevation Gain',
      value: isMetric
        ? `+${Math.round((activity.elevation_gain_ft ?? 0) * 0.3048)} m`
        : `+${Math.round(activity.elevation_gain_ft ?? 0)} ft`,
      sub: isMetric ? `${debrief.elevPerKmM} m/km` : `${debrief.elevPerMiFt} ft/mi`,
    },
    {
      label: 'Avg Heart Rate',
      value: activity.avg_hr != null ? `${activity.avg_hr} bpm` : '—',
      sub: debrief.pctMaxHr != null ? `${debrief.pctMaxHr}% of max` : 'Not recorded',
    },
    {
      label: 'Max Heart Rate',
      value: activity.max_hr != null ? `${activity.max_hr} bpm` : '—',
      sub: debrief.zoneLabel ?? '—',
    },
    {
      label: 'Cadence',
      value: activity.avg_cadence != null ? `${activity.avg_cadence} spm` : '—',
      sub: debrief.estStrideM != null ? `~${debrief.estStrideM} m stride` : '—',
    },
    {
      label: 'Training Effect',
      value:
        activity.aerobic_te != null || activity.anaerobic_te != null
          ? `${activity.aerobic_te != null ? activity.aerobic_te.toFixed(1) : '—'} / ${
              activity.anaerobic_te != null ? activity.anaerobic_te.toFixed(1) : '—'
            }`
          : '—',
      sub: activity.aerobic_te != null || activity.anaerobic_te != null ? 'Aero / Anaero' : 'Not in sync',
    },
  ];

  const niceDate = (() => {
    try {
      const d = new Date(`${activity.date}T12:00:00`);
      return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
    } catch {
      return activity.date;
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
        className="rk-fade-in fixed inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Drawer Panel */}
      <aside className="rk-drawer-in relative z-10 flex h-full w-full max-w-xl flex-col border-l border-white/[0.08] bg-[#0D0D10] shadow-2xl">
        {/* Top bar */}
        <div className="flex items-center justify-between border-b border-white/[0.07] px-6 py-4">
          <div className="flex items-center gap-2 text-xs text-[#A1A1AA]">
            <span>{niceDate}</span>
            <span className="text-white/20">·</span>
            <span className="font-medium text-[#F5F5F7]">{debrief.categoryLabel}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => prevRun && onSelectActivity(prevRun)}
              disabled={!prevRun}
              aria-label="Older run"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-30"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => nextRun && onSelectActivity(nextRun)}
              disabled={!nextRun}
              aria-label="Newer run"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#A1A1AA] transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-30"
            >
              <ArrowRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close run debrief"
              className="ml-1 flex h-8 w-8 items-center justify-center rounded-full text-[#A1A1AA] transition-colors hover:bg-white/[0.08] hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-8">
          {/* Hero Verdict */}
          <div>
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-2xl font-bold tracking-tight text-[#F5F5F7]">{activity.name}</h2>
                <p className="mt-2 font-editorial text-xl italic leading-snug text-[#D4D4D8]">
                  “{debrief.headline}”
                </p>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-mono text-3xl font-semibold tabular-nums text-[#F5F5F7]">
                  {debrief.score}
                </div>
                <div className={`text-[11px] font-medium ${verdictColor}`}>{debrief.verdict}</div>
              </div>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[#A1A1AA]">{debrief.summary}</p>
          </div>

          {/* All Run Stats — clean hairline grid, zero box soup */}
          <div>
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                Run Telemetry
              </span>
              <span className="text-[11px] text-[#71717A]">{activity.source_label}</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-5 border-y border-white/[0.07] py-5">
              {stats.map((s) => (
                <div key={s.label}>
                  <div className="text-[11px] text-[#71717A]">{s.label}</div>
                  <div className="mt-1 font-mono text-base font-semibold tabular-nums text-[#F5F5F7]">
                    {s.value}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#71717A]">{s.sub}</div>
                </div>
              ))}
            </div>

            {/* Effort Zone Spectrum */}
            {debrief.zoneIndex != null && (
              <div className="mt-5">
                <div className="mb-2 flex items-center justify-between text-[11px]">
                  <span className="text-[#71717A]">Effort Distribution Anchor</span>
                  <span className="font-medium text-[#F5F5F7]">{debrief.zoneLabel}</span>
                </div>
                <div className="grid grid-cols-5 gap-1.5">
                  {ZONE_META.map((zm) => {
                    const active = debrief.zoneIndex === zm.z;
                    return (
                      <div key={zm.z} className="space-y-1.5">
                        <div
                          className="h-1.5 rounded-full transition-opacity"
                          style={{
                            backgroundColor: zm.color,
                            opacity: active ? 1 : 0.18,
                          }}
                        />
                        <div
                          className={`flex justify-between text-[10px] font-mono ${
                            active ? 'text-[#F5F5F7] font-semibold' : 'text-[#52525B]'
                          }`}
                        >
                          <span>{zm.name}</span>
                          <span className="hidden sm:inline font-sans font-normal">{zm.desc}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 4 Coaching Sections */}
          <div className="space-y-7">
            {/* 01 · What You Did Well */}
            <section className="border-l-2 border-[#34C77B] pl-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F5F5F7]">
                <Check className="h-3.5 w-3.5 text-[#34C77B]" />
                <span>What you did well</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.well.map((w) => (
                  <div key={w.title}>
                    <div className="text-[13px] font-semibold text-[#F5F5F7]">{w.title}</div>
                    <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#A1A1AA]">{w.detail}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* 02 · What Could Be Better */}
            <section className="border-l-2 border-[#F0A535] pl-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F5F5F7]">
                <AlertTriangle className="h-3.5 w-3.5 text-[#F0A535]" />
                <span>What you did wrong / could be better</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.bad.map((b) => (
                  <div key={b.title}>
                    <div className="text-[13px] font-semibold text-[#F5F5F7]">{b.title}</div>
                    <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#A1A1AA]">{b.detail}</p>
                  </div>
                ))}
              </div>
            </section>

            {/* 03 · How To Fix It */}
            <section className="border-l-2 border-[#FF5A36] pl-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F5F5F7]">
                <Compass className="h-3.5 w-3.5 text-[#FF5A36]" />
                <span>How to fix it</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.fixes.map((f) => (
                  <div key={f.action} className="rounded-xl bg-[#16161A] px-3.5 py-2.5">
                    <div className="text-[13px] font-medium text-[#F5F5F7]">{f.action}</div>
                    <div className="mt-1 font-mono text-[11px] text-[#FF8A70]">Target · {f.target}</div>
                  </div>
                ))}
              </div>
            </section>

            {/* 04 · What It Helped */}
            <section className="border-l-2 border-[#7C93C3] pl-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F5F5F7]">
                <TrendingUp className="h-3.5 w-3.5 text-[#7C93C3]" />
                <span>What it helped</span>
              </div>
              <div className="mt-3 space-y-3">
                {debrief.helped.map((h) => (
                  <div key={h.system}>
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[#F5F5F7]">{h.system}</span>
                      <span className="text-[10px] font-medium uppercase tracking-wider text-[#7C93C3]">
                        {h.level}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[12.5px] leading-relaxed text-[#A1A1AA]">{h.impact}</p>
                  </div>
                ))}
              </div>
            </section>
          </div>

          <p className="text-[11px] leading-relaxed text-[#52525B]">
            Coaching feedback is computed directly from this run’s distance, pace, heart rate, elevation, cadence, and your current recovery context. Per-mile splits aren’t returned by summary sync.
          </p>
        </div>

        {/* Bottom Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] bg-[#0D0D10] px-6 py-4">
          {garminUrl ? (
            <a
              href={garminUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#A1A1AA] transition-colors hover:text-[#F5F5F7]"
            >
              <span>Open in Garmin Connect</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </a>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-[#52525B]">
              <Sparkles className="h-3.5 w-3.5" />
              {activity.source_label}
            </span>
          )}
          <button
            type="button"
            onClick={() => {
              onAskCoach(debrief.coachPrompt);
              onClose();
            }}
            className="inline-flex items-center gap-2 rounded-full bg-[#FF5A36] px-4 py-2 text-xs font-semibold text-[#0A0A0B] transition-opacity hover:opacity-90"
          >
            <MessageSquareText className="h-3.5 w-3.5" />
            <span>Ask Coach About This Run</span>
          </button>
        </div>
      </aside>
    </div>
  );
}
