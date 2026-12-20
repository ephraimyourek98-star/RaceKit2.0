import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import {
  PRIMARY_DISTANCES,
  PredictionEngine,
  formatTime,
  parseDistanceMeters,
} from '../lib/predictionEngine';
import type {
  CourseConditions,
  Effort,
  ShoeId,
  SplitStrategy,
  SurfaceType,
  WindDirection,
} from '../lib/types';

const ADJUSTMENT_LABELS: Record<string, string> = {
  temperature: 'Temperature',
  humidity: 'Humidity',
  wind: 'Wind',
  elevation: 'Elevation grade',
  surface: 'Surface',
  altitude: 'Altitude',
};

const MODEL_LABELS: Record<string, string> = {
  calibrated_riegel: 'Pete Riegel formula',
  critical_speed: "Critical speed + D'",
  daniels_vdot: 'Jack Daniels VDOT',
  standard_riegel: 'Standard Riegel',
};

const BENCHMARK_DISTANCES = ['800m', '1600m', '1 Mile', '5K', '10K', 'Half Marathon', 'Marathon'];

const SURFACE_OPTIONS: Array<{ value: SurfaceType; label: string }> = [
  { value: 'road', label: 'Road / paved' },
  { value: 'track', label: 'Track (all-weather)' },
  { value: 'treadmill', label: 'Treadmill' },
  { value: 'gravel', label: 'Gravel' },
  { value: 'xc', label: 'Cross country / grass' },
  { value: 'trail', label: 'Trail / dirt' },
];

const WIND_OPTIONS: Array<{ value: WindDirection; label: string }> = [
  { value: 'mixed', label: 'Mixed / loop' },
  { value: 'head', label: 'Headwind' },
  { value: 'tail', label: 'Tailwind' },
  { value: 'cross', label: 'Crosswind' },
];

const DEFAULT_CONDITIONS: CourseConditions = {
  surface: 'road',
  elevation_gain_ft: 0,
  elevation_loss_ft: 0,
  altitude_ft: 0,
  temperature_f: 50,
  humidity_pct: 50,
  wind_mph: 0,
  wind_direction: 'mixed',
  shoe_type: 'custom_standard' as ShoeId,
  use_readiness: false,
  hrv_status: 'BALANCED',
  sleep_score: 80,
  body_battery: 75,
};

interface RacePredictorViewProps {
  selectedDistance: string;
  onSelectDistance: (dist: string) => void;
  onNotify?: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

export function RacePredictorView({
  selectedDistance,
  onSelectDistance,
}: RacePredictorViewProps) {
  const [benchmarkDist, setBenchmarkDist] = useState('5K');
  const [benchmarkHours, setBenchmarkHours] = useState(0);
  const [benchmarkMin, setBenchmarkMin] = useState(20);
  const [benchmarkSec, setBenchmarkSec] = useState(0);

  const [conditions, setConditions] = useState<CourseConditions>(DEFAULT_CONDITIONS);
  const [splitStrategy, setSplitStrategy] = useState<SplitStrategy>('even');
  const [showModels, setShowModels] = useState(true);

  const benchmarkTimeS = useMemo(() => {
    const h = Number.isFinite(benchmarkHours) ? Math.max(0, Math.min(12, benchmarkHours)) : 0;
    const m = Number.isFinite(benchmarkMin) ? Math.max(0, Math.min(59, benchmarkMin)) : 0;
    const s = Number.isFinite(benchmarkSec) ? Math.max(0, Math.min(59.9, benchmarkSec)) : 0;
    return Math.max(30, h * 3600 + m * 60 + s);
  }, [benchmarkHours, benchmarkMin, benchmarkSec]);

  const standardEngine = useMemo(() => {
    const distM = parseDistanceMeters(benchmarkDist);
    const effort: Effort = {
      id: 'standard_benchmark',
      label: benchmarkDist,
      distance_m: distM,
      time_s: benchmarkTimeS,
      time_fmt: formatTime(benchmarkTimeS),
      date: new Date().toISOString().slice(0, 10),
      source: 'manual',
    };
    return new PredictionEngine(
      [effort],
      null,
      { longest_run_miles: 26.2, avg_weekly_miles: 50 },
      60,
      null,
      { applyVolumePenalty: false }
    );
  }, [benchmarkDist, benchmarkTimeS]);

  const prediction = useMemo(
    () =>
      standardEngine.predict(selectedDistance, {
        ...conditions,
        shoe_type: 'custom_standard' as ShoeId,
        use_readiness: false,
      }),
    [standardEngine, selectedDistance, conditions]
  );

  const splits = useMemo(
    () => standardEngine.generateSplits(prediction, splitStrategy),
    [standardEngine, prediction, splitStrategy]
  );

  const computedVdot = useMemo(() => {
    const v = standardEngine.vdotFromPerformance(
      parseDistanceMeters(benchmarkDist),
      benchmarkTimeS
    );
    return v && Number.isFinite(v) ? v.toFixed(1) : '—';
  }, [standardEngine, benchmarkDist, benchmarkTimeS]);

  const handleResetDefaults = () => {
    setBenchmarkDist('5K');
    setBenchmarkHours(0);
    setBenchmarkMin(20);
    setBenchmarkSec(0);
    setConditions(DEFAULT_CONDITIONS);
    setSplitStrategy('even');
  };

  return (
    <div className="space-y-6 rk-fade-in">
      {/* Top header and distance selector */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl sm:text-[28px] font-medium text-[#ededed]">
              Race predictor
            </h1>
            <p className="mt-1 text-xs text-[#85858b] tabular-nums">
              Standard race equivalent calculator · VDOT {computedVdot}
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetDefaults}
            className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-3 py-2 text-xs font-medium text-[#ededed] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98]"
          >
            <RotateCcw className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
            Reset defaults
          </button>
        </div>

        <div role="group" aria-label="Target race distance" className="flex items-center gap-1 overflow-x-auto pb-1">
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

      {/* Hero prediction card */}
      <section className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-8">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#85858b]">
              <span>{selectedDistance} forecast</span>
              <span aria-hidden="true">·</span>
              <span className="text-[#ededed]">
                From {benchmarkDist} ({formatTime(benchmarkTimeS)})
              </span>
            </div>

            <div
              className="mt-2 font-mono text-5xl sm:text-6xl font-medium tracking-tight tabular-nums text-[#ededed]"
              data-testid="hero-predicted-time"
            >
              {prediction.time_fmt}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums">
              <span className="inline-flex items-center gap-2 font-medium text-[#ededed]">
                <span aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-[#FF5A36]" />
                Goal {prediction.pace_per_mile}/mi
              </span>
              <span className="inline-flex items-center gap-2 border-l border-[rgba(237,237,237,0.08)] pl-3 text-[#a1a1a6]">
                <span aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-[#4cc38a]" />
                Fast {prediction.fast_fmt}
              </span>
              <span className="inline-flex items-center gap-2 border-l border-[rgba(237,237,237,0.08)] pl-3 text-[#a1a1a6]">
                <span aria-hidden="true" className="h-[6px] w-[6px] rounded-full bg-[#d99b38]" />
                Slow {prediction.slow_fmt}
              </span>
            </div>

            {/* Environmental impact summary and breakdown */}
            {(() => {
              const adjEntries = Object.entries(prediction.adjustments)
                .filter(([k]) => k in ADJUSTMENT_LABELS)
                .map(([k, v]) => [k, Number(v.toFixed(1))] as const);
              const sumPct = adjEntries.reduce((acc, [, v]) => acc + v, 0);
              const displayTotalPct = Number(sumPct.toFixed(1));

              return (
                <div className="mt-4 space-y-2 border-t border-[rgba(237,237,237,0.08)] pt-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span className="inline-flex items-center gap-2 font-medium tabular-nums text-[#ededed]">
                      <span
                        aria-hidden="true"
                        className={`h-[6px] w-[6px] rounded-full ${
                          displayTotalPct > 0.05
                            ? 'bg-[#e5484d]'
                            : displayTotalPct < -0.05
                              ? 'bg-[#4cc38a]'
                              : 'bg-[#85858b]'
                        }`}
                      />
                      {displayTotalPct > 0.05
                        ? `+${displayTotalPct.toFixed(1)}% weather and course penalty`
                        : displayTotalPct < -0.05
                          ? `${displayTotalPct.toFixed(1)}% faster from conditions`
                          : 'Neutral environmental conditions (0.0%)'}
                    </span>
                  </div>

                  {adjEntries.length > 0 && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums">
                      {adjEntries.map(([k, v], idx) => (
                        <span
                          key={k}
                          className={`inline-flex items-center gap-2 ${
                            idx > 0 ? 'border-l border-[rgba(237,237,237,0.08)] pl-3' : ''
                          }`}
                        >
                          <span
                            aria-hidden="true"
                            className={`h-[6px] w-[6px] rounded-full ${
                              v < 0
                                ? 'bg-[#4cc38a]'
                                : v > 0
                                  ? 'bg-[#e5484d]'
                                  : 'bg-[#85858b]'
                            }`}
                          />
                          <span className="text-[#85858b]">{ADJUSTMENT_LABELS[k] || k}</span>
                          <span className={v === 0 ? 'text-[#a1a1a6]' : 'text-[#ededed]'}>
                            {v > 0 ? `+${v.toFixed(1)}%` : `${v.toFixed(1)}%`}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          {/* Model ensemble disclosure */}
          <div className="w-full lg:w-80 rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#141415] p-4 text-xs">
            <button
              type="button"
              aria-expanded={showModels}
              onClick={() => setShowModels((v) => !v)}
              className="rk-focus flex w-full items-center justify-between rounded-lg font-medium text-[#ededed] transition-colors duration-150 ease-[var(--ease-rk)] hover:text-[#FF5A36]"
            >
              <span>Prediction models</span>
              {showModels ? (
                <ChevronUp className="h-4 w-4 text-[#85858b]" strokeWidth={1.5} />
              ) : (
                <ChevronDown className="h-4 w-4 text-[#85858b]" strokeWidth={1.5} />
              )}
            </button>

            {showModels && (
              <div className="mt-3 space-y-2 border-t border-[rgba(237,237,237,0.08)] pt-3">
                {Object.entries(prediction.models).map(([k, m]) => (
                  <div key={k} className="flex items-center justify-between gap-3">
                    <span className="text-[#a1a1a6]">{MODEL_LABELS[k] ?? k}</span>
                    <span className="shrink-0 font-mono font-medium tabular-nums text-[#ededed]">
                      {m.time_fmt}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Standard inputs: Benchmark & Conditions */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Benchmark time input */}
        <div className="space-y-4 rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6 lg:col-span-5">
          <div>
            <h2 className="text-sm font-medium text-[#ededed]">Benchmark race time</h2>
            <p className="mt-1 text-xs text-[#85858b]">
              Enter a recent race or time trial result
            </p>
          </div>

          <div className="space-y-2">
            <label htmlFor="benchmark-dist" className="block text-xs font-medium text-[#a1a1a6]">
              Benchmark distance
            </label>
            <select
              id="benchmark-dist"
              value={benchmarkDist}
              onChange={(e) => setBenchmarkDist(e.target.value)}
              className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs font-medium text-[#ededed]"
            >
              {BENCHMARK_DISTANCES.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-2">
              <label htmlFor="benchmark-hours" className="block text-xs font-medium text-[#a1a1a6]">
                Hours
              </label>
              <input
                id="benchmark-hours"
                type="number"
                min={0}
                max={12}
                value={benchmarkHours}
                onChange={(e) => setBenchmarkHours(Math.max(0, parseInt(e.target.value, 10) || 0))}
                className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
              />
            </div>
            <div className="space-y-2">
              <label htmlFor="benchmark-min" className="block text-xs font-medium text-[#a1a1a6]">
                Minutes
              </label>
              <input
                id="benchmark-min"
                type="number"
                min={0}
                max={59}
                value={benchmarkMin}
                onChange={(e) =>
                  setBenchmarkMin(Math.max(0, Math.min(59, parseInt(e.target.value, 10) || 0)))
                }
                className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
              />
            </div>
            <div className="space-y-2">
              <label htmlFor="benchmark-sec" className="block text-xs font-medium text-[#a1a1a6]">
                Seconds
              </label>
              <input
                id="benchmark-sec"
                type="number"
                min={0}
                max={59}
                value={benchmarkSec}
                onChange={(e) =>
                  setBenchmarkSec(Math.max(0, Math.min(59, parseInt(e.target.value, 10) || 0)))
                }
                className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
              />
            </div>
          </div>
        </div>

        {/* Standard course & weather conditions */}
        <div className="space-y-5 rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6 lg:col-span-7">
          <div>
            <h2 className="text-sm font-medium text-[#ededed]">Course and weather conditions</h2>
            <p className="mt-1 text-xs text-[#85858b]">
              Adjust surface, elevation, temperature, humidity, and wind
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <label htmlFor="cond-surface" className="block text-xs font-medium text-[#a1a1a6]">
                Surface
              </label>
              <select
                id="cond-surface"
                value={conditions.surface}
                onChange={(e) =>
                  setConditions({ ...conditions, surface: e.target.value as SurfaceType })
                }
                className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs font-medium text-[#ededed]"
              >
                {SURFACE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <label htmlFor="cond-wind-dir" className="block text-xs font-medium text-[#a1a1a6]">
                Wind direction
              </label>
              <select
                id="cond-wind-dir"
                value={conditions.wind_direction}
                onChange={(e) =>
                  setConditions({ ...conditions, wind_direction: e.target.value as WindDirection })
                }
                className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs font-medium text-[#ededed]"
              >
                {WIND_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <label htmlFor="cond-gain" className="block text-xs font-medium text-[#a1a1a6]">
                Elevation gain (ft)
              </label>
              <input
                id="cond-gain"
                type="number"
                min={0}
                max={10000}
                value={conditions.elevation_gain_ft}
                onChange={(e) =>
                  setConditions({
                    ...conditions,
                    elevation_gain_ft: Math.max(0, parseInt(e.target.value, 10) || 0),
                  })
                }
                className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="cond-loss" className="block text-xs font-medium text-[#a1a1a6]">
                Elevation loss (ft)
              </label>
              <input
                id="cond-loss"
                type="number"
                min={0}
                max={10000}
                value={conditions.elevation_loss_ft ?? 0}
                onChange={(e) =>
                  setConditions({
                    ...conditions,
                    elevation_loss_ft: Math.max(0, parseInt(e.target.value, 10) || 0),
                  })
                }
                className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="cond-alt" className="block text-xs font-medium text-[#a1a1a6]">
                Altitude (ft)
              </label>
              <input
                id="cond-alt"
                type="number"
                min={0}
                max={15000}
                value={conditions.altitude_ft}
                onChange={(e) =>
                  setConditions({
                    ...conditions,
                    altitude_ft: Math.max(0, parseInt(e.target.value, 10) || 0),
                  })
                }
                className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-[rgba(237,237,237,0.08)] pt-4 sm:grid-cols-3">
            <div>
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="cond-temp" className="text-[#a1a1a6]">
                  Temperature
                </label>
                <span className="font-mono font-medium tabular-nums text-[#ededed]">
                  {conditions.temperature_f}°F
                </span>
              </div>
              <input
                id="cond-temp"
                type="range"
                min={10}
                max={100}
                value={conditions.temperature_f}
                onChange={(e) =>
                  setConditions({ ...conditions, temperature_f: Number(e.target.value) })
                }
                className="racekit-slider mt-2 w-full"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="cond-humidity" className="text-[#a1a1a6]">
                  Humidity
                </label>
                <span className="font-mono font-medium tabular-nums text-[#ededed]">
                  {conditions.humidity_pct}%
                </span>
              </div>
              <input
                id="cond-humidity"
                type="range"
                min={10}
                max={100}
                value={conditions.humidity_pct}
                onChange={(e) =>
                  setConditions({ ...conditions, humidity_pct: Number(e.target.value) })
                }
                className="racekit-slider mt-2 w-full"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="cond-wind" className="text-[#a1a1a6]">
                  Wind speed
                </label>
                <span className="font-mono font-medium tabular-nums text-[#ededed]">
                  {conditions.wind_mph} mph
                </span>
              </div>
              <input
                id="cond-wind"
                type="range"
                min={0}
                max={35}
                value={conditions.wind_mph}
                onChange={(e) =>
                  setConditions({ ...conditions, wind_mph: Number(e.target.value) })
                }
                className="racekit-slider mt-2 w-full"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Race pacing splits table */}
      <section className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(237,237,237,0.08)] pb-4">
          <div>
            <h2 className="text-sm font-medium text-[#ededed]">Race pacing splits</h2>
            <p className="mt-1 text-xs text-[#85858b]">
              Target splits for {selectedDistance} ({prediction.time_fmt})
            </p>
          </div>
          <select
            aria-label="Split pacing strategy"
            value={splitStrategy}
            onChange={(e) => setSplitStrategy(e.target.value as SplitStrategy)}
            className="rk-focus rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-3 py-2 text-xs font-medium text-[#ededed]"
          >
            <option value="even">Even split</option>
            <option value="negative">Negative split (−2%)</option>
          </select>
        </div>

        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-left">
            <thead>
              <tr className="border-b border-[rgba(237,237,237,0.08)] text-xs font-normal text-[#85858b]">
                <th scope="col" className="py-2 pr-4 font-normal">Segment</th>
                <th scope="col" className="py-2 pl-4 text-right font-normal">Split</th>
                <th scope="col" className="py-2 pl-6 text-right font-normal">Elapsed</th>
                <th scope="col" className="py-2 pl-6 text-right font-normal">Pace</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(237,237,237,0.08)]">
              {splits.map((s) => (
                <tr key={s.label}>
                  <td className="py-3 pr-4 align-top">
                    <div className="text-sm font-medium text-[#ededed]">{s.label}</div>
                    <div className="mt-1 text-xs text-[#85858b]">{s.cue}</div>
                  </td>
                  <td className="py-3 pl-4 text-right align-top font-mono text-sm font-medium tabular-nums text-[#ededed] whitespace-nowrap">
                    {s.segment_time_fmt}
                  </td>
                  <td className="py-3 pl-6 text-right align-top font-mono text-sm tabular-nums text-[#a1a1a6] whitespace-nowrap">
                    {s.cumulative_time_fmt}
                  </td>
                  <td className="py-3 pl-6 text-right align-top font-mono text-sm font-medium tabular-nums text-[#ededed] whitespace-nowrap">
                    {s.pace_per_mile}/mi
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
