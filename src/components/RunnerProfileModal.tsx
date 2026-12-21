import React, { useEffect, useMemo, useState } from 'react';
import {
  Lock,
  Unlock,
  User,
  X,
} from 'lucide-react';
import { PredictionEngine } from '../lib/predictionEngine';
import type { Effort, RunnerProfile, TrainingFocusId } from '../lib/types';

interface RunnerProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  profile: RunnerProfile;
  efforts?: Effort[];
  onSaveProfile: (updated: RunnerProfile, passcode?: string) => Promise<boolean> | boolean | void;
  isOwnerUnlocked: boolean;
  onToggleOwnerLock: (passcode: string) => Promise<boolean> | boolean;
  /** Display name of the signed-in user (prefills Athlete Name instead of "Guest Runner") */
  signedInName?: string | null;
}

const MI_TO_KM = 1.609344;

const BENCHMARK_PRESETS = [
  { label: '5K', distM: 5000, defaultMin: 22, defaultSec: 30 },
  { label: '1 Mile', distM: 1609.344, defaultMin: 6, defaultSec: 15 },
  { label: '1600m', distM: 1600, defaultMin: 6, defaultSec: 10 },
  { label: '3200m', distM: 3200, defaultMin: 13, defaultSec: 30 },
  { label: '10K', distM: 10000, defaultMin: 47, defaultSec: 0 },
  { label: 'Half Marathon', distM: 21097.5, defaultMin: 105, defaultSec: 0 },
];

const FOCUS_OPTIONS: Array<{ id: TrainingFocusId; title: string; desc: string }> = [
  { id: 'track_mid', title: 'Track mid-distance', desc: '800m / 1600m / mile speed and aerobic balance' },
  { id: 'track_long', title: 'Track long-distance', desc: '3200m / 5K track endurance and sustained tempo' },
  { id: 'xc', title: 'Cross country', desc: '5K / 8K terrain resilience and anaerobic tolerance' },
  { id: 'half_marathon', title: 'Half marathon', desc: 'Threshold cruise intervals and long aerobic runs' },
  { id: 'base_building', title: 'Base building', desc: 'Low-aerobic Zone 2 endurance capacity' },
];

export function RunnerProfileModal({
  isOpen,
  onClose,
  profile,
  efforts = [],
  onSaveProfile,
  isOwnerUnlocked,
  onToggleOwnerLock,
  signedInName,
}: RunnerProfileModalProps) {
  const isPlaceholderName = !profile.name || profile.name === 'Guest Runner' || profile.name === 'Runner';
  const [name, setName] = useState(
    isPlaceholderName && signedInName ? signedInName : profile.name || 'Runner'
  );
  const [units, setUnits] = useState<'mi' | 'km'>(profile.units || 'mi');
  const [selectedPresetLabel, setSelectedPresetLabel] = useState<string>(
    profile.benchmark_label || '5K'
  );

  const initialTimeS = profile.benchmark_time_s || 1350;
  const [min, setMin] = useState(Math.floor(initialTimeS / 60));
  const [sec, setSec] = useState(() => Number((initialTimeS % 60).toFixed(2)));

  // Cache user-adjusted or distance-specific times during session
  const [customTimes, setCustomTimes] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    if (profile.benchmark_label && profile.benchmark_time_s) {
      initial[profile.benchmark_label] = profile.benchmark_time_s;
    }
    return initial;
  });

  const [weeklyMiles, setWeeklyMiles] = useState(profile.weekly_miles || 25);
  const [primaryFocus, setPrimaryFocus] = useState<TrainingFocusId>(profile.primary_focus || 'track_mid');

  // Passcode state
  const [passcode, setPasscode] = useState('');
  const [passcodeError, setPasscodeError] = useState('');
  const [showPasscodeField, setShowPasscodeField] = useState(false);
  const [saving, setSaving] = useState(false);

  // Reset all fields when modal opens or saved profile changes
  useEffect(() => {
    if (!isOpen) return;
    const nextIsPlaceholder =
      !profile.name || profile.name === 'Guest Runner' || profile.name === 'Runner';
    setName(nextIsPlaceholder && signedInName ? signedInName : profile.name || 'Runner');
    setUnits(profile.units || 'mi');
    const bTime = profile.benchmark_time_s || 1350;
    const bLabel = profile.benchmark_label || '5K';
    setSelectedPresetLabel(bLabel);
    setMin(Math.floor(bTime / 60));
    setSec(Number((bTime % 60).toFixed(2)));
    setCustomTimes(
      profile.benchmark_label && profile.benchmark_time_s
        ? { [profile.benchmark_label]: profile.benchmark_time_s }
        : {}
    );
    setWeeklyMiles(profile.weekly_miles || 25);
    setPrimaryFocus(profile.primary_focus || 'track_mid');
    setPasscode('');
    setPasscodeError('');
    setShowPasscodeField(false);
    setSaving(false);
  }, [
    isOpen,
    profile.name,
    profile.units,
    profile.benchmark_time_s,
    profile.benchmark_label,
    profile.weekly_miles,
    profile.primary_focus,
    signedInName,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Compute distance for currently selected preset
  const currentDistM = useMemo(() => {
    const preset = BENCHMARK_PRESETS.find((p) => p.label === selectedPresetLabel);
    return preset ? preset.distM : 5000;
  }, [selectedPresetLabel]);

  // Total seconds
  const totalSeconds = useMemo(() => {
    return Math.max(1, min * 60 + sec);
  }, [min, sec]);

  // Live VDOT and Paces computation
  const liveFitness = useMemo(() => {
    const dummyEffort: Effort = {
      id: 'benchmark-effort',
      distance_m: currentDistM,
      time_s: totalSeconds,
      date: new Date().toISOString().split('T')[0],
      source: 'benchmark',
      label: selectedPresetLabel,
    };
    try {
      const engine = new PredictionEngine([dummyEffort], null, {
        longest_run_miles: Math.round(weeklyMiles * 0.35),
        avg_weekly_miles: weeklyMiles,
      });
      const zones = engine.getTrainingZones();
      const vdot = engine.effectiveVdot;
      return {
        vdot: typeof vdot === 'number' && Number.isFinite(vdot) ? Number(vdot.toFixed(1)) : null,
        easyPace: zones.easy.label,
        thresholdPace: zones.threshold.label,
        intervalPace: zones.interval.label,
      };
    } catch {
      return {
        vdot: null,
        easyPace: '8:00–8:40/mi',
        thresholdPace: '6:40–6:55/mi',
        intervalPace: '6:05–6:20/mi',
      };
    }
  }, [currentDistM, totalSeconds, selectedPresetLabel, weeklyMiles]);

  if (!isOpen) return null;

  const formatVolume = (miles: number) =>
    units === 'km' ? `${Math.round(miles * MI_TO_KM)} km` : `${miles} mi`;

  const handleMinChange = (val: number) => {
    const m = Math.max(0, val);
    setMin(m);
    setCustomTimes((prev) => ({
      ...prev,
      [selectedPresetLabel]: m * 60 + sec,
    }));
  };

  const handleSecChange = (val: number) => {
    const clamped = Math.min(59.99, Math.max(0, Number.isFinite(val) ? val : 0));
    const s = Number(clamped.toFixed(2));
    setSec(s);
    setCustomTimes((prev) => ({
      ...prev,
      [selectedPresetLabel]: min * 60 + s,
    }));
  };

  const handleSelectPreset = (p: (typeof BENCHMARK_PRESETS)[0]) => {
    // 1. If previously entered or saved in customTimes for this session:
    let targetSeconds = customTimes[p.label];

    // 2. If it matches the profile's saved benchmark:
    if (!targetSeconds && profile.benchmark_label === p.label && profile.benchmark_time_s) {
      targetSeconds = profile.benchmark_time_s;
    }

    // 3. Look up existing saved PR in efforts for this distance:
    if (!targetSeconds && efforts && efforts.length > 0) {
      const matchingEfforts = efforts.filter((e) => {
        if (e.label && e.label.toLowerCase() === p.label.toLowerCase()) return true;
        if (p.distM && Math.abs(e.distance_m - p.distM) < 25) return true;
        return false;
      });
      if (matchingEfforts.length > 0) {
        const best = Math.min(...matchingEfforts.map((e) => e.time_s));
        if (best > 0) {
          targetSeconds = best;
        }
      }
    }

    // 4. Derive sensible time from the runner's current PR/VDOT/prediction state for that exact distance:
    if (!targetSeconds) {
      try {
        const dummyEffort: Effort = {
          id: 'benchmark-effort',
          distance_m: currentDistM,
          time_s: totalSeconds,
          date: new Date().toISOString().split('T')[0],
          source: 'benchmark',
          label: selectedPresetLabel,
        };
        const allEfforts = [dummyEffort, ...(efforts ?? [])];
        const engine = new PredictionEngine(allEfforts, null, {
          longest_run_miles: Math.round(weeklyMiles * 0.35),
          avg_weekly_miles: weeklyMiles,
        });
        const pred = engine.predictBase(p.distM, p.label);
        if (pred && pred.time_s > 0) {
          targetSeconds = Math.round(pred.time_s);
        }
      } catch {
        // Fall through
      }
    }

    // 5. Fallback only if no runner PR/VDOT data is available:
    if (!targetSeconds || targetSeconds <= 0) {
      targetSeconds = p.defaultMin * 60 + p.defaultSec;
    }

    const s = Math.round(targetSeconds);
    const m = Math.floor(s / 60);
    const remSec = s % 60;

    setSelectedPresetLabel(p.label);
    setMin(m);
    setSec(remSec);
    setCustomTimes((prev) => ({
      ...prev,
      [p.label]: s,
    }));
  };

  const handleUnlockPasscode = async () => {
    setPasscodeError('');
    try {
      const success = await onToggleOwnerLock(passcode.trim());
      if (!success) {
        setPasscodeError('Invalid owner passcode');
      } else {
        setPasscode('');
        setShowPasscodeField(false);
      }
    } catch (err) {
      setPasscodeError(
        err instanceof Error && err.message ? err.message : 'Unable to verify owner passcode'
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setPasscodeError('');
    const trimmedPasscode = passcode.trim();
    const wholeSec = Math.floor(sec);
    const frac = Number((sec - wholeSec).toFixed(2));
    const secFmt =
      frac > 0
        ? `${wholeSec.toString().padStart(2, '0')}${frac.toFixed(2).replace(/^0/, '').replace(/0+$/, '')}`
        : wholeSec.toString().padStart(2, '0');
    const timeFmt = `${min}:${secFmt}`;
    const updated: RunnerProfile = {
      name: name.trim() || 'Runner',
      units,
      benchmark_dist_m: currentDistM,
      benchmark_label: selectedPresetLabel,
      benchmark_time_s: totalSeconds,
      benchmark_time_fmt: timeFmt,
      vdot: liveFitness.vdot ?? profile.vdot ?? 0,
      weekly_miles: weeklyMiles,
      primary_focus: primaryFocus,
      is_owner: isOwnerUnlocked,
      onboarded: true,
    };

    setSaving(true);
    try {
      const result = await onSaveProfile(
        updated,
        !isOwnerUnlocked && trimmedPasscode ? trimmedPasscode : undefined
      );
      if (result === false) {
        setShowPasscodeField(true);
        setPasscodeError('Invalid owner passcode');
        return;
      }
      setPasscode('');
      setShowPasscodeField(false);
      setPasscodeError('');
      onClose();
    } catch {
      setPasscodeError('Could not save profile');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-black/70 rk-fade-in"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className="relative z-10 w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-white/[0.11] bg-[#18202E] p-6 text-[#F8FAFC] shadow-[0_16px_48px_rgba(0,0,0,0.45)] rk-rise-in"
        role="dialog"
        aria-modal="true"
        aria-labelledby="runner-profile-title"
      >
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/[0.11]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.11] bg-[#222C3D] text-[#F8FAFC]">
              <User className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 id="runner-profile-title" className="text-lg font-medium text-[#F8FAFC]">
                Runner profile and fitness
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Personalized paces, Daniels VDOT, and profile preferences
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-[#222C3D] hover:text-[#F8FAFC] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
            aria-label="Close"
          >
            <X className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-4 items-start">
            <div className="space-y-1">
              <label htmlFor="runner-name" className="block text-xs font-medium text-[#CBD5E1]">
                Athlete name
              </label>
              <input
                id="runner-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Alex"
                className="w-full h-10 rounded-lg border border-white/[0.11] bg-[#222C3D] px-3 text-sm font-medium text-[#F8FAFC] placeholder-[#CBD5E1] focus:border-[#1A9FFF] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus"
                required
              />
            </div>

            <div className="space-y-1">
              <span id="runner-units-label" className="block text-xs font-medium text-[#CBD5E1]">
                Units
              </span>
              <div
                className="flex h-10 rounded-xl border border-white/[0.11] bg-[#222C3D] p-1 gap-1"
                role="group"
                aria-labelledby="runner-units-label"
              >
                <button
                  type="button"
                  onClick={() => setUnits('mi')}
                  aria-pressed={units === 'mi'}
                  className={`flex-1 h-8 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer ${
                    units === 'mi'
                      ? 'bg-[#1A9FFF] text-[#0B0F17]'
                      : 'text-[#CBD5E1] hover:text-[#F8FAFC]'
                  }`}
                >
                  Miles
                </button>
                <button
                  type="button"
                  onClick={() => setUnits('km')}
                  aria-pressed={units === 'km'}
                  className={`flex-1 h-8 whitespace-nowrap rounded-lg px-3 text-xs font-medium transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer ${
                    units === 'km'
                      ? 'bg-[#1A9FFF] text-[#0B0F17]'
                      : 'text-[#CBD5E1] hover:text-[#F8FAFC]'
                  }`}
                >
                  Kilometers
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span id="runner-benchmark-label" className="text-xs font-medium text-[#CBD5E1]">
                Recent benchmark performance
              </span>
              <span className="text-xs text-[#94A3B8]">Calculates VDOT and zones</span>
            </div>

            <div
              className="grid grid-cols-2 sm:grid-cols-3 gap-2"
              role="group"
              aria-labelledby="runner-benchmark-label"
            >
              {BENCHMARK_PRESETS.map((p) => {
                const active = selectedPresetLabel === p.label;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => handleSelectPreset(p)}
                    aria-pressed={active}
                    className={`h-9 rounded-lg border px-2 text-center text-xs font-medium whitespace-nowrap transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer ${
                      active
                        ? 'border-[#1A9FFF] bg-[#1A9FFF]/10 text-[#1A9FFF]'
                        : 'border-white/[0.11] bg-[#222C3D] text-[#CBD5E1] hover:text-[#F8FAFC]'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/[0.11] bg-[#222C3D] p-3">
              <div className="flex items-center gap-2">
                <label htmlFor="runner-benchmark-min" className="text-xs font-medium text-[#CBD5E1]">
                  Time
                </label>
                <div className="flex items-center gap-2 font-mono tabular-nums">
                  <input
                    id="runner-benchmark-min"
                    type="number"
                    min="1"
                    max="300"
                    value={min}
                    onChange={(e) => handleMinChange(parseInt(e.target.value) || 0)}
                    aria-label="Benchmark minutes"
                    className="w-16 h-9 rounded-md border border-white/[0.11] bg-[#111621] px-2 text-center text-sm font-medium text-[#F8FAFC] focus:border-[#1A9FFF] rk-focus"
                  />
                  <span className="text-[#CBD5E1]" aria-hidden="true">:</span>
                  <input
                    id="runner-benchmark-sec"
                    type="number"
                    min="0"
                    max="59.99"
                    step="0.01"
                    value={Number.isInteger(sec) ? sec.toString().padStart(2, '0') : sec.toString()}
                    onChange={(e) => handleSecChange(parseFloat(e.target.value) || 0)}
                    aria-label="Benchmark seconds"
                    className="w-16 h-9 rounded-md border border-white/[0.11] bg-[#111621] px-2 text-center text-sm font-medium text-[#F8FAFC] focus:border-[#1A9FFF] rk-focus"
                  />
                </div>
                <span className="text-xs font-mono text-[#CBD5E1]">mm:ss</span>
              </div>

              <div className="flex h-9 items-center rounded-md border border-white/[0.11] bg-[#18202E] px-3">
                <span className="text-xs font-mono tabular-nums font-medium text-[#1A9FFF]">
                  VDOT {liveFitness.vdot !== null ? liveFitness.vdot.toFixed(1) : '—'}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-white/[0.11] bg-[#222C3D] p-3 text-xs">
              <div>
                <div className="text-xs text-[#CBD5E1]">Easy (Zone 2)</div>
                <div className="mt-1 font-mono tabular-nums font-medium text-[#22C55E]">
                  {liveFitness.easyPace}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#CBD5E1]">Threshold</div>
                <div className="mt-1 font-mono tabular-nums font-medium text-[#F59E0B]">
                  {liveFitness.thresholdPace}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#CBD5E1]">Interval (VO2)</div>
                <div className="mt-1 flex items-center gap-1.5 font-mono tabular-nums font-medium text-[#F8FAFC]">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#EF4444]" aria-hidden="true" />
                  <span>{liveFitness.intervalPace}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <label htmlFor="runner-weekly-target" className="font-medium text-[#CBD5E1]">
                  Weekly target
                </label>
                <span className="font-mono tabular-nums font-medium text-[#F8FAFC]">
                  {formatVolume(weeklyMiles)} / week
                </span>
              </div>
              <input
                id="runner-weekly-target"
                type="range"
                min="10"
                max="80"
                step="5"
                value={weeklyMiles}
                onChange={(e) => setWeeklyMiles(parseInt(e.target.value) || 25)}
                className="racekit-slider w-full cursor-pointer rounded-lg rk-focus"
              />
              <div className="flex justify-between text-xs font-mono tabular-nums text-[#94A3B8]">
                <span>{formatVolume(10)}</span>
                <span>{formatVolume(45)}</span>
                <span>{formatVolume(80)}</span>
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="runner-primary-focus" className="block text-xs font-medium text-[#CBD5E1]">
                Primary focus
              </label>
              <select
                id="runner-primary-focus"
                value={primaryFocus}
                onChange={(e) => setPrimaryFocus(e.target.value as TrainingFocusId)}
                className="w-full h-10 rounded-lg border border-white/[0.11] bg-[#222C3D] px-3 text-xs font-medium text-[#F8FAFC] focus:border-[#1A9FFF] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus"
              >
                {FOCUS_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id} className="bg-[#18202E] text-[#F8FAFC]">
                    {opt.title}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-white/[0.11] bg-[#222C3D] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0">
                {isOwnerUnlocked ? (
                  <Unlock className="h-4 w-4 shrink-0 text-[#CBD5E1] mt-1" strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <Lock className="h-4 w-4 shrink-0 text-[#94A3B8] mt-1" strokeWidth={1.5} aria-hidden="true" />
                )}
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-medium text-[#F8FAFC]">
                    <span>{isOwnerUnlocked ? 'Owner mode active' : 'Guest mode'}</span>
                    <span
                      className={`rounded-md px-2 py-1 text-xs font-medium ${
                        isOwnerUnlocked
                          ? 'bg-[#22C55E]/10 text-[#22C55E]'
                          : 'bg-[#18202E] text-[#CBD5E1]'
                      }`}
                    >
                      {isOwnerUnlocked ? 'Garmin synced' : 'Clean slate'}
                    </span>
                  </div>
                  <p className="text-xs text-[#CBD5E1]">
                    {isOwnerUnlocked
                      ? 'Connected to synced Garmin activities and recovery metrics'
                      : 'Uses custom paces and separate profile settings'}
                  </p>
                </div>
              </div>

              {!isOwnerUnlocked && !showPasscodeField && (
                <button
                  type="button"
                  onClick={() => setShowPasscodeField(true)}
                  className="h-9 shrink-0 rounded-md border border-white/[0.11] bg-[#18202E] px-3 text-xs font-medium text-[#CBD5E1] hover:text-[#F8FAFC] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
                >
                  Owner passcode
                </button>
              )}
            </div>

            {showPasscodeField && !isOwnerUnlocked && (
              <div className="pt-3 border-t border-white/[0.11] flex flex-wrap items-center gap-2">
                <label htmlFor="runner-owner-passcode" className="sr-only">
                  Owner passcode
                </label>
                <input
                  id="runner-owner-passcode"
                  type="password"
                  value={passcode}
                  onChange={(e) => {
                    setPasscode(e.target.value);
                    if (passcodeError) setPasscodeError('');
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      void handleUnlockPasscode();
                    }
                  }}
                  placeholder="Enter owner passcode"
                  className="flex-1 min-w-[160px] h-9 rounded-md border border-white/[0.11] bg-[#111621] px-3 text-xs font-mono text-[#F8FAFC] placeholder-[#94A3B8] focus:border-[#1A9FFF] rk-focus"
                />
                <button
                  type="button"
                  onClick={() => void handleUnlockPasscode()}
                  className="h-9 rounded-md bg-[#1A9FFF] px-3 text-xs font-medium text-[#0B0F17] hover:bg-[#1A9FFF]/90 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
                >
                  Unlock
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPasscodeField(false);
                    setPasscode('');
                    setPasscodeError('');
                  }}
                  className="h-9 rounded-md px-3 text-xs font-medium text-[#CBD5E1] hover:text-[#F8FAFC] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            )}

            {passcodeError && (
              <div
                className="flex items-center gap-2 rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs font-medium text-[#F8FAFC]"
                role="alert"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#EF4444]" aria-hidden="true" />
                <span>{passcodeError}</span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-white/[0.11]">
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-lg border border-white/[0.11] bg-[#222C3D] px-4 text-xs font-medium text-[#F8FAFC] hover:bg-white/[0.08] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="h-10 rounded-lg bg-[#1A9FFF] px-4 text-xs font-medium text-[#0B0F17] hover:bg-[#1A9FFF]/90 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] disabled:opacity-60 rk-focus cursor-pointer"
            >
              {saving ? 'Saving…' : profile.onboarded ? 'Save changes' : 'Finish setup'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
