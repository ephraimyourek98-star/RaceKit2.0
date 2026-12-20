import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudSun,
  Flag,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import { ElevationProfileChart } from './TelemetryCharts';
import { MetricInfoPopover } from './MetricInfoPopover';
import {
  PRIMARY_DISTANCES,
  PredictionEngine,
  formatTime,
  normalizeSurface,
  parseDistanceMeters,
} from '../lib/predictionEngine';
import { PRESET_COURSES } from '../lib/seedData';
import type {
  CourseConditions,
  CoursePreset,
  Effort,
  FitnessMetrics,
  GarminRacePredictions,
  RacePrediction,
  RaceWeatherSync,
  ShoeComparison,
  ShoeId,
  SplitStrategy,
  SurfaceType,
  TrainingZones,
} from '../lib/types';

const ADJUSTMENT_LABELS: Record<string, string> = {
  temperature: 'Temperature',
  humidity: 'Humidity',
  wind: 'Wind',
  elevation: 'Elevation grade',
  surface: 'Surface',
  shoes: 'Shoe / spikes',
  altitude: 'Altitude',
  readiness: 'Readiness gate',
};

const READINESS_LABELS: Record<RacePrediction['readiness_status'], string> = {
  READY: 'Ready',
  'VOLUME STRETCH': 'Volume stretch',
  'HIGH BONK RISK': 'High bonk risk',
};

const SHOE_TAG_LABELS: Record<ShoeComparison['tag'], string> = {
  OPTIMAL: 'Optimal',
  VIABLE: 'Viable',
  'TRAINING HEAVY': 'Training heavy',
  'SURFACE HAZARD': 'Surface hazard',
};

const SHOE_CATEGORY_LABELS: Record<'track' | 'xc' | 'road' | 'trainer', string> = {
  track: 'Track spike',
  xc: 'XC spike',
  road: 'Super-shoe / flat',
  trainer: 'Daily trainer',
};

interface CustomShoe {
  shoe_id: string;
  name: string;
  category: 'track' | 'xc' | 'road' | 'trainer';
  weight_g: number;
}

function getShoeCategory(shoeId: string): 'track' | 'xc' | 'road' | 'trainer' {
  if (['dragonfly_track', 'dragonfly_elite', 'victory_2', 'avanti_tyo', 'fuelcell_sc_ldx'].includes(shoeId)) {
    return 'track';
  }
  if (['dragonfly_xc', 'rival_xc_7'].includes(shoeId)) {
    return 'xc';
  }
  if (['streakfly', 'vaporfly_next2'].includes(shoeId)) {
    return 'road';
  }
  return 'trainer';
}

interface RacePredictorViewProps {
  engine: PredictionEngine;
  fitness: FitnessMetrics;
  zones: TrainingZones;
  efforts: Effort[];
  hasSyncedHealth: boolean;
  garminPredictions?: GarminRacePredictions | null;
  selectedDistance: string;
  selectedCourseId: string;
  conditions: CourseConditions;
  raceDate: string;
  raceTime: string;
  syncedWeather: RaceWeatherSync | null;
  targetRace?: { name: string; dist: string; day: string } | null;
  onSelectDistance: (dist: string) => void;
  onSelectCourse: (courseId: string) => void;
  onSetTargetRace?: (race: { name: string; dist: string; day: string } | null) => void;
  onChangeConditions: (next: CourseConditions) => void;
  onChangeRaceDate: (date: string) => void;
  onChangeRaceTime: (time: string) => void;
  onSyncedWeather: (w: RaceWeatherSync) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const MODEL_LABELS: Record<string, string> = {
  calibrated_riegel: 'Calibrated Pete Riegel curve',
  critical_speed: "Critical speed + D' (Monod-Scherrer)",
  daniels_vdot: 'Jack Daniels VDOT',
  standard_riegel: 'Standard Riegel fallback',
};

const SOURCE_LABELS: Record<RaceWeatherSync['source'], string> = {
  hourly_forecast: 'Race-time hourly forecast',
  current: 'Current conditions',
  historical_actual: 'Historical race-day weather',
  historical_reference: 'Seasonal historical reference',
};

export function RacePredictorView({
  engine,
  fitness,
  garminPredictions = null,
  selectedDistance,
  selectedCourseId,
  conditions,
  raceDate,
  raceTime,
  syncedWeather,
  targetRace,
  onSelectDistance,
  onSelectCourse,
  onSetTargetRace,
  onChangeConditions,
  onChangeRaceDate,
  onChangeRaceTime,
  onSyncedWeather,
  onNotify,
}: RacePredictorViewProps) {
  const [splitStrategy, setSplitStrategy] = useState<SplitStrategy>('course_gap');
  const [showModels, setShowModels] = useState(true);
  const [weatherLoading, setWeatherLoading] = useState(false);

  // Custom Race Builder state
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [newRaceName, setNewRaceName] = useState('');
  const [newRaceDist, setNewRaceDist] = useState('5K');
  const [newRaceDate, setNewRaceDate] = useState(raceDate || '2026-11-26');
  const [newRaceTime, setNewRaceTime] = useState(raceTime || '08:30');
  const [newRaceSurface, setNewRaceSurface] = useState<SurfaceType>('road');
  const [newRaceElev, setNewRaceElev] = useState<number>(50);
  const [newRaceCity, setNewRaceCity] = useState('Glasgow, DE');

  // Shoe Category Filter & Custom Shoe state
  const [shoeFilter, setShoeFilter] = useState<'all' | 'track' | 'xc' | 'road' | 'trainer'>('all');
  const [showAddShoeModal, setShowAddShoeModal] = useState(false);
  const [customShoeName, setCustomShoeName] = useState('');
  const [customShoeCategory, setCustomShoeCategory] = useState<'track' | 'xc' | 'road' | 'trainer'>('track');
  const [customShoeWeight, setCustomShoeWeight] = useState(135);

  useEffect(() => {
    if (!showCustomModal && !showAddShoeModal) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showCustomModal) setShowCustomModal(false);
        if (showAddShoeModal) setShowAddShoeModal(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showCustomModal, showAddShoeModal]);

  // Load custom races from localStorage
  const [customCourses, setCustomCourses] = useState<CoursePreset[]>(() => {
    try {
      const raw = localStorage.getItem('racekit_custom_courses');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  // Load custom shoes from localStorage
  const [customShoes, setCustomShoes] = useState<CustomShoe[]>(() => {
    try {
      const raw = localStorage.getItem('racekit_custom_shoes');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter(
            (s): s is CustomShoe =>
              Boolean(s) &&
              typeof s.shoe_id === 'string' &&
              typeof s.name === 'string' &&
              ['track', 'xc', 'road', 'trainer'].includes(s.category) &&
              typeof s.weight_g === 'number' &&
              Number.isFinite(s.weight_g)
          )
        : [];
    } catch {
      return [];
    }
  });

  const allCourses = useMemo(() => {
    return [...customCourses, ...PRESET_COURSES];
  }, [customCourses]);

  const activeCourse = useMemo(
    () => allCourses.find((c) => c.course_id === selectedCourseId) ?? allCourses[0],
    [allCourses, selectedCourseId]
  );

  const isCurrentTargetActive = Boolean(
    targetRace &&
      (targetRace.name === activeCourse.name ||
        (targetRace.name.toLowerCase().includes('pie') && activeCourse.course_id.includes('pie')))
  );

  const handlePinAsTarget = () => {
    const d = new Date(`${raceDate}T12:00:00`);
    const dayOfWeek =
      ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()] ||
      'Thursday';
    onSetTargetRace?.({
      name: activeCourse.name,
      dist: selectedDistance,
      day: dayOfWeek,
    });
    onNotify(
      `Target race pinned: "${activeCourse.name}" (${selectedDistance}) on ${dayOfWeek}. Race week taper auto-applied to schedule.`,
      'success'
    );
  };

  const handleSaveCustomRace = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRaceName.trim()) return;
    const cid = `custom_${Date.now()}`;
    const newCourse: CoursePreset = {
      course_id: cid,
      name: newRaceName.trim(),
      short_name: newRaceName.trim().slice(0, 24),
      distance_label: newRaceDist,
      surface: newRaceSurface,
      elevation_gain_ft: newRaceElev,
      elevation_loss_ft: newRaceElev,
      altitude_ft: 80,
      lat: 39.6079,
      lon: -75.7369,
      max_incline_pct: 3.5,
      max_decline_pct: -3.5,
      description: `Custom ${newRaceDist} race at ${newRaceCity || 'local course'}. Surface: ${newRaceSurface}, elevation +${newRaceElev}ft.`,
      profile: [],
      is_preset: false,
    };
    const updated = [newCourse, ...customCourses];
    setCustomCourses(updated);
    try {
      localStorage.setItem('racekit_custom_courses', JSON.stringify(updated));
    } catch {}

    onSelectCourse(cid);
    onSelectDistance(newRaceDist);
    onChangeRaceDate(newRaceDate);
    onChangeRaceTime(newRaceTime);

    // Compute day of week
    const d = new Date(`${newRaceDate}T12:00:00`);
    const dayOfWeek =
      ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()] ||
      'Thursday';

    onSetTargetRace?.({
      name: newCourse.name,
      dist: newRaceDist,
      day: dayOfWeek,
    });

    onNotify(
      `Custom race added and pinned: "${newCourse.name}" (${newRaceDist}) on ${dayOfWeek}`,
      'success'
    );
    setShowCustomModal(false);
  };

  const selectedDistanceMi = useMemo(
    () => parseDistanceMeters(selectedDistance) / 1609.344,
    [selectedDistance]
  );

  const effectiveConditions = useMemo<CourseConditions>(() => {
    const resolvedSurface = normalizeSurface(activeCourse?.surface || conditions.surface);
    return {
      ...conditions,
      surface: resolvedSurface,
      elevation_gain_ft: activeCourse?.elevation_gain_ft ?? conditions.elevation_gain_ft,
      elevation_loss_ft: activeCourse?.elevation_loss_ft ?? conditions.elevation_loss_ft,
      altitude_ft: activeCourse?.altitude_ft ?? conditions.altitude_ft,
    };
  }, [conditions, activeCourse]);

  const prediction = useMemo(
    () => engine.predict(selectedDistance, effectiveConditions),
    [engine, selectedDistance, effectiveConditions]
  );

  const splits = useMemo(
    () => engine.generateSplits(prediction, splitStrategy, activeCourse.profile),
    [engine, prediction, splitStrategy, activeCourse.profile]
  );

  const shoeMatrix = useMemo(
    () => engine.compareShoes(selectedDistance, effectiveConditions),
    [engine, selectedDistance, effectiveConditions]
  );

  const handleRemoveCustomShoe = (shoeId: string, shoeName: string) => {
    const updated = customShoes.filter((s) => s.shoe_id !== shoeId);
    setCustomShoes(updated);
    try {
      localStorage.setItem('racekit_custom_shoes', JSON.stringify(updated));
    } catch {}
    if (conditions.shoe_type === shoeId) {
      const fallbackShoe = shoeMatrix[0]?.shoe_id ?? 'streakfly';
      onChangeConditions({
        ...conditions,
        shoe_type: fallbackShoe as ShoeId,
      });
    }
    onNotify(`Removed ${shoeName} from shoe rotation`, 'info');
  };

  const handleSyncWeather = async (useRaceSchedule: boolean) => {
    setWeatherLoading(true);
    try {
      const qs = new URLSearchParams({
        lat: String(activeCourse.lat),
        lon: String(activeCourse.lon),
      });
      if (useRaceSchedule && raceDate) {
        qs.set('date', raceDate);
        qs.set('time', raceTime || '08:30');
      }

      const res = await fetch(`/api/weather?${qs.toString()}`);
      const data = (await res.json()) as Partial<RaceWeatherSync> & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Weather fetch failed');

      const nextTemp = Math.max(10, Math.min(100, Number(data.temp_f ?? 50)));
      const nextHumid = Math.max(10, Math.min(100, Number(data.humidity ?? 50)));
      const nextWind = Math.max(0, Math.min(40, Number(data.wind_mph ?? 0)));

      onChangeConditions({
        ...conditions,
        temperature_f: nextTemp,
        humidity_pct: nextHumid,
        wind_mph: nextWind,
        wind_direction: 'mixed', // Park/road 5Ks are loops with offsetting tailwind/sheltered segments
      });

      const weatherRecord: RaceWeatherSync = {
        temp_f: nextTemp,
        humidity: nextHumid,
        wind_mph: nextWind,
        wind_deg: data.wind_deg ?? null,
        wind_compass: data.wind_compass ?? 'Var',
        weather_code: data.weather_code ?? 0,
        condition_label: data.condition_label ?? 'Fair',
        target_datetime: data.target_datetime ?? `${raceDate} ${raceTime}`,
        timezone_abbr: data.timezone_abbr ?? 'Local',
        source: data.source ?? (useRaceSchedule ? 'hourly_forecast' : 'current'),
        note: data.note,
      };
      onSyncedWeather(weatherRecord);

      onNotify(
        `Synced ${SOURCE_LABELS[weatherRecord.source]} for ${activeCourse.short_name}: ${nextTemp}°F · ${nextHumid}% RH · ${nextWind} mph ${weatherRecord.wind_compass}`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Weather unavailable', 'error');
    } finally {
      setWeatherLoading(false);
    }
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
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#85858b]">
              <div className="flex items-center gap-1">
                <span className="tabular-nums">VDOT {fitness.vo2max ?? '—'}</span>
                <MetricInfoPopover metricKey="vdot" />
              </div>
              <span aria-hidden="true">·</span>
              <div className="flex items-center gap-1">
                <span className="tabular-nums">Critical speed {fitness.critical_speed_pace}</span>
                <MetricInfoPopover metricKey="cs" />
              </div>
              <span aria-hidden="true">·</span>
              <div className="flex items-center gap-1">
                <span className="tabular-nums">D&apos; {fitness.d_prime_m ? `${fitness.d_prime_m}m` : '—'}</span>
                <MetricInfoPopover metricKey="d_prime" />
              </div>
              <span aria-hidden="true">·</span>
              <span>Weather and course grade-adjusted</span>
            </div>
          </div>
          <span className="rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#19191b] px-3 py-1 font-mono text-xs tabular-nums text-[#a1a1a6]">
            {fitness.fatigue_profile}
          </span>
        </div>

        <div role="group" aria-label="Race distance" className="flex items-center gap-1 overflow-x-auto pb-1">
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
              <span className="text-[#ededed]">{activeCourse.short_name}</span>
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

            {/* Garmin watch benchmark vs RaceKit adjusted forecast */}
            {(() => {
              if (!garminPredictions) return null;
              const byDist: Record<string, number | null> = {
                '5K': garminPredictions.time_5k_s,
                '10K': garminPredictions.time_10k_s,
                'Half Marathon': garminPredictions.time_half_s,
                Marathon: garminPredictions.time_marathon_s,
              };
              const match = byDist[selectedDistance];
              const refLabel = match ? selectedDistance : (Object.keys(byDist).find((k) => byDist[k]) ?? null);
              const refTime = refLabel ? byDist[refLabel] : null;
              if (!refLabel || !refTime) return null;
              const delta = match ? prediction.time_s - match : null;
              return (
                <div
                  className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-[#85858b]"
                  data-testid="garmin-watch-forecast"
                >
                  <span>
                    Garmin watch{match ? '' : ` (${refLabel})`}{' '}
                    <span className="font-mono text-[#ededed]">{formatTime(refTime)}</span>
                  </span>
                  {delta !== null && (
                    <span className="border-l border-[rgba(237,237,237,0.08)] pl-3">
                      RaceKit is <span className="font-mono text-[#a1a1a6]">{formatTime(Math.abs(delta))}</span>{' '}
                      {delta <= 0 ? 'faster' : 'slower'} after course, weather, and shoe adjustments
                    </span>
                  )}
                </div>
              );
            })()}

            {/* Environmental impact summary and breakdown */}
            {(() => {
              const adjEntries = Object.entries(prediction.adjustments).map(
                ([k, v]) => [k, Number(v.toFixed(1))] as const
              );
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
                    {syncedWeather && (
                      <span className="font-mono text-xs tabular-nums text-[#85858b]">
                        {syncedWeather.temp_f}°F · {syncedWeather.humidity}% RH · {syncedWeather.wind_mph} mph wind
                      </span>
                    )}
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

            {prediction.readiness_status !== 'READY' && (
              <div className="mt-4 rounded-lg border border-[rgba(217,155,56,0.28)] bg-[rgba(217,155,56,0.1)] px-3 py-2 text-xs text-[#d99b38]">
                <span className="font-medium">{READINESS_LABELS[prediction.readiness_status]}:</span>{' '}
                {prediction.readiness_note}
              </div>
            )}
          </div>

          {/* Model ensemble disclosure */}
          <div className="w-full lg:w-80 rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#141415] p-4 text-xs">
            <button
              type="button"
              aria-expanded={showModels}
              onClick={() => setShowModels((v) => !v)}
              className="rk-focus flex w-full items-center justify-between rounded-lg font-medium text-[#ededed] transition-colors duration-150 ease-[var(--ease-rk)] hover:text-[#FF5A36]"
            >
              <span>Multi-model ensemble</span>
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
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="text-[#a1a1a6]">{MODEL_LABELS[k] ?? k}</span>
                      {k === 'critical_speed' && <MetricInfoPopover metricKey="cs" iconOnly />}
                      {k === 'daniels_vdot' && <MetricInfoPopover metricKey="vdot" iconOnly />}
                    </div>
                    <span className="shrink-0 font-mono font-medium tabular-nums text-[#ededed]">{m.time_fmt}</span>
                  </div>
                ))}
                {prediction.volume_penalty_pct > 0 && (
                  <div className="flex items-center justify-between text-[#d99b38]">
                    <span>Volume durability</span>
                    <span className="font-mono font-medium tabular-nums">+{prediction.volume_penalty_pct}%</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Course, weather, and shoe rotation */}
      <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-5 rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6 lg:col-span-7">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="course-preset-select" className="text-xs font-medium text-[#a1a1a6]">
                Target course and race profile
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCustomModal(true)}
                  className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-3 py-2 text-xs font-medium text-[#ededed] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98]"
                >
                  <Plus className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
                  Add custom race
                </button>
                <button
                  type="button"
                  onClick={handlePinAsTarget}
                  className={`rk-focus inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                    isCurrentTargetActive
                      ? 'border-[rgba(76,195,138,0.28)] bg-[rgba(76,195,138,0.1)] text-[#4cc38a]'
                      : 'border-[rgba(237,237,237,0.08)] bg-[#232325] text-[#ededed] hover:bg-[rgba(237,237,237,0.12)]'
                  }`}
                >
                  {isCurrentTargetActive ? (
                    <>
                      <CheckCircle2 className="h-4 w-4" strokeWidth={1.5} />
                      Active target race
                    </>
                  ) : (
                    <>
                      <Flag className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
                      Pin as target race
                    </>
                  )}
                </button>
              </div>
            </div>

            <select
              id="course-preset-select"
              value={selectedCourseId}
              onChange={(e) => {
                const cid = e.target.value;
                onSelectCourse(cid);
                const found = allCourses.find((c) => c.course_id === cid);
                if (found) {
                  if (found.distance_label) {
                    onSelectDistance(found.distance_label);
                  }
                  const normSurf = normalizeSurface(found.surface);
                  const defaultShoe =
                    normSurf === 'track'
                      ? 'dragonfly_track'
                      : normSurf === 'xc'
                        ? 'dragonfly_xc'
                        : 'streakfly';
                  onChangeConditions({
                    ...conditions,
                    surface: normSurf,
                    shoe_type: defaultShoe,
                    elevation_gain_ft: found.elevation_gain_ft,
                    elevation_loss_ft: found.elevation_loss_ft,
                    altitude_ft: found.altitude_ft,
                  });
                }
              }}
              className="rk-focus mt-2 w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs font-medium text-[#ededed]"
            >
              {customCourses.length > 0 && (
                <optgroup label="Custom races">
                  {customCourses.map((c) => (
                    <option key={c.course_id} value={c.course_id}>
                      {c.name} ({c.distance_label})
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Preset courses">
                {PRESET_COURSES.map((c) => (
                  <option key={c.course_id} value={c.course_id}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            </select>
            <p className="mt-2 text-xs leading-relaxed text-[#85858b]">{activeCourse.description}</p>
          </div>

          {/* Weather sync controls */}
          <div className="border-t border-[rgba(237,237,237,0.08)] pt-4">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[140px] flex-1">
                <label
                  htmlFor="race-date-input"
                  className="flex items-center gap-2 text-xs font-medium text-[#a1a1a6]"
                >
                  <Calendar className="h-4 w-4 text-[#85858b]" strokeWidth={1.5} />
                  Race date
                </label>
                <input
                  id="race-date-input"
                  type="date"
                  value={raceDate}
                  onChange={(e) => onChangeRaceDate(e.target.value)}
                  className="rk-focus mt-2 w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
                />
              </div>

              <div className="w-[132px]">
                <label
                  htmlFor="race-time-input"
                  className="flex items-center gap-2 text-xs font-medium text-[#a1a1a6]"
                >
                  <Clock className="h-4 w-4 text-[#85858b]" strokeWidth={1.5} />
                  Start time
                </label>
                <input
                  id="race-time-input"
                  type="time"
                  value={raceTime}
                  onChange={(e) => onChangeRaceTime(e.target.value)}
                  className="rk-focus mt-2 w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
                />
              </div>

              <button
                type="button"
                onClick={() => handleSyncWeather(true)}
                disabled={weatherLoading || !raceDate}
                className="rk-focus inline-flex shrink-0 items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-4 py-2 text-xs font-medium text-[#ededed] whitespace-nowrap transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98] disabled:opacity-50"
              >
                {weatherLoading ? (
                  <RefreshCw className="h-4 w-4 animate-spin text-[#a1a1a6]" strokeWidth={1.5} />
                ) : (
                  <CloudSun className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
                )}
                Sync race weather
              </button>
            </div>

            {syncedWeather && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[#a1a1a6]">
                  {SOURCE_LABELS[syncedWeather.source]}: {syncedWeather.condition_label}
                </span>
                <span className="font-mono tabular-nums text-[#ededed]">
                  {syncedWeather.temp_f}°F · {syncedWeather.humidity}% RH · {syncedWeather.wind_mph} mph{' '}
                  {syncedWeather.wind_compass}
                </span>
              </div>
            )}
          </div>

          {/* Environmental sliders */}
          <div className="grid grid-cols-1 gap-4 border-t border-[rgba(237,237,237,0.08)] pt-4 sm:grid-cols-2">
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
                  onChangeConditions({ ...conditions, temperature_f: Number(e.target.value) })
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
                  onChangeConditions({ ...conditions, humidity_pct: Number(e.target.value) })
                }
                className="racekit-slider mt-2 w-full"
              />
            </div>
          </div>
        </div>

        {/* Shoe rotation matrix */}
        <div className="space-y-4 rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6 lg:col-span-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-medium text-[#ededed]">Shoe rotation matrix</h2>
              <p className="mt-1 text-xs text-[#85858b]">
                Predicted finish per shoe on {activeCourse.short_name}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddShoeModal(true)}
              className="rk-focus inline-flex shrink-0 items-center gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-3 py-2 text-xs font-medium text-[#ededed] whitespace-nowrap transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98]"
            >
              <Plus className="h-4 w-4 text-[#a1a1a6]" strokeWidth={1.5} />
              <span>Add spike</span>
            </button>
          </div>

          <div role="group" aria-label="Shoe category" className="flex flex-wrap items-center gap-1 rounded-lg bg-[#141415] p-1 text-xs">
            {(
              [
                ['all', 'All'],
                ['track', 'Track spikes'],
                ['xc', 'XC spikes'],
                ['road', 'Road racing'],
                ['trainer', 'Trainers'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={shoeFilter === val}
                onClick={() => setShoeFilter(val)}
                className={`rk-focus rounded-lg px-3 py-1 font-medium whitespace-nowrap transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                  shoeFilter === val
                    ? 'bg-[#232325] text-[#ededed]'
                    : 'text-[#85858b] hover:text-[#ededed]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {(() => {
            const filteredShoes = shoeMatrix.filter((s) => {
              if (shoeFilter === 'all') return true;
              return getShoeCategory(s.shoe_id) === shoeFilter;
            });
            const filteredCustomShoes = customShoes.filter((s) => {
              if (shoeFilter === 'all') return true;
              return s.category === shoeFilter;
            });

            if (filteredShoes.length === 0 && filteredCustomShoes.length === 0) {
              return (
                <p className="rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-4 text-center text-xs text-[#85858b]">
                  No shoes in this category
                </p>
              );
            }

            return (
              <div className="space-y-2">
                {filteredCustomShoes.map((s) => {
                  const selected = s.shoe_id === conditions.shoe_type;
                  const catLabel = SHOE_CATEGORY_LABELS[s.category];

                  return (
                    <div
                      key={s.shoe_id}
                      className={`relative flex w-full items-center justify-between gap-2 rounded-lg border border-[rgba(237,237,237,0.08)] transition-[color,background-color,border-color] duration-150 ease-[var(--ease-rk)] ${
                        selected
                          ? 'bg-[#232325]'
                          : 'bg-[#141415] hover:bg-[#232325]/60'
                      }`}
                    >
                      {selected && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-y-2 left-0 w-[2px] rounded-[4px] bg-[#FF5A36]"
                        />
                      )}
                      <button
                        type="button"
                        aria-pressed={selected}
                        onClick={() =>
                          onChangeConditions({ ...conditions, shoe_type: s.shoe_id as ShoeId })
                        }
                        className="rk-focus flex min-w-0 flex-1 items-center justify-between gap-3 rounded-lg p-3 pl-4 text-left transition-[transform] duration-150 ease-[var(--ease-rk)] active:scale-[0.98]"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-xs font-medium text-[#ededed]">
                              {s.name}
                            </span>
                            <span className="rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-2 py-1 text-xs text-[#a1a1a6]">
                              {catLabel}
                            </span>
                          </div>
                          <div className="mt-1 text-xs text-[#a1a1a6]">Custom</div>
                        </div>
                        <div className="shrink-0 text-right font-mono tabular-nums">
                          <div className="text-sm font-medium text-[#ededed]">{s.weight_g} g</div>
                          <div className="text-xs text-[#a1a1a6]">Baseline</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${s.name}`}
                        onClick={() => handleRemoveCustomShoe(s.shoe_id, s.name)}
                        className="rk-focus mr-2 shrink-0 rounded-lg p-2 text-[#a1a1a6] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[#232325] hover:text-[#ededed] active:scale-[0.98]"
                      >
                        <X className="h-4 w-4" strokeWidth={1.5} />
                      </button>
                    </div>
                  );
                })}
                {filteredShoes.map((s) => {
                  const selected = s.shoe_id === conditions.shoe_type;
                  const cat = getShoeCategory(s.shoe_id);
                  const catLabel = SHOE_CATEGORY_LABELS[cat];

                  const tagDot =
                    s.tag === 'OPTIMAL'
                      ? 'bg-[#4cc38a]'
                      : s.tag === 'SURFACE HAZARD'
                        ? 'bg-[#e5484d]'
                        : s.tag === 'TRAINING HEAVY'
                          ? 'bg-[#d99b38]'
                          : 'bg-[#85858b]';

                  const tagColor =
                    s.tag === 'OPTIMAL'
                      ? 'text-[#4cc38a]'
                      : s.tag === 'SURFACE HAZARD'
                        ? 'text-[#ededed]'
                        : s.tag === 'TRAINING HEAVY'
                          ? 'text-[#d99b38]'
                          : 'text-[#a1a1a6]';

                  return (
                    <button
                      key={s.shoe_id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onChangeConditions({ ...conditions, shoe_type: s.shoe_id })}
                      className={`rk-focus relative flex w-full items-center justify-between gap-3 rounded-lg border border-[rgba(237,237,237,0.08)] p-3 pl-4 text-left transition-[color,background-color,border-color,transform] duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                        selected
                          ? 'bg-[#232325]'
                          : 'bg-[#141415] hover:bg-[#232325]/60'
                      }`}
                    >
                      {selected && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-y-2 left-0 w-[2px] rounded-[4px] bg-[#FF5A36]"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-xs font-medium text-[#ededed]">
                            {s.short_label}
                          </span>
                          <span className="rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-2 py-1 text-xs text-[#a1a1a6]">
                            {catLabel}
                          </span>
                        </div>
                        <div className={`mt-1 flex items-center gap-2 text-xs ${tagColor}`}>
                          <span aria-hidden="true" className={`h-[6px] w-[6px] rounded-full ${tagDot}`} />
                          <span>{SHOE_TAG_LABELS[s.tag]}</span>
                        </div>
                      </div>
                      <div className="shrink-0 text-right font-mono tabular-nums">
                        <div className="text-sm font-medium text-[#ededed]">{s.time_fmt}</div>
                        <div className="text-xs text-[#a1a1a6]">
                          {s.delta_s === 0 ? 'Fastest' : `+${s.delta_s}s vs fastest`}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            );
          })()}
        </div>
      </section>

      {/* Full-width course elevation profile */}
      <section>
        <ElevationProfileChart
          profile={activeCourse.profile}
          courseName={activeCourse.short_name}
          surface={activeCourse.surface}
          elevationGainFt={activeCourse.elevation_gain_ft}
          distanceLabel={selectedDistance}
          distanceMi={selectedDistanceMi}
        />
      </section>

      {/* Race pacing splits table */}
      <section className="rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[rgba(237,237,237,0.08)] pb-4">
          <div>
            <h2 className="text-sm font-medium text-[#ededed]">Race pacing splits and strategy</h2>
            <p className="mt-1 text-xs text-[#85858b]">
              Target pacing grade-adjusted to {activeCourse.short_name} elevation profile
            </p>
          </div>
          <select
            aria-label="Split pacing strategy"
            value={splitStrategy}
            onChange={(e) => setSplitStrategy(e.target.value as SplitStrategy)}
            className="rk-focus rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-3 py-2 text-xs font-medium text-[#ededed]"
          >
            <option value="course_gap">Course grade-adjusted (GAP)</option>
            <option value="negative">Negative split (−2%)</option>
            <option value="even">Even split</option>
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

      {/* Custom race builder modal */}
      {showCustomModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/70 rk-fade-in"
            onClick={() => setShowCustomModal(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="custom-race-modal-title"
            className="rk-rise-in relative z-10 w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6 text-[#ededed] shadow-[0_16px_48px_rgba(0,0,0,0.45)]"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[rgba(237,237,237,0.08)] pb-4">
              <div>
                <h3 id="custom-race-modal-title" className="text-base font-medium text-[#ededed]">
                  Add custom race
                </h3>
                <p className="mt-1 text-xs text-[#85858b]">
                  Define target race name, distance, date, and surface
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                aria-label="Close dialog"
                className="rk-focus shrink-0 rounded-lg p-2 text-[#85858b] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[#232325] hover:text-[#ededed] active:scale-[0.98]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <form onSubmit={handleSaveCustomRace} className="mt-5 space-y-4">
              <div className="space-y-2">
                <label htmlFor="custom-race-name" className="block text-xs font-medium text-[#a1a1a6]">
                  Race name
                </label>
                <input
                  id="custom-race-name"
                  type="text"
                  value={newRaceName}
                  onChange={(e) => setNewRaceName(e.target.value)}
                  placeholder="Run for Pie 5K"
                  className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs text-[#ededed] placeholder-[#85858b]"
                  required
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <label htmlFor="custom-race-dist" className="block text-xs font-medium text-[#a1a1a6]">
                    Distance
                  </label>
                  <select
                    id="custom-race-dist"
                    value={newRaceDist}
                    onChange={(e) => setNewRaceDist(e.target.value)}
                    className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs text-[#ededed]"
                  >
                    <option value="5K">5K (3.1 mi)</option>
                    <option value="10K">10K (6.2 mi)</option>
                    <option value="Half Marathon">Half Marathon (13.1 mi)</option>
                    <option value="1 Mile">1 Mile (1609m)</option>
                    <option value="1600m">1600m</option>
                    <option value="3200m">3200m</option>
                    <option value="800m">800m</option>
                  </select>
                </div>

                <div className="space-y-2">
                  <label htmlFor="custom-race-surface" className="block text-xs font-medium text-[#a1a1a6]">
                    Surface
                  </label>
                  <select
                    id="custom-race-surface"
                    value={newRaceSurface}
                    onChange={(e) => setNewRaceSurface(e.target.value as SurfaceType)}
                    className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs text-[#ededed]"
                  >
                    <option value="road">Road / paved</option>
                    <option value="track">Track (all-weather)</option>
                    <option value="xc">Cross country / grass</option>
                    <option value="trail">Trail / dirt</option>
                    <option value="gravel">Gravel</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <label htmlFor="custom-race-date" className="block text-xs font-medium text-[#a1a1a6]">
                    Race date
                  </label>
                  <input
                    id="custom-race-date"
                    type="date"
                    value={newRaceDate}
                    onChange={(e) => setNewRaceDate(e.target.value)}
                    className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
                    required
                  />
                </div>

                <div className="space-y-2">
                  <label htmlFor="custom-race-time" className="block text-xs font-medium text-[#a1a1a6]">
                    Start time
                  </label>
                  <input
                    id="custom-race-time"
                    type="time"
                    value={newRaceTime}
                    onChange={(e) => setNewRaceTime(e.target.value)}
                    className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <label htmlFor="custom-race-elev" className="block text-xs font-medium text-[#a1a1a6]">
                    Elevation gain (ft)
                  </label>
                  <input
                    id="custom-race-elev"
                    type="number"
                    min="0"
                    max="5000"
                    value={newRaceElev}
                    onChange={(e) => setNewRaceElev(parseInt(e.target.value, 10) || 0)}
                    className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
                  />
                </div>

                <div className="space-y-2">
                  <label htmlFor="custom-race-city" className="block text-xs font-medium text-[#a1a1a6]">
                    Location / city
                  </label>
                  <input
                    id="custom-race-city"
                    type="text"
                    value={newRaceCity}
                    onChange={(e) => setNewRaceCity(e.target.value)}
                    placeholder="Glasgow, DE"
                    className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs text-[#ededed] placeholder-[#85858b]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 border-t border-[rgba(237,237,237,0.08)] pt-4">
                <button
                  type="button"
                  onClick={() => setShowCustomModal(false)}
                  className="rk-focus rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-4 py-2 text-xs font-medium text-[#ededed] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rk-focus rounded-lg bg-[#FF5A36] px-4 py-2 text-xs font-medium text-[#0f0f10] transition-[opacity,transform] duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98]"
                >
                  Save and set as target race
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custom spike / shoe builder modal */}
      {showAddShoeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-black/70 rk-fade-in"
            onClick={() => setShowAddShoeModal(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-shoe-modal-title"
            className="rk-rise-in relative z-10 w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-[rgba(237,237,237,0.08)] bg-[#19191b] p-6 text-[#ededed] shadow-[0_16px_48px_rgba(0,0,0,0.45)]"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[rgba(237,237,237,0.08)] pb-4">
              <div>
                <h3 id="add-shoe-modal-title" className="text-base font-medium text-[#ededed]">
                  Add spike / racing shoe
                </h3>
                <p className="mt-1 text-xs text-[#85858b]">
                  Add personal track spikes, XC spikes, or road racing shoes to the comparison rotation
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddShoeModal(false)}
                aria-label="Close dialog"
                className="rk-focus shrink-0 rounded-lg p-2 text-[#85858b] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[#232325] hover:text-[#ededed] active:scale-[0.98]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const trimmedName = customShoeName.trim();
                if (!trimmedName) return;
                const slug = trimmedName
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, '_')
                  .replace(/^_|_$/g, '');
                const newShoeId = `custom_${slug || 'shoe'}`;
                const weightG = Number.isFinite(customShoeWeight)
                  ? Math.max(80, Math.min(450, Math.round(customShoeWeight)))
                  : 135;
                const nextShoe: CustomShoe = {
                  shoe_id: newShoeId,
                  name: trimmedName,
                  category: customShoeCategory,
                  weight_g: weightG,
                };
                const updated = [nextShoe, ...customShoes.filter((s) => s.shoe_id !== newShoeId)];
                setCustomShoes(updated);
                try {
                  localStorage.setItem('racekit_custom_shoes', JSON.stringify(updated));
                } catch {}
                onChangeConditions({
                  ...conditions,
                  shoe_type: newShoeId as ShoeId,
                });
                onNotify(`Added ${trimmedName} to shoe rotation`, 'success');
                setShowAddShoeModal(false);
                setCustomShoeName('');
              }}
              className="mt-5 space-y-4 text-xs"
            >
              <div className="space-y-2">
                <label htmlFor="custom-shoe-name" className="block text-xs font-medium text-[#a1a1a6]">
                  Shoe / spike model
                </label>
                <input
                  id="custom-shoe-name"
                  type="text"
                  required
                  placeholder="Brooks Wire 8"
                  value={customShoeName}
                  onChange={(e) => setCustomShoeName(e.target.value)}
                  className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs text-[#ededed] placeholder-[#85858b]"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <label htmlFor="custom-shoe-category" className="block text-xs font-medium text-[#a1a1a6]">
                    Category
                  </label>
                  <select
                    id="custom-shoe-category"
                    value={customShoeCategory}
                    onChange={(e) =>
                      setCustomShoeCategory(e.target.value as 'track' | 'xc' | 'road' | 'trainer')
                    }
                    className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 text-xs text-[#ededed]"
                  >
                    <option value="track">Track spike</option>
                    <option value="xc">Cross country spike</option>
                    <option value="road">Road super-shoe / flat</option>
                    <option value="trainer">Daily trainer</option>
                  </select>
                </div>

                <div className="space-y-2">
                  <label htmlFor="custom-shoe-weight" className="block text-xs font-medium text-[#a1a1a6]">
                    Weight (grams)
                  </label>
                  <input
                    id="custom-shoe-weight"
                    type="number"
                    min="80"
                    max="450"
                    value={customShoeWeight}
                    onChange={(e) => setCustomShoeWeight(Number(e.target.value))}
                    className="rk-focus w-full rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#141415] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 border-t border-[rgba(237,237,237,0.08)] pt-4">
                <button
                  type="button"
                  onClick={() => setShowAddShoeModal(false)}
                  className="rk-focus rounded-lg border border-[rgba(237,237,237,0.08)] bg-[#232325] px-4 py-2 text-xs font-medium text-[#ededed] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rk-focus rounded-lg bg-[#FF5A36] px-4 py-2 text-xs font-medium text-[#0f0f10] transition-[opacity,transform] duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98]"
                >
                  Add to rotation
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
