import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  User,
  Watch,
  X,
} from 'lucide-react';
import { PRESET_COURSES } from '../lib/seedData';
import type { Effort } from '../lib/types';
import type { UserProfile } from '../lib/firebaseService';

interface OnboardingModalProps {
  isOpen: boolean;
  onClose: () => void;
  onComplete: (data: {
    user: UserProfile;
    targetRaceName: string;
    targetRaceDist: string;
    weeklyTargetMiles: number;
    initialEffort?: Effort;
  }) => void;
  onOpenGarmlinkSync: () => void;
  currentUser: UserProfile | null;
}

export function OnboardingModal({
  isOpen,
  onClose,
  onComplete,
  onOpenGarmlinkSync,
  currentUser,
}: OnboardingModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Step 1: Athlete Identity
  const [athleteName, setAthleteName] = useState(currentUser?.name || '');
  const [athleteEmail, setAthleteEmail] = useState(currentUser?.email || '');

  // Step 2: Fitness Baseline
  const [baselineType, setBaselineType] = useState<'garmin' | 'manual'>('manual');
  const [manualDistance, setManualDistance] = useState<'5K' | '1600m' | '10K'>('5K');
  const [manualMinutes, setManualMinutes] = useState<number>(19);
  const [manualSeconds, setManualSeconds] = useState<number>(8);

  // Step 3: Target Race Goal
  const [selectedCourseId, setSelectedCourseId] = useState('run_for_pie_glasgow');
  const [weeklyMileage, setWeeklyMileage] = useState<number>(30);

  useEffect(() => {
    if (!isOpen) return;
    setAthleteName(currentUser?.name || '');
    setAthleteEmail(currentUser?.email || '');
  }, [isOpen, currentUser?.name, currentUser?.email]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleNext = () => {
    if (step === 1) {
      setStep(2);
    } else if (step === 2) {
      setStep(3);
    } else {
      const course = PRESET_COURSES.find((c) => c.course_id === selectedCourseId) || PRESET_COURSES[0];

      let initialEffort: Effort | undefined;
      if (baselineType === 'manual') {
        const totalSec = manualMinutes * 60 + manualSeconds;
        const distM = manualDistance === '5K' ? 5000 : manualDistance === '1600m' ? 1600 : 10000;
        initialEffort = {
          id: `onboarding-pr-${Date.now()}`,
          distance_m: distM,
          time_s: totalSec,
          date: new Date().toISOString().split('T')[0],
          label: `${manualDistance} (Benchmark)`,
          source: 'manual_onboarding',
        };
      }

      const activeUser: UserProfile = currentUser || {
        id: `guest-${Date.now().toString(36)}`,
        email: athleteEmail.trim(),
        name: athleteName.trim() || 'Athlete',
        is_demo: !currentUser,
        weekly_target_miles: weeklyMileage,
        longest_run_miles: Math.round(weeklyMileage * 0.35),
        created_at: new Date().toISOString(),
      };

      onComplete({
        user: activeUser,
        targetRaceName: course.name,
        targetRaceDist: course.distance_label,
        weeklyTargetMiles: weeklyMileage,
        initialEffort,
      });
      onClose();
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
        className="relative z-10 w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-white/[0.11] bg-[#18202E] p-6 text-[#F8FAFC] shadow-[0_16px_48px_rgba(0,0,0,0.45)] rk-rise-in"
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
      >
        <div className="mb-6 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
              <span className="font-mono tabular-nums text-[#CBD5E1]">Step {step} of 3</span>
              <span aria-hidden="true">·</span>
              <span>
                {step === 1 && 'Profile'}
                {step === 2 && 'Fitness baseline'}
                {step === 3 && 'Target race'}
              </span>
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
          <div
            className="flex gap-2"
            role="progressbar"
            aria-valuenow={step}
            aria-valuemin={1}
            aria-valuemax={3}
            aria-label="Onboarding progress"
          >
            <div
              className={`h-1 flex-1 rounded-[4px] transition-colors duration-150 ease-[var(--ease-rk)] ${
                step >= 1 ? 'bg-[#1A9FFF]' : 'bg-white/[0.08]'
              }`}
            />
            <div
              className={`h-1 flex-1 rounded-[4px] transition-colors duration-150 ease-[var(--ease-rk)] ${
                step >= 2 ? 'bg-[#1A9FFF]' : 'bg-white/[0.08]'
              }`}
            />
            <div
              className={`h-1 flex-1 rounded-[4px] transition-colors duration-150 ease-[var(--ease-rk)] ${
                step >= 3 ? 'bg-[#1A9FFF]' : 'bg-white/[0.08]'
              }`}
            />
          </div>
        </div>

        {step === 1 && (
          <div className="space-y-4">
            <div className="space-y-1">
              <h2 id="onboarding-title" className="text-lg font-medium text-[#F8FAFC]">
                Set up your training profile
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Calibrate Critical Speed, Daniels VDOT, and course-aware splits
              </p>
            </div>

            <div className="space-y-3 pt-1">
              <div>
                <label htmlFor="onboarding-name" className="block text-xs font-medium text-[#CBD5E1] mb-1">
                  What should the coach call you?
                </label>
                <div className="relative">
                  <User
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#94A3B8]"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <input
                    id="onboarding-name"
                    type="text"
                    value={athleteName}
                    onChange={(e) => setAthleteName(e.target.value)}
                    placeholder="Alex"
                    className="w-full h-10 rounded-lg border border-white/[0.11] bg-[#222C3D] pl-9 pr-3 text-xs text-[#F8FAFC] placeholder-[#CBD5E1] focus:border-[#1A9FFF] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="onboarding-email" className="block text-xs font-medium text-[#CBD5E1] mb-1">
                  Email (optional for sample mode)
                </label>
                <input
                  id="onboarding-email"
                  type="email"
                  value={athleteEmail}
                  onChange={(e) => setAthleteEmail(e.target.value)}
                  placeholder="runner@example.com"
                  className="w-full h-10 rounded-lg border border-white/[0.11] bg-[#222C3D] px-3 text-xs text-[#F8FAFC] placeholder-[#CBD5E1] focus:border-[#1A9FFF] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus"
                />
              </div>

              <div className="rounded-xl border border-white/[0.11] bg-[#222C3D] p-4 space-y-2 text-xs">
                <div className="flex items-center gap-2 text-[#F8FAFC]">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[#CBD5E1]" strokeWidth={1.5} aria-hidden="true" />
                  <span>Separate saved profile</span>
                </div>
                <div className="flex items-center gap-2 text-[#F8FAFC]">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[#CBD5E1]" strokeWidth={1.5} aria-hidden="true" />
                  <span>Race predictions and pacing zones</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className="space-y-1">
              <h2 id="onboarding-title" className="text-lg font-medium text-[#F8FAFC]">
                Establish your fitness baseline
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Calibrates Critical Speed, Daniels VDOT, and pace zones
              </p>
            </div>

            <div
              className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1"
              role="group"
              aria-label="Fitness baseline method"
            >
              <button
                type="button"
                aria-pressed={baselineType === 'manual'}
                onClick={() => setBaselineType('manual')}
                className={`rounded-xl border p-4 text-left transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer ${
                  baselineType === 'manual'
                    ? 'border-[#1A9FFF] bg-[#1A9FFF]/10'
                    : 'border-white/[0.11] bg-[#222C3D] hover:bg-white/[0.06]'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <Activity
                    className={`h-4 w-4 ${baselineType === 'manual' ? 'text-[#F8FAFC]' : 'text-[#CBD5E1]'}`}
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  {baselineType === 'manual' && (
                    <CheckCircle2 className="h-4 w-4 text-[#F8FAFC]" strokeWidth={1.5} aria-hidden="true" />
                  )}
                </div>
                <div className="text-xs font-medium text-[#F8FAFC]">Recent race time</div>
                <div className="text-xs text-[#CBD5E1] mt-1">Enter a recent 5K, mile, or 10K effort</div>
              </button>

              <button
                type="button"
                aria-pressed={baselineType === 'garmin'}
                onClick={() => {
                  setBaselineType('garmin');
                  onOpenGarmlinkSync();
                }}
                className={`rounded-xl border p-4 text-left transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer ${
                  baselineType === 'garmin'
                    ? 'border-[#1A9FFF] bg-[#1A9FFF]/10'
                    : 'border-white/[0.11] bg-[#222C3D] hover:bg-white/[0.06]'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <Watch
                    className={`h-4 w-4 ${baselineType === 'garmin' ? 'text-[#F8FAFC]' : 'text-[#CBD5E1]'}`}
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  {baselineType === 'garmin' && (
                    <CheckCircle2 className="h-4 w-4 text-[#F8FAFC]" strokeWidth={1.5} aria-hidden="true" />
                  )}
                </div>
                <div className="text-xs font-medium text-[#F8FAFC]">Connect Garmin</div>
                <div className="text-xs text-[#CBD5E1] mt-1">Sync activities and metrics via Garmlink</div>
              </button>
            </div>

            {baselineType === 'manual' && (
              <div className="rounded-xl border border-white/[0.11] bg-[#222C3D] p-4 space-y-3">
                <div className="flex gap-2" role="group" aria-label="Race distance">
                  {(['1600m', '5K', '10K'] as const).map((dist) => (
                    <button
                      key={dist}
                      type="button"
                      aria-pressed={manualDistance === dist}
                      onClick={() => setManualDistance(dist)}
                      className={`flex-1 h-9 rounded-md text-xs font-medium transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer ${
                        manualDistance === dist
                          ? 'bg-[#1A9FFF] text-[#0B0F17]'
                          : 'bg-[#18202E] text-[#CBD5E1] hover:text-[#F8FAFC]'
                      }`}
                    >
                      {dist}
                    </button>
                  ))}
                </div>

                <div className="flex items-end gap-3">
                  <div className="flex-1">
                    <label htmlFor="onboarding-minutes" className="block text-xs font-medium text-[#CBD5E1] mb-1">
                      Minutes
                    </label>
                    <input
                      id="onboarding-minutes"
                      type="number"
                      min={3}
                      max={90}
                      value={manualMinutes}
                      onChange={(e) => setManualMinutes(Math.max(0, parseInt(e.target.value) || 0))}
                      className="w-full h-10 rounded-md border border-white/[0.11] bg-[#111621] px-3 font-mono tabular-nums text-center text-sm font-medium text-[#F8FAFC] focus:border-[#1A9FFF] rk-focus"
                    />
                  </div>
                  <span className="h-10 flex items-center font-mono text-base text-[#CBD5E1]" aria-hidden="true">
                    :
                  </span>
                  <div className="flex-1">
                    <label htmlFor="onboarding-seconds" className="block text-xs font-medium text-[#CBD5E1] mb-1">
                      Seconds
                    </label>
                    <input
                      id="onboarding-seconds"
                      type="number"
                      min={0}
                      max={59}
                      value={manualSeconds}
                      onChange={(e) => setManualSeconds(Math.max(0, Math.min(59, parseInt(e.target.value) || 0)))}
                      className="w-full h-10 rounded-md border border-white/[0.11] bg-[#111621] px-3 font-mono tabular-nums text-center text-sm font-medium text-[#F8FAFC] focus:border-[#1A9FFF] rk-focus"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <div className="space-y-1">
              <h2 id="onboarding-title" className="text-lg font-medium text-[#F8FAFC]">
                Select your goal race and volume
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Pins race day and calibrates pre-race taper workouts
              </p>
            </div>

            <div className="space-y-4 pt-1">
              <div>
                <label htmlFor="onboarding-course" className="block text-xs font-medium text-[#CBD5E1] mb-1">
                  Target race course
                </label>
                <select
                  id="onboarding-course"
                  value={selectedCourseId}
                  onChange={(e) => setSelectedCourseId(e.target.value)}
                  className="w-full h-10 rounded-lg border border-white/[0.11] bg-[#222C3D] px-3 text-xs text-[#F8FAFC] focus:border-[#1A9FFF] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus"
                >
                  {PRESET_COURSES.map((c) => (
                    <option key={c.course_id} value={c.course_id} className="bg-[#18202E] text-[#F8FAFC]">
                      {c.name} ({c.distance_label})
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="onboarding-weekly-mileage" className="font-medium text-[#CBD5E1]">
                    Weekly training target
                  </label>
                  <span className="font-mono tabular-nums font-medium text-[#F8FAFC]">
                    {weeklyMileage} mpw
                  </span>
                </div>
                <input
                  id="onboarding-weekly-mileage"
                  type="range"
                  min={15}
                  max={70}
                  step={5}
                  value={weeklyMileage}
                  onChange={(e) => setWeeklyMileage(parseInt(e.target.value))}
                  className="racekit-slider w-full cursor-pointer rounded-lg rk-focus"
                />
                <div className="flex justify-between text-xs font-mono tabular-nums text-[#94A3B8]">
                  <span>15 mpw</span>
                  <span>43 mpw</span>
                  <span>70 mpw</span>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="mt-6 flex items-center justify-between gap-3 pt-4 border-t border-white/[0.11]">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              className="h-10 rounded-lg border border-white/[0.11] bg-[#222C3D] px-4 text-xs font-medium text-[#F8FAFC] hover:bg-white/[0.08] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
            >
              Back
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-lg px-3 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
            >
              Skip for now
            </button>
          )}

          <button
            type="button"
            onClick={handleNext}
            className="h-10 inline-flex items-center gap-2 rounded-lg bg-[#1A9FFF] px-4 text-xs font-medium text-[#0B0F17] hover:bg-[#1A9FFF]/90 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
          >
            <span>{step === 3 ? 'Finish setup' : 'Continue'}</span>
            <ArrowRight className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}
