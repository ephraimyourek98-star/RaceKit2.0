import { useMemo, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Watch,
} from 'lucide-react';
import {
  PRIMARY_DISTANCES,
  PredictionEngine,
  formatPace,
  formatTime,
} from '../lib/predictionEngine';
import type {
  GarminRacePredictionsRef,
  LactateThresholdInput,
} from '../lib/predictionEngine';
import type { HealthSnapshot, VolumeProfile, WatchActivity } from '../lib/types';

export interface RacePredictorViewProps {
  connected: boolean;
  syncing: boolean;
  lastSyncedAt: string | null;
  activities: WatchActivity[];
  health: HealthSnapshot | null;
  lactateThreshold: LactateThresholdInput | null;
  volume4w: VolumeProfile | null;
  garminPredictions: GarminRacePredictionsRef | null;
  selectedDistance: string;
  onSelectDistance: (dist: string) => void;
  onSyncGarmlink?: () => void;
  onConnectGarmlink?: () => void;
}

const GARMIN_REF_ROWS: Array<{
  key: keyof GarminRacePredictionsRef;
  label: string;
  distanceM: number;
}> = [
  { key: 'time_5k_s', label: '5K', distanceM: 5000 },
  { key: 'time_10k_s', label: '10K', distanceM: 10000 },
  { key: 'time_half_s', label: 'Half Marathon', distanceM: 21097.5 },
  { key: 'time_marathon_s', label: 'Marathon', distanceM: 42195 },
];

function modelMethodLabel(models: Record<string, { weight: number }>): string {
  const hasCs = (models.critical_speed?.weight ?? 0) > 0;
  const hasRiegel = (models.calibrated_riegel?.weight ?? 0) > 0;
  if (hasCs && hasRiegel) return "CS + D' & Riegel";
  if (hasCs) return "Critical speed + D'";
  if (hasRiegel) return 'Dynamic Riegel';
  return '—';
}

function anchorKindLabel(kind: 'race' | 'sustained' | 'lt'): string {
  if (kind === 'race') return 'Race / TT';
  if (kind === 'lt') return 'LT 60m';
  return 'Sustained';
}

function formatSyncTimestamp(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function RacePredictorView({
  connected,
  syncing,
  lastSyncedAt,
  activities,
  health,
  lactateThreshold,
  volume4w,
  garminPredictions,
  selectedDistance,
  onSelectDistance,
  onSyncGarmlink,
  onConnectGarmlink,
}: RacePredictorViewProps) {
  const [showMath, setShowMath] = useState(false);

  const engine = useMemo(
    () =>
      PredictionEngine.fromGarmlink({
        activities,
        lactateThreshold,
        vo2max: health?.vo2max ?? null,
        volume4w,
        garminPredictions,
      }),
    [activities, lactateThreshold, health?.vo2max, volume4w, garminPredictions]
  );

  const summary = useMemo(() => engine.getSummary(), [engine]);
  const predictions = useMemo(() => engine.predictAll(), [engine]);
  const activePrediction = useMemo(
    () => predictions.find((p) => p.distance_label === selectedDistance) ?? engine.predict(selectedDistance),
    [predictions, selectedDistance, engine]
  );

  const hasGarminRef = Boolean(
    garminPredictions &&
      (garminPredictions.time_5k_s ||
        garminPredictions.time_10k_s ||
        garminPredictions.time_half_s ||
        garminPredictions.time_marathon_s)
  );

  const hasAcwrOrReadiness = Boolean(
    health?.readiness?.score != null ||
      health?.readiness?.level ||
      health?.acwr_ratio != null ||
      health?.acwr_status
  );

  const syncDateLabel = formatSyncTimestamp(lastSyncedAt);

  // Honest empty state when unsynced or zero usable maximal/near-maximal Garmlink runs exist
  if (!summary.hasData) {
    const isConnectedNoRuns = connected && activities.length === 0;
    const isConnectedFilteredOut = connected && activities.length > 0;

    return (
      <div className="space-y-6 rk-fade-in">
        <section className="space-y-1">
          <h1 className="text-2xl sm:text-[28px] font-medium text-[#ededed]">
            Race predictor
          </h1>
          <p className="text-xs text-[#85858b]">
            Garmlink physiology engine · Critical Speed + D&apos; &amp; dynamic Riegel
          </p>
        </section>

        <section className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-8 sm:p-10">
          <div className="max-w-lg space-y-4">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415]">
              <Watch className="h-4 w-4 text-[#FF5A36]" strokeWidth={1.5} />
            </div>

            <div className="space-y-2">
              <h2 className="text-base font-medium text-[#ededed]">
                {isConnectedFilteredOut
                  ? 'No usable maximal efforts found'
                  : isConnectedNoRuns
                    ? 'No synced Garmlink runs yet'
                    : 'Connect Garmlink to predict race times'}
              </h2>
              <p className="text-xs leading-relaxed text-[#a1a1a6]">
                {isConnectedFilteredOut
                  ? `Scanned ${activities.length} synced Garmlink activities, but none qualified as a maximal/near-maximal running anchor or a lactate threshold pace measured within the last 60 days. Easy runs, warmups/cooldowns, walks, and GPS spikes are excluded.`
                  : 'Predictions are built strictly from synced Garmlink running activities, recent lactate threshold pace (≤60 days), and 4-week rolling mileage. No manual inputs or placeholder estimates are used.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {connected && onSyncGarmlink ? (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={onSyncGarmlink}
                  className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#ededed] px-4 py-2 text-xs font-medium text-[#0f0f10] transition-[opacity,transform] duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                >
                  <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} strokeWidth={1.5} />
                  {syncing ? 'Syncing Garmlink...' : 'Sync Garmlink'}
                </button>
              ) : onConnectGarmlink ? (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={onConnectGarmlink}
                  className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#ededed] px-4 py-2 text-xs font-medium text-[#0f0f10] transition-[opacity,transform] duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
                >
                  <Watch className="h-4 w-4" strokeWidth={1.5} />
                  {syncing ? 'Connecting...' : 'Connect Garmlink'}
                </button>
              ) : null}
            </div>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6 rk-fade-in">
      {/* Header & distance selector */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-[28px] font-medium text-[#ededed]">
              Race predictor
            </h1>
            <p className="mt-1 font-mono text-xs tabular-nums text-[#85858b]">
              Garmlink · {summary.anchors.length} anchor{summary.anchors.length === 1 ? '' : 's'}
              {summary.vo2max != null ? ` · VO2max ${summary.vo2max.toFixed(1)}` : ''}
              {syncDateLabel ? ` · Synced ${syncDateLabel}` : ''}
            </p>
          </div>
          {onSyncGarmlink && (
            <button
              type="button"
              disabled={syncing}
              onClick={onSyncGarmlink}
              className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-3 py-2 text-xs font-medium text-[#ededed] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-4 w-4 text-[#a1a1a6] ${syncing ? 'animate-spin' : ''}`}
                strokeWidth={1.5}
              />
              {syncing ? 'Syncing' : 'Sync'}
            </button>
          )}
        </div>

        <div
          role="group"
          aria-label="Target race distance"
          className="flex items-center gap-1 overflow-x-auto pb-1"
        >
          {PRIMARY_DISTANCES.map((dist) => {
            const active = dist === selectedDistance;
            return (
              <button
                key={dist}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectDistance(dist)}
                className={`rk-focus shrink-0 rounded-lg px-3 py-2 text-xs font-medium whitespace-nowrap transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                  active
                    ? 'bg-[#ededed] text-[#0f0f10]'
                    : 'text-[#a1a1a6] hover:bg-[#232325] hover:text-[#ededed]'
                }`}
              >
                {dist}
              </button>
            );
          })}
        </div>
      </section>

      {/* Hero Tapered Prediction Card */}
      <section className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6 sm:p-8">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#85858b]">
          <span className="font-medium text-[#ededed]">Tapered prediction</span>
          <span aria-hidden="true">·</span>
          <span>{selectedDistance}</span>
          <span aria-hidden="true">·</span>
          <span>{modelMethodLabel(activePrediction.models)}</span>
        </div>

        <div
          className="mt-2 font-mono text-5xl sm:text-6xl font-medium tracking-tight tabular-nums text-[#ededed]"
          data-testid="hero-predicted-time"
        >
          {activePrediction.time_fmt}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums">
          <span className="inline-flex items-center gap-2 font-medium text-[#ededed]">
            <span aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-[#FF5A36]" />
            {activePrediction.pace_per_mile}/mi
          </span>
          <span className="inline-flex items-center gap-2 border-l border-[rgba(237,237,237,0.08)] pl-3 text-[#a1a1a6]">
            <span aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-[#4cc38a]" />
            Fast {activePrediction.fast_fmt}
          </span>
          <span className="inline-flex items-center gap-2 border-l border-[rgba(237,237,237,0.08)] pl-3 text-[#a1a1a6]">
            <span aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-[#d99b38]" />
            Slow {activePrediction.slow_fmt}
          </span>
        </div>

        {/* Separate ACWR / Training Readiness note (never alters prediction math) */}
        {hasAcwrOrReadiness && (
          <div className="mt-5 flex flex-wrap items-start gap-3 border-t border-[rgba(237,237,237,0.08)] pt-4 text-xs">
            <Activity className="mt-0.5 h-4 w-4 shrink-0 text-[#a1a1a6]" strokeWidth={1.5} />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[#ededed]">
                {health?.readiness?.score != null && (
                  <span>
                    Readiness {health.readiness.score}
                    {health.readiness.level ? ` (${health.readiness.level})` : ''}
                  </span>
                )}
                {health?.acwr_ratio != null && (
                  <span className={health?.readiness?.score != null ? 'border-l border-[rgba(237,237,237,0.08)] pl-3' : ''}>
                    ACWR {health.acwr_ratio.toFixed(2)}
                    {health.acwr_status ? ` · ${health.acwr_status}` : ''}
                  </span>
                )}
                {health?.acwr_ratio == null && health?.acwr_status && (
                  <span>ACWR {health.acwr_status}</span>
                )}
                {health?.readiness?.recovery_hours != null && (
                  <span className="border-l border-[rgba(237,237,237,0.08)] pl-3 text-[#a1a1a6]">
                    Recovery {health.readiness.recovery_hours}h
                  </span>
                )}
              </div>
              <p className="text-[#85858b]">
                Current status note only — tapered prediction above is unpenalized.
                {health?.readiness?.feedback ? ` ${health.readiness.feedback}` : ''}
              </p>
            </div>
          </div>
        )}
      </section>

      {/* All Distances Forecast Table */}
      <section className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(237,237,237,0.08)] pb-4">
          <h2 className="text-sm font-medium text-[#ededed]">Tapered predictions</h2>
          <span className="font-mono text-xs tabular-nums text-[#85858b]">
            7 distances · min/mi pace
          </span>
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[480px] border-collapse text-left">
            <thead>
              <tr className="border-b border-[rgba(237,237,237,0.08)] text-xs font-normal text-[#85858b]">
                <th scope="col" className="py-2 pr-4 font-normal">Distance</th>
                <th scope="col" className="py-2 px-4 text-right font-normal">Predicted</th>
                <th scope="col" className="py-2 px-4 text-right font-normal">Pace</th>
                <th scope="col" className="py-2 pl-4 text-right font-normal">Model</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(237,237,237,0.08)]">
              {predictions.map((pred) => {
                const active = pred.distance_label === selectedDistance;
                return (
                  <tr
                    key={pred.distance_label}
                    onClick={() => onSelectDistance(pred.distance_label)}
                    className={`cursor-pointer transition-colors duration-150 ease-[var(--ease-rk)] ${
                      active ? 'bg-[#232325]' : 'hover:bg-[#141415]'
                    }`}
                  >
                    <td className="py-3 pr-4">
                      <span
                        className={`inline-flex items-center gap-2 text-sm font-medium ${
                          active ? 'text-[#ededed]' : 'text-[#a1a1a6]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-[6px] w-[6px] rounded-full ${
                            active ? 'bg-[#FF5A36]' : 'bg-transparent'
                          }`}
                        />
                        {pred.distance_label}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-sm font-medium tabular-nums text-[#ededed] whitespace-nowrap">
                      {pred.time_fmt}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-sm tabular-nums text-[#a1a1a6] whitespace-nowrap">
                      {pred.pace_per_mile}/mi
                    </td>
                    <td className="py-3 pl-4 text-right text-xs text-[#85858b] whitespace-nowrap">
                      {modelMethodLabel(pred.models)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Collapsible Math & Anchors Section */}
      <section className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b]">
        <button
          type="button"
          aria-expanded={showMath}
          onClick={() => setShowMath((v) => !v)}
          className="rk-focus flex w-full items-center justify-between rounded-2xl px-6 py-4 text-left transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-[#232325]"
        >
          <div>
            <span className="text-sm font-medium text-[#ededed]">Math &amp; Anchors</span>
            <p className="mt-1 font-mono text-xs tabular-nums text-[#85858b]">
              {summary.cs_used ? `CS ${summary.cs_pace_fmt} · D' ${summary.d_prime_m?.toFixed(0)}m` : 'Riegel fallback (<2 distinct anchors)'}
              {` · k ${summary.riegel_k.toFixed(3)}`}
            </p>
          </div>
          {showMath ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#85858b]" strokeWidth={1.5} />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#85858b]" strokeWidth={1.5} />
          )}
        </button>

        {showMath && (
          <div className="space-y-6 border-t border-[rgba(237,237,237,0.08)] px-6 py-5">
            {/* Fitted Model Parameters */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415] p-4">
                <div className="text-xs text-[#85858b]">Critical Speed (CS)</div>
                <div className="mt-1 font-mono text-lg font-medium tabular-nums text-[#ededed]">
                  {summary.cs_pace_fmt}
                </div>
                <div className="mt-1 font-mono text-xs tabular-nums text-[#85858b]">
                  {summary.cs_mps != null
                    ? `${summary.cs_mps.toFixed(2)} m/s${summary.cs_r2 != null ? ` · R² ${summary.cs_r2.toFixed(3)}` : ''}`
                    : 'Needs 2+ distinct distances'}
                </div>
              </div>

              <div className="rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415] p-4">
                <div className="text-xs text-[#85858b]">Anaerobic Reserve (D&apos;)</div>
                <div className="mt-1 font-mono text-lg font-medium tabular-nums text-[#ededed]">
                  {summary.d_prime_m != null ? `${Math.round(summary.d_prime_m)} m` : '—'}
                </div>
                <div className="mt-1 font-mono text-xs tabular-nums text-[#85858b]">
                  {summary.cs_used ? "t(d) = (d − D') / CS" : 'Fell back to Riegel'}
                </div>
              </div>

              <div className="rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415] p-4">
                <div className="text-xs text-[#85858b]">Riegel Exponent (k)</div>
                <div className="mt-1 font-mono text-lg font-medium tabular-nums text-[#ededed]">
                  {summary.riegel_k.toFixed(3)}
                </div>
                <div className="mt-1 font-mono text-xs tabular-nums text-[#85858b]">
                  {summary.avg_weekly_miles_4w != null
                    ? `4-wk avg ${summary.avg_weekly_miles_4w.toFixed(1)} mpw`
                    : 'No 4-wk mileage · midpoint 1.080'}
                </div>
              </div>
            </div>

            {/* Anchor Runs Used */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-medium text-[#ededed]">
                  Anchor efforts used ({summary.anchors.length})
                </h3>
                {summary.lt_excluded_reason && (
                  <span className="text-xs text-[#85858b]">{summary.lt_excluded_reason}</span>
                )}
              </div>

              <div className="overflow-x-auto rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415]">
                <table className="w-full min-w-[540px] border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[rgba(237,237,237,0.08)] text-xs font-normal text-[#85858b]">
                      <th scope="col" className="py-2 px-4 font-normal">Effort</th>
                      <th scope="col" className="py-2 px-3 font-normal">Type</th>
                      <th scope="col" className="py-2 px-3 text-right font-normal">Time</th>
                      <th scope="col" className="py-2 px-3 text-right font-normal">Pace</th>
                      <th scope="col" className="py-2 px-3 text-right font-normal">Avg HR</th>
                      <th scope="col" className="py-2 px-4 text-right font-normal">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[rgba(237,237,237,0.08)] text-xs">
                    {summary.anchors.map((a) => {
                      const paceS = a.time_s / (a.distance_m / 1609.344);
                      return (
                        <tr key={a.id}>
                          <td className="py-2.5 px-4 font-medium text-[#ededed]">
                            <div>{a.label}</div>
                            <div className="mt-0.5 font-mono text-[#85858b] tabular-nums">
                              {a.distance_m >= 1000
                                ? `${(a.distance_m / 1609.344).toFixed(2)} mi (${Math.round(a.distance_m)}m)`
                                : `${Math.round(a.distance_m)}m`}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-[#a1a1a6] whitespace-nowrap">
                            {anchorKindLabel(a.kind)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#ededed] whitespace-nowrap">
                            {a.time_fmt}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#a1a1a6] whitespace-nowrap">
                            {formatPace(paceS)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#a1a1a6] whitespace-nowrap">
                            {a.avg_hr != null ? `${Math.round(a.avg_hr)} bpm` : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-[#85858b] whitespace-nowrap">
                            {a.date}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Garmin Native Watch Prediction — Reference Only (Never Blended) */}
            {hasGarminRef && garminPredictions && (
              <div className="space-y-2 border-t border-[rgba(237,237,237,0.08)] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-medium text-[#ededed]">
                    Garmin native watch prediction
                  </h3>
                  <span className="rounded-md border border-[rgba(237,237,237,0.08)] bg-[#232325] px-2 py-0.5 text-xs text-[#a1a1a6]">
                    Reference only · never blended
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {GARMIN_REF_ROWS.map((row) => {
                    const sec = garminPredictions[row.key];
                    const valid = sec != null && Number.isFinite(sec) && sec > 0;
                    const pace = valid ? formatPace(sec / (row.distanceM / 1609.344)) : '—';
                    return (
                      <div
                        key={row.key}
                        className="rounded-xl border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-3"
                      >
                        <div className="text-xs text-[#85858b]">{row.label}</div>
                        <div className="mt-1 font-mono text-sm font-medium tabular-nums text-[#a1a1a6]">
                          {valid ? formatTime(sec) : '—'}
                        </div>
                        <div className="mt-0.5 font-mono text-xs tabular-nums text-[#85858b]">
                          {pace}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
