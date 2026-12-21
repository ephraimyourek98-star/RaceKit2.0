import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, Watch } from 'lucide-react';
import {
  PredictionEngine,
  formatPace,
  formatTime,
} from '../lib/predictionEngine';
import type {
  GarminRacePredictionsRef,
  LactateThresholdInput,
} from '../lib/predictionEngine';
import type { Effort, HealthSnapshot, VolumeProfile, WatchActivity } from '../lib/types';

export interface RacePredictorViewProps {
  connected: boolean;
  syncing: boolean;
  lastSyncedAt: string | null;
  activities: WatchActivity[];
  personalRecords?: Effort[];
  health: HealthSnapshot | null;
  lactateThreshold: LactateThresholdInput | null;
  volume4w: VolumeProfile | null;
  garminPredictions: GarminRacePredictionsRef | null;
  selectedDistance: string;
  onSelectDistance: (dist: string) => void;
  onSyncGarmlink?: () => void;
  onConnectGarmlink?: () => void;
}

const GARMIN_DIST_KEY: Record<string, keyof GarminRacePredictionsRef> = {
  '5K': 'time_5k_s',
  '10K': 'time_10k_s',
  'Half Marathon': 'time_half_s',
  Marathon: 'time_marathon_s',
};

function anchorKindLabel(kind: 'pr' | 'race' | 'sustained' | 'lt'): string {
  if (kind === 'pr') return 'PR';
  if (kind === 'race') return 'Race';
  if (kind === 'lt') return 'LT';
  return 'Sustained';
}

function modelTag(models: Record<string, { weight: number }>): string {
  const hasCs = (models.critical_speed?.weight ?? 0) > 0;
  const hasRiegel = (models.calibrated_riegel?.weight ?? 0) > 0;
  if (hasCs && hasRiegel) return "CS + Riegel";
  if (hasCs) return "CS + D'";
  if (hasRiegel) return 'Riegel';
  return '—';
}

export function RacePredictorView({
  connected,
  syncing,
  lastSyncedAt,
  activities,
  personalRecords = [],
  health,
  lactateThreshold,
  volume4w,
  garminPredictions,
  selectedDistance,
  onSelectDistance,
  onSyncGarmlink,
  onConnectGarmlink,
}: RacePredictorViewProps) {
  const [showModel, setShowModel] = useState(false);

  const engine = useMemo(
    () =>
      PredictionEngine.fromGarmlink({
        activities,
        personalRecords,
        lactateThreshold,
        vo2max: health?.vo2max ?? null,
        volume4w,
        garminPredictions,
      }),
    [activities, personalRecords, lactateThreshold, health?.vo2max, volume4w, garminPredictions]
  );

  const summary = useMemo(() => engine.getSummary(), [engine]);
  const predictions = useMemo(() => engine.predictAll(), [engine]);

  const syncedDate = useMemo(() => {
    if (!lastSyncedAt) return null;
    const ms = Date.parse(lastSyncedAt);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }, [lastSyncedAt]);

  const readinessLine = useMemo(() => {
    const parts: string[] = [];
    if (health?.readiness?.score != null) {
      parts.push(
        `Readiness ${health.readiness.score}${health.readiness.level ? ` (${health.readiness.level})` : ''}`
      );
    }
    if (health?.acwr_ratio != null) {
      parts.push(
        `ACWR ${health.acwr_ratio.toFixed(2)}${health.acwr_status ? ` ${health.acwr_status}` : ''}`
      );
    } else if (health?.acwr_status) {
      parts.push(`ACWR ${health.acwr_status}`);
    }
    if (health?.readiness?.recovery_hours != null) {
      parts.push(`Recovery ${health.readiness.recovery_hours}h`);
    }
    return parts.join(' · ');
  }, [health]);

  // Empty state when unsynced or zero usable Pareto anchors exist
  if (!summary.hasData) {
    const hasActivities = connected && activities.length > 0;
    return (
      <div className="space-y-6 rk-fade-in">
        <header className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[rgba(237,237,237,0.08)] pb-4">
          <h1 className="text-2xl font-medium tracking-tight text-[#ededed]">
            Race predictor
          </h1>
        </header>

        <section className="rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415] px-6 py-10">
          <div className="max-w-md space-y-4">
            <Watch className="h-4 w-4 text-[#FF5A36]" strokeWidth={1.5} />
            <div className="space-y-1.5">
              <h2 className="text-sm font-medium text-[#ededed]">
                {hasActivities ? 'No qualifying running efforts' : 'Connect Garmlink'}
              </h2>
              <p className="text-xs leading-relaxed text-[#85858b]">
                {hasActivities
                  ? 'Need at least one Garmlink PR (1K–10K, ≤180d) or sustained run (≥1000m, ≥180s, ≤90d).'
                  : 'Sync running activities, PRs, and VO2max from Garmlink to generate predictions.'}
              </p>
            </div>
            {connected && onSyncGarmlink ? (
              <button
                type="button"
                disabled={syncing}
                onClick={onSyncGarmlink}
                className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#ededed] px-3.5 py-2 text-xs font-medium text-[#0f0f10] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} strokeWidth={1.5} />
                {syncing ? 'Syncing...' : 'Sync Garmlink'}
              </button>
            ) : onConnectGarmlink ? (
              <button
                type="button"
                disabled={syncing}
                onClick={onConnectGarmlink}
                className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#ededed] px-3.5 py-2 text-xs font-medium text-[#0f0f10] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <Watch className="h-4 w-4" strokeWidth={1.5} />
                {syncing ? 'Connecting...' : 'Connect Garmlink'}
              </button>
            ) : null}
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6 rk-fade-in">
      {/* Minimal Header */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-2xl font-medium tracking-tight text-[#ededed]">
            Race predictor
          </h1>
          <span className="font-mono text-xs tabular-nums text-[#85858b]">
            {syncedDate ? `Synced ${syncedDate}` : 'Garmlink'}
          </span>
        </div>

        {onSyncGarmlink && (
          <button
            type="button"
            disabled={syncing}
            onClick={onSyncGarmlink}
            className="rk-focus inline-flex items-center gap-1.5 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#19191b] px-3 py-1.5 text-xs font-medium text-[#a1a1a6] transition-colors hover:bg-[#232325] hover:text-[#ededed] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
              strokeWidth={1.5}
            />
            {syncing ? 'Syncing' : 'Sync'}
          </button>
        )}
      </header>

      {/* Top Stat Strip */}
      <section
        aria-label="Key physiology metrics"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[rgba(237,237,237,0.08)] bg-[rgba(237,237,237,0.08)] sm:grid-cols-4"
      >
        <div className="bg-[#141415] px-5 py-4">
          <div className="text-xs text-[#85858b]">VO2max</div>
          <div className="mt-1 font-mono text-xl font-medium tabular-nums text-[#ededed]">
            {summary.vo2max != null ? summary.vo2max.toFixed(1) : '—'}
          </div>
        </div>

        <div className="bg-[#141415] px-5 py-4">
          <div className="text-xs text-[#85858b]">Critical Speed</div>
          <div className="mt-1 font-mono text-xl font-medium tabular-nums text-[#ededed]">
            {summary.cs_pace_fmt}
          </div>
        </div>

        <div className="bg-[#141415] px-5 py-4">
          <div className="text-xs text-[#85858b]">D&apos;</div>
          <div className="mt-1 font-mono text-xl font-medium tabular-nums text-[#ededed]">
            {summary.d_prime_m != null ? `${Math.round(summary.d_prime_m)} m` : '—'}
          </div>
        </div>

        <div className="bg-[#141415] px-5 py-4">
          <div className="text-xs text-[#85858b]">4-Week Volume</div>
          <div className="mt-1 font-mono text-xl font-medium tabular-nums text-[#ededed]">
            {summary.avg_weekly_miles_4w != null
              ? `${summary.avg_weekly_miles_4w.toFixed(1)} mi/wk`
              : '—'}
          </div>
        </div>
      </section>

      {/* Main Prediction Table */}
      <section className="overflow-hidden rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[460px] border-collapse text-left">
            <thead>
              <tr className="border-b border-[rgba(237,237,237,0.08)] text-xs text-[#85858b]">
                <th scope="col" className="px-6 py-3 font-normal">Distance</th>
                <th scope="col" className="px-6 py-3 text-right font-normal">Predicted Time</th>
                <th scope="col" className="px-6 py-3 text-right font-normal">Pace / mi</th>
                <th scope="col" className="px-6 py-3 text-right font-normal">Garmin Watch</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(237,237,237,0.08)]">
              {predictions.map((pred) => {
                const active = pred.distance_label === selectedDistance;
                const garminKey = GARMIN_DIST_KEY[pred.distance_label];
                const garminSec = garminKey ? garminPredictions?.[garminKey] : null;
                const hasGarmin = garminSec != null && Number.isFinite(garminSec) && garminSec > 0;
                return (
                  <tr
                    key={pred.distance_label}
                    onClick={() => onSelectDistance(pred.distance_label)}
                    className={`cursor-pointer transition-colors duration-150 ease-[var(--ease-rk)] ${
                      active ? 'bg-[#19191b]' : 'hover:bg-[#19191b]/60'
                    }`}
                  >
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            active ? 'bg-[#FF5A36]' : 'bg-transparent'
                          }`}
                        />
                        <span className="text-sm font-medium text-[#ededed]">
                          {pred.distance_label}
                        </span>
                      </div>
                    </td>
                    <td
                      className="px-6 py-4 text-right font-mono text-lg font-semibold tracking-tight tabular-nums text-[#ededed] whitespace-nowrap"
                      data-testid={active ? 'hero-predicted-time' : undefined}
                    >
                      {pred.time_fmt}
                    </td>
                    <td className="px-6 py-4 text-right font-mono text-sm tabular-nums text-[#a1a1a6] whitespace-nowrap">
                      {pred.pace_per_mile}/mi
                    </td>
                    <td className="px-6 py-4 text-right font-mono text-sm tabular-nums text-[#85858b] whitespace-nowrap">
                      {hasGarmin ? formatTime(garminSec) : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Compact Readiness / ACWR Status Line */}
      {readinessLine && (
        <p className="font-mono text-xs tabular-nums text-[#85858b]">
          {readinessLine}
          <span className="text-[#85858b]/70"> · Tapered times unpenalized</span>
        </p>
      )}

      {/* Understated Collapsible Model & Anchors Drawer */}
      <section className="rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415]">
        <button
          type="button"
          aria-expanded={showModel}
          onClick={() => setShowModel((v) => !v)}
          className="rk-focus flex w-full items-center justify-between rounded-xl px-6 py-3.5 text-left transition-colors hover:bg-[#19191b]"
        >
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="text-xs font-medium text-[#ededed]">Model &amp; Anchors</span>
            <span className="font-mono text-xs tabular-nums text-[#85858b]">
              {summary.anchors.length} effort{summary.anchors.length === 1 ? '' : 's'}
              {` · k = ${summary.riegel_k.toFixed(3)}`}
              {summary.cs_r2 != null ? ` · R² ${summary.cs_r2.toFixed(3)}` : ''}
            </span>
          </div>
          {showModel ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#85858b]" strokeWidth={1.5} />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#85858b]" strokeWidth={1.5} />
          )}
        </button>

        {showModel && (
          <div className="space-y-4 border-t border-[rgba(237,237,237,0.08)] px-6 py-4">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 font-mono text-xs tabular-nums text-[#85858b]">
              <span>
                {summary.cs_used
                  ? `CS ${summary.cs_mps?.toFixed(2)} m/s (${summary.cs_pace_fmt}) · D' ${Math.round(summary.d_prime_m ?? 0)} m`
                  : 'CS unavailable (<2 distinct anchors) — Riegel fallback'}
              </span>
              <span>
                Riegel k {summary.riegel_k.toFixed(3)} ({modelTag(predictions[0]?.models ?? {})})
              </span>
              {summary.lt_excluded_reason && (
                <span>{summary.lt_excluded_reason}</span>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[rgba(237,237,237,0.08)] text-[#85858b]">
                    <th scope="col" className="py-2 pr-4 font-normal">Anchor</th>
                    <th scope="col" className="py-2 px-3 font-normal">Source</th>
                    <th scope="col" className="py-2 px-3 text-right font-normal">Distance</th>
                    <th scope="col" className="py-2 px-3 text-right font-normal">Time</th>
                    <th scope="col" className="py-2 px-3 text-right font-normal">Pace</th>
                    <th scope="col" className="py-2 px-3 text-right font-normal">HR</th>
                    <th scope="col" className="py-2 pl-3 text-right font-normal">Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[rgba(237,237,237,0.08)]">
                  {summary.anchors.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2.5 pr-4 font-medium text-[#ededed]">{a.label}</td>
                      <td className="py-2.5 px-3 text-[#85858b] whitespace-nowrap">
                        {anchorKindLabel(a.kind)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#a1a1a6] whitespace-nowrap">
                        {(a.distance_m / 1000).toFixed(2)} km
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#ededed] whitespace-nowrap">
                        {a.time_fmt}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#a1a1a6] whitespace-nowrap">
                        {formatPace(a.time_s / (a.distance_m / 1609.344))}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#85858b] whitespace-nowrap">
                        {a.avg_hr != null ? `${Math.round(a.avg_hr)}` : '—'}
                      </td>
                      <td className="py-2.5 pl-3 text-right font-mono tabular-nums text-[#85858b] whitespace-nowrap">
                        {a.date}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="text-xs text-[#85858b]">
              Garmin watch column is shown for reference only and is never blended into predictions.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
