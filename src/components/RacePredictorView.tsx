import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, RefreshCw, Watch } from 'lucide-react';
import {
  PredictionEngine,
  formatPace,
  formatTime,
} from '../lib/predictionEngine';
import type { GarminRacePredictionsRef } from '../lib/predictionEngine';
import type { Effort, HealthSnapshot, VolumeProfile, WatchActivity } from '../lib/types';
import type { Vo2MaxReading } from '../lib/watchData';

export interface RacePredictorViewProps {
  connected: boolean;
  syncing: boolean;
  lastSyncedAt: string | null;
  activities: WatchActivity[];
  personalRecords?: Effort[];
  health: HealthSnapshot | null;
  vo2maxDisplay?: number | null;
  vo2maxPrecise?: number | null;
  vo2maxHistory?: Vo2MaxReading[];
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

export function RacePredictorView({
  connected,
  syncing,
  lastSyncedAt,
  activities,
  personalRecords = [],
  health,
  vo2maxDisplay = null,
  vo2maxPrecise = null,
  vo2maxHistory = [],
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
        vo2max: health?.vo2max ?? null,
        vo2maxDisplay,
        vo2maxPrecise,
        vo2maxHistory,
        volume4w,
        garminPredictions,
      }),
    [
      activities,
      personalRecords,
      health?.vo2max,
      vo2maxDisplay,
      vo2maxPrecise,
      vo2maxHistory,
      volume4w,
      garminPredictions,
    ]
  );

  const summary = useMemo(() => engine.getSummary(), [engine]);
  const predictions = useMemo(() => engine.predictAll(), [engine]);

  const milePred = predictions.find((p) => p.distance_label === '1600m') ?? null;
  const fiveKPred = predictions.find((p) => p.distance_label === '5K') ?? null;

  const syncedDate = useMemo(() => {
    if (!lastSyncedAt) return null;
    const ms = Date.parse(lastSyncedAt);
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }, [lastSyncedAt]);

  const readinessLine = useMemo(() => {
    const formatEnumLabel = (raw: string) =>
      raw
        .replace(/[_-]+/g, ' ')
        .trim()
        .toLowerCase()
        .replace(/^\w/, (c) => c.toUpperCase());
    const parts: string[] = [];
    if (health?.readiness?.score != null) {
      parts.push(
        `Readiness ${health.readiness.score}${health.readiness.level ? ` (${formatEnumLabel(health.readiness.level)})` : ''}`
      );
    }
    if (health?.acwr_ratio != null) {
      parts.push(
        `ACWR ${health.acwr_ratio.toFixed(2)}${health.acwr_status ? ` · ${formatEnumLabel(health.acwr_status)}` : ''}`
      );
    } else if (health?.acwr_status) {
      parts.push(`ACWR ${formatEnumLabel(health.acwr_status)}`);
    }
    return parts.join(' · ');
  }, [health]);

  if (!summary.hasData) {
    const hasActivities = connected && activities.length > 0;
    return (
      <div className="space-y-8 rk-fade-in">
        <header className="border-b border-white/[0.11] pb-4">
          <h1 className="text-2xl font-medium tracking-tight text-[#F8FAFC]">
            Race predictor
          </h1>
        </header>

        <div className="max-w-md space-y-4 py-4">
          <Watch className="h-4 w-4 text-[#1A9FFF]" strokeWidth={1.5} />
          <div className="space-y-1.5">
            <h2 className="text-sm font-medium text-[#F8FAFC]">
              {hasActivities ? 'No qualifying running anchors' : 'Connect Garmlink'}
            </h2>
            <p className="text-xs leading-relaxed text-[#94A3B8]">
              {hasActivities
                ? 'Requires an accepted PR (1K–10K, ≤180d) or running activity (≥1000m, ≥180s, ≤90d).'
                : 'Sync running activities, PRs, and VO2max from Garmlink to compute predictions.'}
            </p>
          </div>
          {connected && onSyncGarmlink ? (
            <button
              type="button"
              disabled={syncing}
              onClick={onSyncGarmlink}
              className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#F8FAFC] px-3.5 py-2 text-xs font-medium text-[#0B0F17] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} strokeWidth={1.5} />
              {syncing ? 'Syncing...' : 'Sync Garmlink'}
            </button>
          ) : onConnectGarmlink ? (
            <button
              type="button"
              disabled={syncing}
              onClick={onConnectGarmlink}
              className="rk-focus inline-flex items-center gap-2 rounded-lg bg-[#F8FAFC] px-3.5 py-2 text-xs font-medium text-[#0B0F17] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Watch className="h-4 w-4" strokeWidth={1.5} />
              {syncing ? 'Connecting...' : 'Connect Garmlink'}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  const displayVo2 =
    summary.vo2max_display != null
      ? String(summary.vo2max_display)
      : summary.vo2max != null
        ? String(Math.round(summary.vo2max))
        : '—';
  const showPreciseSub =
    summary.vo2max_precise != null &&
    summary.vo2max_precise.toFixed(1) !== `${displayVo2}.0`;

  const longestRunMi =
    summary.longest_recent_run_m != null
      ? (summary.longest_recent_run_m / 1609.344).toFixed(1)
      : summary.longest_run_miles_4w != null
        ? summary.longest_run_miles_4w.toFixed(1)
        : null;

  return (
    <div className="space-y-8 rk-fade-in">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.11] pb-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-2xl font-medium tracking-tight text-[#F8FAFC]">
            Race predictor
          </h1>
          <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
            {syncedDate ? `Synced ${syncedDate}` : 'Garmlink'}
          </span>
        </div>

        {onSyncGarmlink && (
          <button
            type="button"
            disabled={syncing}
            onClick={onSyncGarmlink}
            className="rk-focus inline-flex items-center gap-1.5 rounded-lg bg-[#111621] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] transition-colors hover:bg-[#18202E] hover:text-[#F8FAFC] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`}
              strokeWidth={1.5}
            />
            {syncing ? 'Syncing' : 'Sync'}
          </button>
        )}
      </header>

      {/* Borderless Hero Row: Mile & 5K */}
      {(milePred || fiveKPred) && (
        <section
          aria-label="Primary race forecasts"
          className="flex flex-wrap items-baseline gap-x-12 gap-y-6"
        >
          {milePred && (
            <button
              type="button"
              aria-pressed={selectedDistance === '1600m'}
              onClick={() => onSelectDistance('1600m')}
              className={`rk-focus group rounded-lg px-2 py-1 text-left transition-colors ${
                selectedDistance === '1600m' ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]'
              }`}
            >
              <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    selectedDistance === '1600m' ? 'bg-[#1A9FFF]' : 'bg-white/[0.2]'
                  }`}
                />
                1600m
              </div>
              <div
                className="mt-1 font-mono text-4xl font-semibold tracking-tight tabular-nums text-[#F8FAFC] transition-colors group-hover:text-white"
                data-testid={selectedDistance === '1600m' ? 'hero-predicted-time' : undefined}
              >
                {milePred.time_fmt}
              </div>
              <div className="mt-1 font-mono text-xs tabular-nums text-[#94A3B8]">
                {milePred.pace_per_mile}/mi
              </div>
            </button>
          )}

          {fiveKPred && (
            <button
              type="button"
              aria-pressed={selectedDistance === '5K'}
              onClick={() => onSelectDistance('5K')}
              className={`rk-focus group rounded-lg px-2 py-1 text-left transition-colors sm:border-l sm:border-white/[0.11] sm:pl-12 ${
                selectedDistance === '5K' ? 'bg-white/[0.04]' : 'hover:bg-white/[0.02]'
              }`}
            >
              <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    selectedDistance === '5K' ? 'bg-[#1A9FFF]' : 'bg-white/[0.2]'
                  }`}
                />
                5K
              </div>
              <div
                className="mt-1 font-mono text-4xl font-semibold tracking-tight tabular-nums text-[#F8FAFC] transition-colors group-hover:text-white"
                data-testid={selectedDistance === '5K' ? 'hero-predicted-time' : undefined}
              >
                {fiveKPred.time_fmt}
              </div>
              <div className="mt-1 font-mono text-xs tabular-nums text-[#94A3B8]">
                {fiveKPred.pace_per_mile}/mi
              </div>
            </button>
          )}
        </section>
      )}

      {/* Single Horizontal Telemetry Strip */}
      <section
        aria-label="Physiology telemetry"
        className="flex flex-wrap items-center gap-y-3 border-y border-white/[0.11] py-3.5"
      >
        <div className="pr-6">
          <div className="text-[11px] text-[#94A3B8]">VO2max</div>
          <div className="mt-0.5 flex items-baseline gap-1.5 font-mono tabular-nums">
            <span className="text-sm font-medium text-[#F8FAFC]">{displayVo2}</span>
            {showPreciseSub && (
              <span className="text-xs text-[#94A3B8]">
                {summary.vo2max_precise?.toFixed(1)}
              </span>
            )}
          </div>
        </div>

        <div className="border-l border-white/[0.11] px-6">
          <div className="text-[11px] text-[#94A3B8]">Slope b</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#F8FAFC]">
            {summary.slope_b != null ? summary.slope_b.toFixed(3) : '—'}
          </div>
        </div>

        <div className="border-l border-white/[0.11] px-6">
          <div className="text-[11px] text-[#94A3B8]">4-Wk Volume</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#F8FAFC]">
            {summary.avg_weekly_miles_4w != null
              ? `${summary.avg_weekly_miles_4w.toFixed(1)} mi/wk`
              : '—'}
          </div>
        </div>

        <div className="border-l border-white/[0.11] pl-6">
          <div className="text-[11px] text-[#94A3B8]">Longest Run</div>
          <div className="mt-0.5 font-mono text-sm font-medium tabular-nums text-[#F8FAFC]">
            {longestRunMi != null ? `${longestRunMi} mi` : '—'}
          </div>
        </div>
      </section>

      {/* Borderless Prediction List */}
      <section aria-label="All distance predictions" className="overflow-x-auto">
        <table className="w-full min-w-[440px] border-collapse text-left">
          <thead>
            <tr className="border-b border-white/[0.11] text-xs text-[#94A3B8]">
              <th scope="col" className="pb-2.5 pr-4 font-normal">Distance</th>
              <th scope="col" className="pb-2.5 px-4 text-right font-normal">Predicted</th>
              <th scope="col" className="pb-2.5 px-4 text-right font-normal">Pace / mi</th>
              <th scope="col" className="pb-2.5 pl-4 text-right font-normal">Garmin Watch</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.08]">
            {predictions.map((pred) => {
              const active = pred.distance_label === selectedDistance;
              const garminKey = GARMIN_DIST_KEY[pred.distance_label];
              const garminSec = garminKey ? garminPredictions?.[garminKey] : null;
              const hasGarmin = garminSec != null && Number.isFinite(garminSec) && garminSec > 0;
              return (
                <tr
                  key={pred.distance_label}
                  className={pred.isTheoretical ? 'opacity-55' : ''}
                >
                  <td className="py-3.5 pr-4">
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                      <span className="text-sm font-medium text-[#F8FAFC]">
                        {pred.distance_label}
                      </span>
                      {pred.isTheoretical && (
                        <span className="text-xs text-[#94A3B8]">
                          Theoretical · low volume
                        </span>
                      )}
                    </div>
                  </td>
                  <td
                    className="py-3.5 px-4 text-right font-mono text-base font-medium tabular-nums text-[#F8FAFC] whitespace-nowrap"
                    data-testid={
                      active && pred.distance_label !== '1600m' && pred.distance_label !== '5K'
                        ? 'hero-predicted-time'
                        : undefined
                    }
                  >
                    {pred.time_fmt}
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono text-sm tabular-nums text-[#CBD5E1] whitespace-nowrap">
                    {pred.pace_per_mile}/mi
                  </td>
                  <td className="py-3.5 pl-4 text-right font-mono text-sm tabular-nums text-[#94A3B8] whitespace-nowrap">
                    {hasGarmin ? formatTime(garminSec) : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      {/* Single understated ACWR / Readiness line */}
      {readinessLine && (
        <p className="font-mono text-xs tabular-nums text-[#94A3B8]">
          {readinessLine}
        </p>
      )}

      {/* Minimal Collapsible Model & Anchors Disclosure */}
      <section className="border-t border-white/[0.11] pt-3">
        <button
          type="button"
          aria-expanded={showModel}
          onClick={() => setShowModel((v) => !v)}
          className="rk-focus flex w-full items-center justify-between py-2 text-left transition-opacity hover:opacity-80"
        >
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <span className="text-xs font-medium text-[#F8FAFC]">Model &amp; Anchors</span>
            <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
              T(D) = a · D^b
              {summary.slope_b != null ? ` · b = ${summary.slope_b.toFixed(3)}` : ''}
              {summary.fit_r2 != null ? ` · R² ${summary.fit_r2.toFixed(3)}` : ''}
              {` · ${summary.anchors.length} anchor${summary.anchors.length === 1 ? '' : 's'}`}
            </span>
          </div>
          {showModel ? (
            <ChevronUp className="h-4 w-4 shrink-0 text-[#94A3B8]" strokeWidth={1.5} />
          ) : (
            <ChevronDown className="h-4 w-4 shrink-0 text-[#94A3B8]" strokeWidth={1.5} />
          )}
        </button>

        {showModel && (
          <div className="mt-3 space-y-3 overflow-x-auto pb-2">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-white/[0.11] text-[#94A3B8]">
                  <th scope="col" className="pb-2 pr-4 font-normal">Anchor</th>
                  <th scope="col" className="pb-2 px-3 font-normal">Date</th>
                  <th scope="col" className="pb-2 px-3 text-right font-normal">Raw Time</th>
                  <th scope="col" className="pb-2 px-3 text-right font-normal">VO2max</th>
                  <th scope="col" className="pb-2 px-3 text-right font-normal">VO2-Adj Time</th>
                  <th scope="col" className="pb-2 pl-3 text-right font-normal">Adj Pace</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.08]">
                {summary.anchors.map((a) => (
                  <tr key={a.id}>
                    <td className="py-2.5 pr-4 font-medium text-[#F8FAFC]">
                      {a.label}
                      <span className="ml-2 font-mono font-normal text-[#94A3B8]">
                        {(a.distance_m / 1000).toFixed(2)} km
                      </span>
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                      {a.date}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#CBD5E1] whitespace-nowrap">
                      {a.raw_time_fmt}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                      {a.vo2_at_anchor != null ? a.vo2_at_anchor.toFixed(1) : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-medium tabular-nums text-[#F8FAFC] whitespace-nowrap">
                      {a.adjusted_time_fmt}
                    </td>
                    <td className="py-2.5 pl-3 text-right font-mono tabular-nums text-[#CBD5E1] whitespace-nowrap">
                      {formatPace(a.adjusted_time_s / (a.distance_m / 1609.344))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <p className="text-xs text-[#94A3B8]">
              Dampened net-aerobic VO2 scaling ((VO2−3.5)/(current−3.5))^0.65. Garmin Watch column is reference only.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
