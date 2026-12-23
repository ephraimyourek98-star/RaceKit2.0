import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  Dumbbell,
  Gauge,
  Menu,
  RefreshCw,
  ClipboardList,
  Watch,
  X,
} from 'lucide-react';
import { AiCoachView } from './components/AiCoachView';
import { AuthModal } from './components/AuthModal';
import { GarminDirectModal } from './components/GarminDirectModal';
import { RacePredictorView } from './components/RacePredictorView';
import { SoloPracticeView } from './components/SoloPracticeView';
import { StrengthDayView } from './components/StrengthDayView';
import { WatchSyncView } from './components/WatchSyncView';
import { PredictionEngine } from './lib/predictionEngine';
import {
  getCurrentUser,
  getSupabaseAccessToken,
  signOutUser,
  type UserProfile,
  loadUserWorkouts,
  saveUserWorkouts,
  loadUserTargetRace,
  saveUserTargetRace,
  loadUserPRs,
  saveUserPRs,
  loadUserTelemetry,
  saveUserTelemetry,
  loadUserGarminSealedKey,
  saveUserGarminSealedKey,
} from './lib/firebaseService';
import {
  DEFAULT_GARMLINK_ACTIVITIES,
  DEFAULT_GARMLINK_HEALTH,
  PRESET_COURSES,
  VERIFIED_PR_EFFORTS,
} from './lib/seedData';
import {
  DAYS_OF_WEEK,
  TRAINING_FOCUS_LABELS,
  enforceRecoveryGate,
  filterRemainingSchedule,
  finalizePlanSchedule,
  generateTrainingPlan,
  getTodayDayName,
  normalizeDayName,
  parseDayTargetedPrompt,
  slicePlanToRemainingDays,
} from './lib/trainingPlans';
import {
  compute4WeekRunningVolume,
  type ExerciseHistorySummary,
  type StrengthActivitySummary,
} from './lib/watchData';
import type {
  CoachMessage,
  DailyWorkout,
  Effort,
  GarmlinkSyncMeta,
  HealthSnapshot,
  RunnerProfile,
  TrainingFocusId,
  TrainingPlan,
  WatchActivity,
  WorkoutType,
} from './lib/types';
import type { GarmlinkGearItem, GarmlinkHistoryDay } from './lib/watchData';

type ActiveTab = 'watch' | 'practice' | 'strength' | 'predictor' | 'coach';

interface ToastItem {
  id: string;
  message: string;
  tone: 'info' | 'success' | 'error';
}

const STORAGE_KEY = 'racekit_state_v7';
const HEALTH_HISTORY_KEY = 'racekit_garmlink_health_history_v1';

function getDefaultRaceDate(): string {
  // Run for Pie 5K takes place on Thanksgiving Day: Thursday, Nov 26, 2026
  return '2026-11-26';
}

function loadPersistedState() {
  try {
    let raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      raw = localStorage.getItem('racekit_state_v6');
    }
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<{
      health: HealthSnapshot | null;
      efforts: Effort[];
      activities: WatchActivity[];
      planFocus: TrainingFocusId;
      aiGeneratedPlan: TrainingPlan | null;
      targetRace: { name: string; dist: string; day: string } | null;
      adaptedDays: Record<string, DailyWorkout>;
      adaptedDaysByFocus: Record<TrainingFocusId, Record<string, DailyWorkout>>;
      customizedDays: Record<string, DailyWorkout>;
      raceDate: string;
      raceTime: string;
    }>;

    if (parsed.aiGeneratedPlan && Array.isArray(parsed.aiGeneratedPlan.schedule)) {
      const sliced = slicePlanToRemainingDays(parsed.aiGeneratedPlan, getTodayDayName());
      parsed.aiGeneratedPlan = { ...parsed.aiGeneratedPlan, ...sliced };
    }

    // Correct any stale race date that was pointing to Monday 2026-11-23 instead of Thursday 2026-11-26
    if (!parsed.raceDate || parsed.raceDate === '2026-11-23' || parsed.raceDate < '2026-11-26') {
      parsed.raceDate = '2026-11-26';
    }
    if (parsed.targetRace) {
      if (
        parsed.targetRace.day === 'Monday' ||
        parsed.targetRace.name.toLowerCase().includes('pie')
      ) {
        parsed.targetRace.day = 'Thursday';
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

export default function App() {
  const persisted = useMemo(() => loadPersistedState(), []);

  const [activeTab, setActiveTab] = useState<ActiveTab>('watch');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  // Multi-user & Owner Mode State (passcode verified server-side, never hardcoded in client bundle)
  const [demoMode, setDemoMode] = useState(false);
  const [ownerPasscode, setOwnerPasscode] = useState<string>(() => {
    try {
      return localStorage.getItem('racekit_owner_passcode') || '';
    } catch {
      return '';
    }
  });
  const [isOwnerUnlocked, setIsOwnerUnlocked] = useState<boolean>(false);

  const [runnerProfile, setRunnerProfile] = useState<RunnerProfile>(() => {
    try {
      const raw = localStorage.getItem('racekit_runner_profile');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (isOwnerUnlocked || parsed.name !== 'Ephraim')) {
          return parsed;
        }
      }
    } catch {}
    return {
      name: isOwnerUnlocked ? 'Ephraim' : 'Guest Runner',
      units: 'mi',
      benchmark_dist_m: 5000,
      benchmark_label: '5K',
      benchmark_time_s: 1144.75,
      benchmark_time_fmt: '19:05',
      vdot: isOwnerUnlocked ? 54.6 : 0,
      weekly_miles: 25,
      primary_focus: 'track_mid',
      is_owner: isOwnerUnlocked,
      onboarded: isOwnerUnlocked,
    };
  });
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => {
    try {
      const raw = localStorage.getItem('racekit_active_session');
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  });
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [garminDirectModalOpen, setGarminDirectModalOpen] = useState(false);
  const [garminDirectConnected, setGarminDirectConnected] = useState(false);
  const garminDirectConnectedRef = useRef(false);
  garminDirectConnectedRef.current = garminDirectConnected;
  const [onboardingModalOpen, setOnboardingModalOpen] = useState(false);

  // Core athlete state — sourced from Garmlink MCP & verified PRs
  const [efforts, setEfforts] = useState<Effort[]>(() => {
    try {
      const rawSession = localStorage.getItem('racekit_active_session');
      if (rawSession) {
        const user = JSON.parse(rawSession);
        if (user?.id) {
          const uPrs = loadUserPRs(user.id);
          if (uPrs && uPrs.length > 0) return uPrs;
        }
      }
    } catch {}
    if (true) {
      return (persisted?.efforts ?? []).filter((e) => e.source === 'garmlink_pr' || e.source === 'garmlink_mcp' || e.source === 'garmin_pr');
    }
    return [];
  });
  const [health, setHealth] = useState<HealthSnapshot | null>(() => {
    try {
      const rawSession = localStorage.getItem('racekit_active_session');
      if (rawSession) {
        const user = JSON.parse(rawSession);
        if (user?.id) {
          const uTelem = loadUserTelemetry(user.id);
          if (uTelem?.health) return uTelem.health;
        }
      }
    } catch {}
    if (true) {
      if (
        persisted?.health &&
        (persisted.health.source === 'garmlink_mcp' || persisted.health.source === 'garmin_direct') &&
        persisted.health.date >= '2026-11-23'
      ) {
        return persisted.health;
      }
      return null;
    }
    return null;
  });
  // Live per-night Garmlink history (sleep + HRV) returned by Sync Watch for the 30-day charts
  const [healthHistory, setHealthHistory] = useState<GarmlinkHistoryDay[]>(() => {
    
    try {
      const raw = localStorage.getItem(HEALTH_HISTORY_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [activities, setActivities] = useState<WatchActivity[]>(() => {
    try {
      const rawSession = localStorage.getItem('racekit_active_session');
      if (rawSession) {
        const user = JSON.parse(rawSession);
        if (user?.id) {
          const uTelem = loadUserTelemetry(user.id);
          if (uTelem?.activities && uTelem.activities.length > 0) return uTelem.activities;
        }
      }
    } catch {}
    if (true) {
      if (persisted?.activities && persisted.activities.length > 0) {
        const filtered = persisted.activities.filter(
          (a) =>
            !a.name.includes('Newark Easy') &&
            !a.name.includes('Glasgow Park Threshold') &&
            !a.name.includes('White Clay Creek XC')
        );
        if (filtered.length > 0) {
          // Check if persisted activities have valid elevation gains; if not (due to old 0-elevation bug), use default verified activities
          const hasValidElevation = filtered.some((a) => (a.elevation_gain_ft ?? 0) > 0);
          if (hasValidElevation) {
            const defaultsById = new Map(DEFAULT_GARMLINK_ACTIVITIES.map((d) => [d.id, d]));
            return filtered.map((a) => {
              if (!a.elevation_gain_ft || a.elevation_gain_ft === 0) {
                const def = defaultsById.get(a.id);
                if (def && def.elevation_gain_ft > 0) {
                  return { ...a, elevation_gain_ft: def.elevation_gain_ft };
                }
              }
              return a;
            });
          }
        }
      }
      return [];
    }
    return [];
  });

  // Garmlink MCP OAuth session (held strictly in React memory, never in localStorage)
  const [garmlinkSessionToken, setGarmlinkSessionToken] = useState<string | null>(null);
  const garmlinkSessionRef = useRef<string | null>(null);
  garmlinkSessionRef.current = garmlinkSessionToken;
  const [liveGear, setLiveGear] = useState<GarmlinkGearItem[] | null>(null);
  const [strengthActivities, setStrengthActivities] = useState<StrengthActivitySummary[]>([]);
  const [strengthHistory, setStrengthHistory] = useState<ExerciseHistorySummary[]>([]);
  const syncSeqRef = useRef(0);
  const syncAbortRef = useRef<AbortController | null>(null);
  const ownerPasscodeRef = useRef(ownerPasscode);
  ownerPasscodeRef.current = ownerPasscode;
  const isOwnerUnlockedRef = useRef(isOwnerUnlocked);
  isOwnerUnlockedRef.current = isOwnerUnlocked;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const activitiesRef = useRef(activities);
  activitiesRef.current = activities;

  const [garmlink, setGarmlink] = useState<GarmlinkSyncMeta>({
    connected: false,
    syncing: false,
    last_synced_at: null,
    tools_discovered: [],
    tools_called: [],
    sync_source: null,
    warnings: [],
    error: null,
  });

  // Race predictor selected distance
  const [selectedDistance, setSelectedDistance] = useState('5K');

  // Training plan & AI builder state
  const [planFocus, setPlanFocus] = useState<TrainingFocusId>(
    persisted?.planFocus ?? 'track_mid'
  );
  const [aiGeneratedPlan, setAiGeneratedPlan] = useState<TrainingPlan | null>(
    persisted?.aiGeneratedPlan ?? null
  );
  const [targetRace, setTargetRace] = useState<{
    name: string;
    dist: string;
    day: string;
  } | null>(() => {
    if (persisted?.targetRace) return persisted.targetRace;
    const defaultCourse =
      PRESET_COURSES.find((c) => c.course_id === 'run_for_pie_glasgow') ?? PRESET_COURSES[0];
    const d = new Date('2026-11-26T12:00:00');
    const dayName =
      ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()] ||
      'Thursday';
    return {
      name: defaultCourse.name,
      dist: '5K',
      day: dayName,
    };
  });
  const [adaptedDaysByFocus, setAdaptedDaysByFocus] = useState<
    Record<TrainingFocusId, Record<string, DailyWorkout>>
  >(() => {
    if (persisted?.adaptedDaysByFocus) return persisted.adaptedDaysByFocus;
    if (persisted?.adaptedDays && Object.keys(persisted.adaptedDays).length > 0) {
      return { [persisted.planFocus || 'track_mid']: persisted.adaptedDays } as Record<
        TrainingFocusId,
        Record<string, DailyWorkout>
      >;
    }
    return {} as Record<TrainingFocusId, Record<string, DailyWorkout>>;
  });
  const [todayName, setTodayName] = useState<string>(() => getTodayDayName());
  const [customizedDays, setCustomizedDays] = useState<Record<string, DailyWorkout>>(
    () => persisted?.customizedDays ?? {}
  );
  const adaptedDays = adaptedDaysByFocus[planFocus] ?? {};
  const [aiPlanLoading, setAiPlanLoading] = useState(false);

  useEffect(() => {
    const syncToday = () => {
      const current = getTodayDayName();
      setTodayName((prev) => (prev === current ? prev : current));
    };
    window.addEventListener('focus', syncToday);
    document.addEventListener('visibilitychange', syncToday);
    return () => {
      window.removeEventListener('focus', syncToday);
      document.removeEventListener('visibilitychange', syncToday);
    };
  }, []);
  const [aiWorkoutLoading, setAiWorkoutLoading] = useState(false);
  const [aiWorkoutDay, setAiWorkoutDay] = useState<string | null>(null);
  const [aiPlanError, setAiPlanError] = useState<string | null>(null);

  // AI Coach state
  const [coachMessages, setCoachMessages] = useState<CoachMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Ask for a targeted workout, pace check, or run debrief using your synced runs, PRs, and recovery metrics.',
      timestamp: 'Ready',
    },
  ]);
  const [coachSending, setCoachSending] = useState(false);
  const [coachDraft, setCoachDraft] = useState('');

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [activeTab]);

  const toastTimersRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    const timerId = toastTimersRef.current.get(id);
    if (timerId !== undefined) {
      window.clearTimeout(timerId);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback((message: string, tone: ToastItem['tone'] = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-1), { id, message, tone }]);
    const timerId = window.setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
    toastTimersRef.current.set(id, timerId);
  }, []);

  // Owner passcode flow removed — watch auth is managed directly via Garmlink
  useEffect(() => {
    if (!ownerPasscode) return;
    let active = true;
    fetch('/api/owner/verify-passcode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: ownerPasscode }),
    })
      .then((r) => {
        if (!active) return;
        if (r.ok) {
          setIsOwnerUnlocked(true);
        } else {
          setIsOwnerUnlocked(false);
          setOwnerPasscode('');
          try { localStorage.removeItem('racekit_owner_passcode'); } catch {}
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const handleToggleOwnerLock = useCallback(
    async (code: string, options?: { silent?: boolean }): Promise<boolean> => {
      const trimmed = code.trim();
      if (!trimmed) return false;
      try {
        const res = await fetch('/api/owner/verify-passcode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passcode: trimmed }),
        });
        if (!res.ok) return false;
        setOwnerPasscode(trimmed);
        setIsOwnerUnlocked(true);
        setDemoMode(false);
        try {
          localStorage.setItem('racekit_owner_passcode', trimmed);
        } catch {}
        setRunnerProfile((prev) => {
          const next = {
            ...prev,
            is_owner: true,
            onboarded: true,
            name: prev.name === 'Runner' || prev.name === 'Guest Runner' ? 'Ephraim' : prev.name,
          };
          try {
            localStorage.setItem('racekit_runner_profile', JSON.stringify(next));
          } catch {}
          return next;
        });
        if (!options?.silent) {
          notify('Owner mode unlocked', 'success');
        }
        return true;
      } catch {
        return false;
      }
    },
    [notify]
  );

  const clearGarmlinkClientState = useCallback(async (callServerDisconnect = true) => {
    syncSeqRef.current += 1;
    if (syncAbortRef.current) {
      syncAbortRef.current.abort();
      syncAbortRef.current = null;
    }
    const token = garmlinkSessionRef.current;
    if (callServerDisconnect) {
      try {
        const discHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
        const sbTok = await getSupabaseAccessToken();
        if (sbTok) discHeaders['x-supabase-token'] = sbTok;
        await fetch('/api/garmlink/disconnect', {
          method: 'POST',
          headers: discHeaders,
          credentials: 'same-origin',
        });
      } catch {
        // Best-effort server disconnect
      }
    }
    setGarmlinkSessionToken(null);
    garmlinkSessionRef.current = null;
    setLiveGear(null);
    setHealthHistory([]);
    setStrengthActivities([]);
    setStrengthHistory([]);
    try {
      localStorage.removeItem(HEALTH_HISTORY_KEY);
    } catch {}
    setGarmlink({
      connected: false,
      syncing: false,
      last_synced_at: null,
      tools_discovered: [],
      tools_called: [],
      sync_source: null,
      warnings: [],
      error: null,
    });
  }, []);

  const handleLockGuestMode = useCallback(() => {
    setOwnerPasscode('');
    setIsOwnerUnlocked(false);
    setDemoMode(false);
    try {
      localStorage.removeItem('racekit_owner_passcode');
      localStorage.removeItem('racekit_runner_profile');
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
    setRunnerProfile((prev) => ({
      ...prev,
      name: currentUser?.name || 'Guest Runner',
      is_owner: false,
    }));
    setHealth(null);
    setActivities([]);
    setEfforts([]);
    void clearGarmlinkClientState(true);
    notify('Guest mode active; personal Garmin data locked', 'info');
  }, [clearGarmlinkClientState, currentUser, notify]);

  const isAthleteActive = true;

  const handleExploreDemo = useCallback(() => {
    setDemoMode(true);
    setHealth(DEFAULT_GARMLINK_HEALTH);
    setActivities(DEFAULT_GARMLINK_ACTIVITIES);
    setEfforts(VERIFIED_PR_EFFORTS);
    // Generate realistic 30-day nightly sample history (with intentional unworn nights) for charts
    const end = new Date(`${DEFAULT_GARMLINK_HEALTH.date}T12:00:00Z`);
    const sampleHist: GarmlinkHistoryDay[] = [];
    for (let i = 0; i < 30; i++) {
      const d = new Date(end);
      d.setUTCDate(end.getUTCDate() - i);
      const dateStr = d.toISOString().slice(0, 10);
      if (i === 4 || i === 11 || i === 19) continue; // unworn watch gap
      const sleepHrs = i === 0 ? 5.1 : Number((6.4 + ((i * 7) % 19) / 10).toFixed(1));
      const sleepS = Math.round(sleepHrs * 3600);
      const deepS = Math.round(sleepS * (0.18 + ((i * 3) % 7) / 100));
      const remS = Math.round(sleepS * (0.20 + ((i * 5) % 6) / 100));
      const lightS = Math.max(0, sleepS - deepS - remS);
      const awakeS = Math.round((22 + ((i * 11) % 35)) * 60);
      const hrv = i === 0 ? 32 : Math.round(49 + ((i * 13) % 22));
      sampleHist.push({
        date: dateStr,
        sleep_score: i === 0 ? 54 : Math.min(92, Math.round(62 + (sleepHrs - 6.0) * 14)),
        sleep_seconds: sleepS,
        sleep_hours: sleepHrs,
        sleep_time_fmt: `${Math.floor(sleepS / 3600)}h ${Math.floor((sleepS % 3600) / 60).toString().padStart(2, '0')}m`,
        deep_sleep_s: deepS,
        light_sleep_s: lightS,
        rem_sleep_s: remS,
        awake_sleep_s: awakeS,
        deep_min: Math.round(deepS / 60),
        light_min: Math.round(lightS / 60),
        rem_min: Math.round(remS / 60),
        awake_min: Math.round(awakeS / 60),
        spo2_avg: 96 + (i % 3),
        respiration_avg: 12 + (i % 3),
        sleep_stress_avg: 14 + (i % 9),
        hrv_last_night: hrv,
        hrv_weekly_avg: 56,
        hrv_status: hrv < 48 ? 'LOW' : 'BALANCED',
        hrv_baseline_low: 48,
        hrv_baseline_high: 73,
        resting_hr: i === 0 ? 62 : 55 + (i % 6),
        source: 'garmlink_mcp',
      });
    }
    setHealthHistory(sampleHist);
    notify('Sample athlete loaded. Select any run for its coaching debrief', 'info');
  }, [notify]);

  const handleExitDemo = useCallback(() => {
    setDemoMode(false);
    if (!isOwnerUnlocked && !currentUser) {
      setHealth(null);
      setActivities([]);
      setEfforts([]);
      setHealthHistory([]);
    setStrengthActivities([]);
    setStrengthHistory([]);
    }
    notify('Exited sample preview', 'info');
  }, [isOwnerUnlocked, currentUser, notify]);

  const runnerEfforts = useMemo(() => {
    if (isAthleteActive) return efforts;
    if (runnerProfile.benchmark_time_s > 0) {
      return [
        {
          id: 'runner-benchmark-pr',
          distance_m: runnerProfile.benchmark_dist_m || 5000,
          time_s: runnerProfile.benchmark_time_s,
          date: new Date().toISOString().split('T')[0],
          source: 'benchmark_pr',
          label: runnerProfile.benchmark_label || '5K',
        },
      ];
    }
    return efforts;
  }, [isAthleteActive, efforts, runnerProfile]);

  const displayActivities = useMemo(() => {
    return isAthleteActive ? activities : activities.filter((a) => a.source === 'file_import');
  }, [isAthleteActive, activities]);

  // Persist user customizations (excluding any auth tokens)
  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          health,
          efforts,
          activities,
          planFocus,
          aiGeneratedPlan,
          targetRace,
          adaptedDays,
          adaptedDaysByFocus,
          customizedDays,
        })
      );
    } catch {
      // Ignore storage quota issues
    }
  }, [health, efforts, activities, planFocus, aiGeneratedPlan, targetRace, adaptedDays, adaptedDaysByFocus, customizedDays]);

  // Check if server already has a configured Garmlink session on load
  useEffect(() => {
    let active = true;
    const headers: Record<string, string> = {};
    if (ownerPasscode && isOwnerUnlocked) headers['x-owner-passcode'] = ownerPasscode;

    void getSupabaseAccessToken()
      .then((sbTok) => {
        if (sbTok) headers['x-supabase-token'] = sbTok;
        return fetch('/api/garmlink/status', { headers, credentials: 'same-origin' });
      })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { connected?: boolean; has_session?: boolean; tools_discovered?: string[] } | null) => {
        if (active && (data?.connected || data?.has_session)) {
          setGarmlink((prev) => ({
            ...prev,
            connected: true,
            tools_discovered: data.tools_discovered ?? [],
          }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ownerPasscode, isOwnerUnlocked, currentUser?.id]);

  // Check if Direct Garmin Connect Personal API key is already linked
  useEffect(() => {
    let active = true;
    void getSupabaseAccessToken()
      .then((sbTok) => {
        const h: Record<string, string> = {};
        if (sbTok) h['x-supabase-token'] = sbTok;
        return fetch('/api/garmin/status', { headers: h, credentials: 'same-origin' });
      })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { connected?: boolean; last_synced_at?: string | null } | null) => {
        if (active && data?.connected) {
          setGarminDirectConnected(true);
          setGarmlink((prev) => ({
            ...prev,
            connected: true,
            sync_source: 'garmin_direct',
            tools_discovered: prev.tools_discovered.length > 0 ? prev.tools_discovered : ['garmin_personal_api'],
            last_synced_at: prev.last_synced_at ?? data.last_synced_at ?? null,
          }));
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [currentUser?.id]);

  const syncFromGarminDirect = useCallback(
    async (opts?: { fullYear?: boolean }) => {
      setGarmlink((prev) => ({ ...prev, syncing: true, error: null }));
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const sbTok = await getSupabaseAccessToken();
        if (sbTok) headers['x-supabase-token'] = sbTok;
        const res = await fetch('/api/garmin/sync', {
          method: 'POST',
          headers,
          credentials: 'same-origin',
          body: JSON.stringify({ full_year: Boolean(opts?.fullYear) }),
        });
        const data = (await res.json()) as {
          activities?: WatchActivity[];
          prs?: Effort[];
          gear?: GarmlinkGearItem[];
          health?: HealthSnapshot | null;
          health_history?: GarmlinkHistoryDay[];
          strength_activities?: StrengthActivitySummary[];
          strength_history?: ExerciseHistorySummary[];
          days_synced?: number;
          tools_discovered?: string[];
          tools_called?: string[];
          warnings?: string[];
          synced_at?: string;
          session_expired?: boolean;
          error?: string;
        };
        if (!res.ok) {
          if (res.status === 401 || data.session_expired) {
            setGarminDirectConnected(false);
            garminDirectConnectedRef.current = false;
          }
          throw new Error(data.error || `Garmin direct sync failed (HTTP ${res.status})`);
        }
        const syncedActs = data.activities ?? [];
        if (syncedActs.length > 0) {
          setActivities((prev) => {
            const importedFiles = prev.filter((a) => a.source === 'file_import');
            const byId = new Map<string, WatchActivity>();
            for (const a of [...syncedActs, ...importedFiles]) byId.set(a.id, a);
            return [...byId.values()].sort((a, b) => b.date.localeCompare(a.date));
          });
        }
        if (data.health) {
          setHealth(data.health);
        }
        if (Array.isArray(data.gear)) {
          setLiveGear(data.gear);
        }
        const hist = Array.isArray(data.health_history) ? data.health_history : [];
        setHealthHistory(hist);
        try {
          if (hist.length > 0) localStorage.setItem(HEALTH_HISTORY_KEY, JSON.stringify(hist));
        } catch {}
        setStrengthActivities(Array.isArray(data.strength_activities) ? data.strength_activities : []);
        setStrengthHistory(Array.isArray(data.strength_history) ? data.strength_history : []);
        if (data.prs && data.prs.length > 0) {
          setEfforts(data.prs);
        }
        const curUser = currentUserRef.current;
        if (curUser?.id && !curUser.is_demo && (syncedActs.length > 0 || data.health)) {
          saveUserTelemetry(curUser.id, {
            health: data.health ?? null,
            activities: syncedActs.length > 0 ? syncedActs : activitiesRef.current,
          });
          if (data.prs && data.prs.length > 0) {
            saveUserPRs(curUser.id, data.prs);
          }
        }
        setGarminDirectConnected(true);
        garminDirectConnectedRef.current = true;
        setGarmlink({
          connected: true,
          syncing: false,
          last_synced_at: data.synced_at ?? new Date().toISOString(),
          tools_discovered: data.tools_discovered ?? ['garmin_personal_api'],
          tools_called: data.tools_called ?? [],
          sync_source: 'garmin_direct',
          warnings: data.warnings ?? [],
          error: null,
        });
        notify(
          `Synced ${syncedActs.length} activities & ${hist.length} nights directly from Garmin Connect (${data.days_synced ?? 365}d window)`,
          'success'
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Garmin direct sync failed';
        setGarmlink((prev) => ({ ...prev, syncing: false, error: msg }));
        notify(msg, 'error');
      }
    },
    [notify]
  );

  const handleConnectGarminDirectKey = useCallback(
    async (apiKey: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const sbTok = await getSupabaseAccessToken();
        if (sbTok) headers['x-supabase-token'] = sbTok;
        const res = await fetch('/api/garmin/connect', {
          method: 'POST',
          headers,
          credentials: 'same-origin',
          body: JSON.stringify({ api_key: apiKey }),
        });
        const data = (await res.json()) as {
          connected?: boolean;
          sealed_key?: string;
          error?: string;
        };
        if (!res.ok || !data.connected) {
          return { ok: false, error: data.error || `Garmin rejected key (HTTP ${res.status})` };
        }
        if (data.sealed_key && currentUser && !currentUser.is_demo) {
          void saveUserGarminSealedKey(currentUser.id, data.sealed_key);
        }
        setGarminDirectConnected(true);
        garminDirectConnectedRef.current = true;
        void syncFromGarminDirect({ fullYear: true });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Connection failed' };
      }
    },
    [currentUser, syncFromGarminDirect]
  );

  const handleDisconnectGarminDirect = useCallback(async () => {
    try {
      const headers: Record<string, string> = {};
      const sbTok = await getSupabaseAccessToken();
      if (sbTok) headers['x-supabase-token'] = sbTok;
      await fetch('/api/garmin/disconnect', { method: 'POST', headers, credentials: 'same-origin' });
    } catch {}
    if (currentUser && !currentUser.is_demo) {
      void saveUserGarminSealedKey(currentUser.id, null);
    }
    setGarminDirectConnected(false);
    garminDirectConnectedRef.current = false;
    await clearGarmlinkClientState(true);
    notify('Disconnected Garmin Connect Direct', 'info');
  }, [clearGarmlinkClientState, currentUser, notify]);

  const restoreGarminKeyForUser = useCallback(
    async (user: UserProfile) => {
      if (user.is_demo) return;
      const sealedKey = loadUserGarminSealedKey(user.id);
      if (sealedKey) {
        try {
          const res = await fetch('/api/garmin/restore', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ sealed_key: sealedKey }),
          });
          const data = (await res.json()) as {
            connected?: boolean;
            resealed_key?: string | null;
          };
          if (res.ok && data.connected) {
            if (data.resealed_key) {
              void saveUserGarminSealedKey(user.id, data.resealed_key);
            }
            setGarminDirectConnected(true);
            garminDirectConnectedRef.current = true;
            void syncFromGarminDirect();
            return;
          }
        } catch {}
      } else {
        try {
          const res = await fetch('/api/garmin/seal', {
            method: 'POST',
            credentials: 'same-origin',
          });
          if (res.ok) {
            const data = (await res.json()) as { sealed_key?: string | null };
            if (data.sealed_key) {
              void saveUserGarminSealedKey(user.id, data.sealed_key);
            }
          }
        } catch {}
      }
    },
    [syncFromGarminDirect]
  );

  const restoredGarminUidRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentUser || currentUser.is_demo) {
      restoredGarminUidRef.current = null;
      return;
    }
    if (restoredGarminUidRef.current === currentUser.id) return;
    restoredGarminUidRef.current = currentUser.id;
    void restoreGarminKeyForUser(currentUser);
  }, [currentUser, restoreGarminKeyForUser]);

  // Fetch local bridge activities only when explicitly unlocked as owner
  useEffect(() => {
    if (!ownerPasscode || !isOwnerUnlocked) return;
    let active = true;
    const headers: Record<string, string> = { 'x-owner-passcode': ownerPasscode };

    fetch('/api/garmlink/activities', { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: WatchActivity[] | null) => {
        if (active && Array.isArray(data) && data.length > 0) {
          setActivities((prev) => {
            const importedFiles = prev.filter((a) => a.source === 'file_import');
            const byId = new Map<string, WatchActivity>();
            for (const a of [...data, ...importedFiles]) byId.set(a.id, a);
            return [...byId.values()].sort((a, b) => b.date.localeCompare(a.date));
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [ownerPasscode, isOwnerUnlocked]);

  // Execute real Garmlink MCP sync with request sequencing, cancellation, and client timeout
  const syncFromGarmlink = useCallback(
    async (tokenOverride?: string | null, opts?: { triggerRefresh?: boolean }) => {
      const seq = ++syncSeqRef.current;
      if (syncAbortRef.current) {
        syncAbortRef.current.abort();
      }
      const controller = new AbortController();
      syncAbortRef.current = controller;
      let timedOut = false;
      const clientTimeout = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 95_000);

      const token = tokenOverride ?? garmlinkSessionRef.current;
      const curOwnerPasscode = ownerPasscodeRef.current;
      const curIsOwnerUnlocked = isOwnerUnlockedRef.current;
      const curUser = currentUserRef.current;
      setGarmlink((prev) => ({ ...prev, syncing: true, error: null }));
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (token) headers.Authorization = `Bearer ${token}`;
        if (curOwnerPasscode && curIsOwnerUnlocked) headers['x-owner-passcode'] = curOwnerPasscode;
        const sbTok = await getSupabaseAccessToken();
        if (sbTok) headers['x-supabase-token'] = sbTok;

        const res = await fetch('/api/garmlink/sync', {
          method: 'POST',
          headers,
          body: JSON.stringify({ trigger_refresh: Boolean(opts?.triggerRefresh) }),
          signal: controller.signal,
        });
        if (seq !== syncSeqRef.current) return;

        const rawText = await res.text();
        let data: {
          activities?: WatchActivity[];
          prs?: Effort[];
          gear?: GarmlinkGearItem[];
          health?: HealthSnapshot | null;
          health_history?: GarmlinkHistoryDay[];
          strength_activities?: StrengthActivitySummary[];
          strength_history?: ExerciseHistorySummary[];
          sync_source?: 'garmlink_live' | 'local_bridge' | 'none';
          refresh_in_progress?: boolean;
          refresh_trigger_status?: string | null;
          session_expired?: boolean;
          retryable?: boolean;
          tools_discovered?: string[];
          tools_called?: string[];
          warnings?: string[];
          synced_at?: string;
          error?: string;
        } = {};
        try {
          data = rawText.trim() ? (JSON.parse(rawText) as typeof data) : {};
        } catch {
          data = { error: `Unexpected response from server (HTTP ${res.status}).` };
        }

        if (seq !== syncSeqRef.current) return;

        if (!res.ok) {
          if (res.status === 401 || data.session_expired) {
            setGarmlinkSessionToken(null);
            garmlinkSessionRef.current = null;
          }
          setGarmlink((prev) => ({
            ...prev,
            connected: false,
            syncing: false,
            tools_discovered: data.tools_discovered ?? prev.tools_discovered,
            tools_called: data.tools_called ?? prev.tools_called,
            warnings: data.warnings ?? prev.warnings,
            error: data.error || `Garmlink sync failed (HTTP ${res.status})`,
          }));
          notify(data.error || `Garmlink sync failed (HTTP ${res.status})`, 'error');
          return;
        }

        if (data.session_expired) {
          setGarmlinkSessionToken(null);
          garmlinkSessionRef.current = null;
        }

        const syncedActs = data.activities ?? [];
        if (syncedActs.length > 0) {
          setActivities((prev) => {
            const importedFiles = prev.filter((a) => a.source === 'file_import');
            const byId = new Map<string, WatchActivity>();
            for (const a of [...syncedActs, ...importedFiles]) byId.set(a.id, a);
            return [...byId.values()].sort((a, b) => b.date.localeCompare(a.date));
          });
        }

        const syncSource = data.sync_source ?? 'none';
        if (syncSource === 'none' && garminDirectConnectedRef.current) {
          setGarmlink((prev) => ({ ...prev, syncing: false }));
          return;
        }
        const isLiveSync = syncSource === 'garmlink_live';
        if (isLiveSync) {
          setLiveGear(Array.isArray(data.gear) ? data.gear : []);
        } else if (syncSource === 'local_bridge' && Array.isArray(data.gear)) {
          setLiveGear(data.gear);
        } else if (syncSource === 'none') {
          setLiveGear(null);
        }

        if (data.health) {
          setHealth(data.health);
        }

        const liveHistory = isLiveSync && Array.isArray(data.health_history) ? data.health_history : [];
        setHealthHistory(liveHistory);
        setStrengthActivities(Array.isArray(data.strength_activities) ? data.strength_activities : []);
        setStrengthHistory(Array.isArray(data.strength_history) ? data.strength_history : []);
        try {
          if (liveHistory.length > 0) localStorage.setItem(HEALTH_HISTORY_KEY, JSON.stringify(liveHistory));
          else localStorage.removeItem(HEALTH_HISTORY_KEY);
        } catch {
          // storage unavailable
        }

        if (data.prs && data.prs.length > 0) {
          setEfforts((prev) => {
            const byKey = new Map<string, Effort>();
            const getPrKey = (e: Effort) => {
              const l = e.label.toLowerCase().trim();
              if (l === 'mile' || l === '1 mile' || Math.abs(e.distance_m - 1609.344) < 1) return '1_mile';
              return l;
            };
            for (const e of prev) {
              const normalized = e.label.toLowerCase() === 'mile' ? { ...e, label: '1 Mile' } : e;
              byKey.set(getPrKey(e), normalized);
            }
            for (const pr of data.prs!) {
              const normalized = pr.label.toLowerCase() === 'mile' ? { ...pr, label: '1 Mile' } : pr;
              byKey.set(getPrKey(pr), normalized);
            }
            return [...byKey.values()].sort((a, b) => a.distance_m - b.distance_m);
          });
        }

        if (curUser?.id && (syncedActs.length > 0 || data.health)) {
          saveUserTelemetry(curUser.id, {
            health: data.health ?? null,
            activities: syncedActs.length > 0 ? syncedActs : activitiesRef.current,
          });
          if (data.prs && data.prs.length > 0) {
            saveUserPRs(curUser.id, data.prs);
          }
        }

        const toolsDiscovered = data.tools_discovered ?? [];
        const toolsCalled = data.tools_called ?? [];
        const warnings = data.warnings ?? [];
        const isConnected = isLiveSync
          ? toolsDiscovered.length > 0 && toolsCalled.length > 0
          : syncSource === 'local_bridge' && toolsDiscovered.length > 0 && (syncedActs.length > 0 || Boolean(data.health));

        let nextError: string | null = null;
        if (data.session_expired) {
          nextError = 'Your previous Garmlink session expired. Click Reconnect to sync live again.';
        } else if (isLiveSync && toolsCalled.length === 0) {
          nextError = `Connected to Garmlink MCP (${toolsDiscovered.length} tools), but no compatible Garmin read endpoints were found.`;
        } else if (isLiveSync && warnings.length > 0 && syncedActs.length === 0 && !data.health) {
          nextError = `Connected to Garmlink MCP (${toolsDiscovered.length} tools), but no matching records were returned: ${warnings[0]}`;
        }

        setGarmlink({
          connected: isConnected,
          syncing: false,
          last_synced_at: syncSource === 'none' ? null : (data.synced_at ?? new Date().toISOString()),
          tools_discovered: toolsDiscovered,
          tools_called: toolsCalled,
          sync_source: syncSource,
          warnings: syncSource === 'none' ? [] : warnings,
          error: nextError,
        });

        if (isConnected && isLiveSync) {
          notify(
            `Live Garmlink sync: ${syncedActs.length} activities, ${liveHistory.length} nights of sleep/HRV${
              data.health?.readiness ? ', readiness' : ''
            }${data.health?.garmin_race_predictions ? ', race forecast' : ''} (${toolsCalled.length} endpoints)`,
            'success'
          );
          if (data.refresh_trigger_status === 'started' || data.refresh_trigger_status === 'queued' || data.refresh_trigger_status === 'already_running') {
            const baselineSyncAt = (data as { garmin_last_sync_at?: string | null }).garmin_last_sync_at ?? null;
            let checks = 0;
            const pollFinish = async () => {
              checks += 1;
              if (checks > 8) return;
              try {
                const stHeaders: Record<string, string> = {};
                if (token) stHeaders.Authorization = `Bearer ${token}`;
                const sb = await getSupabaseAccessToken();
                if (sb) stHeaders['x-supabase-token'] = sb;
                const stRes = await fetch('/api/garmlink/refresh-status', { headers: stHeaders, credentials: 'same-origin' });
                if (!stRes.ok) return;
                const st = (await stRes.json()) as { running?: boolean; queued?: boolean; last_sync_at?: string | null };
                const updated = Boolean(st.last_sync_at && st.last_sync_at !== baselineSyncAt);
                if (updated || (!st.running && !st.queued && checks >= 2)) {
                  void syncFromGarmlink(null, { triggerRefresh: false });
                  return;
                }
              } catch {}
              window.setTimeout(() => void pollFinish(), 15_000);
            };
            window.setTimeout(() => void pollFinish(), 15_000);
            notify('Syncing fresh data from Garmin Connect — RaceKit will update automatically when ready', 'info');
          } else if (data.refresh_in_progress) {
            notify('Garmlink is still finishing a refresh from Garmin. Sync again in ~30s for the newest entries.', 'info');
          }
          const nonRefreshWarnings = warnings.filter((w) => !/background refresh/i.test(w));
          if (nonRefreshWarnings.length > 0) {
            notify(`${nonRefreshWarnings.length} Garmlink endpoint(s) had warnings (see banner)`, 'info');
          }
        } else if (isConnected && syncSource === 'local_bridge') {
          notify(
            `Loaded ${syncedActs.length} runs from local Garmin cache (not live Garmlink)`,
            'info'
          );
        } else if (data.session_expired) {
          notify('Your Garmlink session expired. Click Connect Garmin to reconnect.', 'error');
        }
      } catch (err) {
        if (seq !== syncSeqRef.current) return;
        const isAbort = err instanceof Error && err.name === 'AbortError';
        if (isAbort && !timedOut) return;
        const msg = timedOut
          ? 'Garmlink sync timed out after 95s. Garmin may still be refreshing — click Retry in a moment.'
          : err instanceof Error
            ? err.message
            : 'Garmlink MCP sync failed';
        setGarmlink((prev) => ({ ...prev, syncing: false, error: msg }));
        notify(msg, 'error');
      } finally {
        window.clearTimeout(clientTimeout);
        if (syncAbortRef.current === controller) {
          syncAbortRef.current = null;
        }
      }
    },
    [notify]
  );

  const handledOAuthFlowsRef = useRef<Set<string>>(new Set());
  const oauthPollTimerRef = useRef<number | null>(null);
  const oauthPopupRef = useRef<Window | null>(null);
  const activeOAuthStateRef = useRef<string | null>(null);

  const stopOAuthPolling = useCallback(() => {
    if (oauthPollTimerRef.current !== null) {
      window.clearInterval(oauthPollTimerRef.current);
      oauthPollTimerRef.current = null;
    }
  }, []);

  const handleGarmlinkAuthorized = useCallback(
    (token?: string, flowId?: string) => {
      const dedupeKey = flowId || activeOAuthStateRef.current || token;
      if (dedupeKey) {
        if (handledOAuthFlowsRef.current.has(dedupeKey)) return;
        handledOAuthFlowsRef.current.add(dedupeKey);
      }
      stopOAuthPolling();

      try {
        if (oauthPopupRef.current && !oauthPopupRef.current.closed) {
          oauthPopupRef.current.close();
        }
      } catch {
        // Ignore cross-origin close restrictions
      }
      oauthPopupRef.current = null;

      if (token) {
        setGarmlinkSessionToken(token);
        garmlinkSessionRef.current = token;
      }
      setGarmlink((prev) => ({ ...prev, connected: true, error: null }));
      void syncFromGarmlink(token ?? null);
    },
    [stopOAuthPolling, syncFromGarmlink]
  );

  // Listen for Garmlink OAuth popup completion strictly from same origin (and popup window)
  useEffect(() => {
    const handlePayload = (data: unknown) => {
      if (!data || typeof data !== 'object') return;
      const msg = data as { type?: string; sessionToken?: unknown; flowId?: unknown; error?: unknown };
      if (msg.type === 'GARMLINK_OAUTH_SUCCESS') {
        handleGarmlinkAuthorized(
          typeof msg.sessionToken === 'string' ? msg.sessionToken : undefined,
          typeof msg.flowId === 'string' ? msg.flowId : undefined
        );
      } else if (msg.type === 'GARMLINK_OAUTH_ERROR') {
        stopOAuthPolling();
        const errMsg = String(msg.error || 'Garmlink OAuth authorization failed.');
        setGarmlink((prev) => ({ ...prev, syncing: false, error: errMsg }));
        notify(errMsg, 'error');
      }
    };

    const handleMessage = (event: MessageEvent) => {
      if (typeof window === 'undefined' || event.origin !== window.location.origin) {
        return;
      }
      if (oauthPopupRef.current && event.source !== oauthPopupRef.current) {
        return;
      }
      handlePayload(event.data);
    };

    window.addEventListener('message', handleMessage);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel('racekit_garmlink_oauth');
        channel.onmessage = (event: MessageEvent) => handlePayload(event.data);
      } catch {
        channel = null;
      }
    }

    return () => {
      window.removeEventListener('message', handleMessage);
      if (channel) {
        try {
          channel.close();
        } catch {
          // Ignore close errors
        }
      }
      stopOAuthPolling();
    };
  }, [handleGarmlinkAuthorized, notify, stopOAuthPolling]);

  // Initial mount: pull freshest Garmin Direct or Garmlink data without clobbering Direct state
  useEffect(() => {
    let active = true;
    fetch('/api/garmin/status', { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((status: { connected?: boolean } | null) => {
        if (!active) return;
        if (status?.connected) {
          setGarminDirectConnected(true);
          garminDirectConnectedRef.current = true;
          void syncFromGarminDirect();
        } else {
          void syncFromGarmlink();
        }
      })
      .catch(() => {
        if (active) void syncFromGarmlink();
      });
    return () => {
      active = false;
    };
  }, [syncFromGarminDirect, syncFromGarmlink]);

  // Initial mount: check authenticated user & restore isolated state
  useEffect(() => {
    void getCurrentUser().then((user) => {
      if (user) {
        setCurrentUser(user);
        try {
          localStorage.setItem('racekit_active_session', JSON.stringify(user));
        } catch {}
        const userWorkouts = loadUserWorkouts(user.id, planFocus);
        if (Object.keys(userWorkouts).length > 0) {
          setAdaptedDaysByFocus((prev) => ({
            ...prev,
            [planFocus]: { ...userWorkouts, ...(prev[planFocus] ?? {}) },
          }));
        }
        const userTarget = loadUserTargetRace(user.id);
        if (userTarget) {
          setTargetRace(userTarget);
        }
        const userPRs = loadUserPRs(user.id);
        if (userPRs && userPRs.length > 0) {
          setEfforts(userPRs);
        }
        const userTelemetry = loadUserTelemetry(user.id);
        if (userTelemetry?.health) {
          setHealth(userTelemetry.health);
        }
        if (userTelemetry?.activities && userTelemetry.activities.length > 0) {
          setActivities(userTelemetry.activities);
        }
      }
    });
  }, []);

  const handleConnectGarmlink = async () => {
    stopOAuthPolling();
    activeOAuthStateRef.current = null;
    // Open popup synchronously within user click gesture so Safari/strict blockers permit it
    const popup = window.open('about:blank', 'garmlink_oauth_popup', 'width=600,height=720');
    if (!popup) {
      const msg = 'Popup was blocked by your browser. Allow popups for RaceKit to sign in to Garmlink.';
      setGarmlink((prev) => ({ ...prev, syncing: false, error: msg }));
      notify(msg, 'error');
      return;
    }
    oauthPopupRef.current = popup;
    setGarmlink((prev) => ({ ...prev, syncing: true, error: null }));
    try {
      const res = await fetch('/api/garmlink/oauth/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin: window.location.origin }),
      });
      const data = (await res.json()) as {
        auth_url?: string;
        state?: string;
        poll_token?: string;
        error?: string;
      };
      if (!res.ok || !data.auth_url) {
        throw new Error(data.error || 'Unable to start Garmlink OAuth flow.');
      }

      activeOAuthStateRef.current = data.state ?? null;
      popup.location.href = data.auth_url;
      setGarmlink((prev) => ({ ...prev, syncing: false }));
      notify('Complete sign-in in the Garmlink window — RaceKit will sync automatically', 'info');

      if (data.state && data.poll_token) {
        const flowState = data.state;
        const pollToken = data.poll_token;
        const startedAt = Date.now();
        let inFlight = false;
        let closedTicks = 0;

        oauthPollTimerRef.current = window.setInterval(async () => {
          if (inFlight) return;
          if (Date.now() - startedAt > 3 * 60 * 1000) {
            stopOAuthPolling();
            const timeoutMsg = 'Garmlink sign-in timed out before completing. Click Connect Garmin to try again.';
            setGarmlink((prev) => ({ ...prev, syncing: false, error: timeoutMsg }));
            notify(timeoutMsg, 'error');
            return;
          }
          let isClosed = false;
          try {
            isClosed = Boolean(popup.closed);
          } catch {
            isClosed = false;
          }
          if (isClosed) {
            closedTicks += 1;
          } else {
            closedTicks = 0;
          }
          inFlight = true;
          try {
            const sbTok = await getSupabaseAccessToken();
            const pollHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
            if (sbTok) pollHeaders['x-supabase-token'] = sbTok;
            const pollRes = await fetch('/api/garmlink/oauth/poll', {
              method: 'POST',
              headers: pollHeaders,
              credentials: 'same-origin',
              body: JSON.stringify({ state: flowState, poll_token: pollToken }),
            });
            if (!pollRes.ok) return;
            const pollData = (await pollRes.json()) as {
              status?: 'pending' | 'completed' | 'error' | 'expired';
              flowId?: string;
              error?: string;
            };
            if (pollData.status === 'completed') {
              handleGarmlinkAuthorized(undefined, pollData.flowId);
            } else if (pollData.status === 'error') {
              stopOAuthPolling();
              const errMsg = pollData.error || 'Garmlink OAuth authorization failed.';
              setGarmlink((prev) => ({ ...prev, syncing: false, error: errMsg }));
              notify(errMsg, 'error');
            } else if (pollData.status === 'expired' || closedTicks >= 3) {
              stopOAuthPolling();
            }
          } catch {
            if (closedTicks >= 3) stopOAuthPolling();
          } finally {
            inFlight = false;
          }
        }, 1200);
      }
    } catch (err) {
      try { popup.close(); } catch {}
      oauthPopupRef.current = null;
      const msg = err instanceof Error ? err.message : 'Garmlink connection error';
      setGarmlink((prev) => ({ ...prev, syncing: false, error: msg }));
      notify(msg, 'error');
    }
  };

  const handleDisconnectGarmlink = async () => {
    await clearGarmlinkClientState(true);
    notify('Disconnected Garmlink MCP session', 'info');
  };

  // Strictly Garmlink-synced running telemetry for Race Predictor & engine
  const garmlinkActivities = useMemo(
    () => (isAthleteActive ? activities.filter((a) => (a.source === 'garmlink_mcp' || a.source === 'garmin_direct')) : []),
    [isAthleteActive, activities]
  );

  const garmlinkPersonalRecords = useMemo(
    () => (isAthleteActive ? efforts.filter((e) => e.source === 'garmlink_pr' || e.source === 'garmin_pr') : []),
    [isAthleteActive, efforts]
  );

  const garmlinkHealth = useMemo(() => {
    if (
      !isAthleteActive ||
      !health ||
      (health.source !== 'garmlink_mcp' && health.source !== 'garmin_direct')
    ) {
      return null;
    }
    return health as HealthSnapshot & {
      vo2max_display?: number | null;
      vo2max_precise?: number | null;
      vo2max_date?: string | null;
      vo2max_history?: import('./lib/watchData').Vo2MaxReading[];
    };
  }, [isAthleteActive, health]);

  const garmlinkVolume4w = useMemo(
    () => compute4WeekRunningVolume(garmlinkActivities),
    [garmlinkActivities]
  );

  const garmlinkVo2maxHistory = useMemo(
    () => garmlinkHealth?.vo2max_history ?? [],
    [garmlinkHealth]
  );

  // Derived prediction engine & fitness metrics (pure log-log power law + VO2max scaling)
  const engine = useMemo(
    () =>
      PredictionEngine.fromGarmlink({
        activities: garmlinkActivities,
        personalRecords: garmlinkPersonalRecords,
        vo2max: garmlinkHealth?.vo2max ?? null,
        vo2maxDisplay: garmlinkHealth?.vo2max_display ?? null,
        vo2maxPrecise: garmlinkHealth?.vo2max_precise ?? null,
        vo2maxHistory: garmlinkVo2maxHistory,
        volume4w: garmlinkVolume4w,
        garminPredictions: garmlinkHealth?.garmin_race_predictions ?? null,
      }),
    [
      garmlinkActivities,
      garmlinkPersonalRecords,
      garmlinkHealth?.vo2max,
      garmlinkHealth?.vo2max_display,
      garmlinkHealth?.vo2max_precise,
      garmlinkHealth?.garmin_race_predictions,
      garmlinkVo2maxHistory,
      garmlinkVolume4w,
    ]
  );

  const fitness = useMemo(() => engine.getFitnessMetrics(), [engine]);
  const zones = useMemo(() => engine.getTrainingZones(), [engine]);
  const activePrediction = useMemo(
    () => engine.predict(selectedDistance),
    [engine, selectedDistance]
  );
  const allPredictions = useMemo(() => engine.predictAll(), [engine]);

  // Build active training plan: base + AI plan + adapted overrides + pinned user customizations, strictly remaining days
  const trainingPlan = useMemo(() => {
    const baseTemplate = generateTrainingPlan(planFocus, zones, targetRace);
    const matchesAiPlan = Boolean(
      aiGeneratedPlan && (!aiGeneratedPlan.focus_id || aiGeneratedPlan.focus_id === planFocus)
    );
    const activeSource = matchesAiPlan && aiGeneratedPlan ? aiGeneratedPlan : baseTemplate;

    const mergedByDay = new Map<string, DailyWorkout>();
    for (const w of baseTemplate.schedule) {
      const dKey = normalizeDayName(w.day, w.day);
      mergedByDay.set(dKey, { ...w, day: dKey });
    }
    if (matchesAiPlan && aiGeneratedPlan) {
      for (const w of aiGeneratedPlan.schedule) {
        const dKey = normalizeDayName(w.day, w.day);
        mergedByDay.set(dKey, { ...w, day: dKey });
      }
    }
    for (const [dRaw, w] of Object.entries(adaptedDays)) {
      if (w) {
        const dKey = normalizeDayName(w.day || dRaw, dRaw);
        const keepPinned = Boolean(
          w.is_pinned || w.user_customized || (w.ai_generated && !/HRV Adaptive/i.test(w.name))
        );
        mergedByDay.set(dKey, {
          ...w,
          day: dKey,
          ...(keepPinned ? { is_pinned: true, user_customized: true } : {}),
        });
      }
    }
    for (const [dRaw, w] of Object.entries(customizedDays)) {
      if (w) {
        const dKey = normalizeDayName(w.day || dRaw, dRaw);
        mergedByDay.set(dKey, { ...w, day: dKey, is_pinned: true, user_customized: true });
      }
    }

    const mergedSchedule = DAYS_OF_WEEK.map((d) => mergedByDay.get(d)).filter(
      (w): w is DailyWorkout => Boolean(w)
    );
    const remainingSchedule = filterRemainingSchedule(mergedSchedule, todayName);
    const gated = enforceRecoveryGate(
      { ...activeSource, focus_id: planFocus, schedule: remainingSchedule },
      health,
      todayName,
      {
        honorExplicitIntensity: Boolean(
          matchesAiPlan && (aiGeneratedPlan as { honor_explicit_intensity?: boolean } | null)?.honor_explicit_intensity
        ),
      }
    );
    return finalizePlanSchedule(gated, targetRace, {
      todayDay: todayName,
      remainingOnly: true,
      maxAutoRest:
        matchesAiPlan && (aiGeneratedPlan as { no_rest_days?: boolean } | null)?.no_rest_days
          ? 0
          : undefined,
    });
  }, [aiGeneratedPlan, planFocus, zones, targetRace, adaptedDays, customizedDays, health, todayName]);

  // Apply and persist a customized or modified single-day workout across customizedDays, focus overrides, AI plan, and user storage
  const applyDayWorkoutOverride = useCallback(
    (day: string, workout: DailyWorkout, targetFocusId: TrainingFocusId = planFocus) => {
      const normDay = normalizeDayName(day, todayName);
      const stamped: DailyWorkout = {
        ...workout,
        day: normDay,
        is_pinned: true,
        user_customized: true,
      };
      setCustomizedDays((prev) => ({
        ...prev,
        [normDay]: stamped,
      }));
      setAdaptedDaysByFocus((prev) => {
        const nextForFocus = {
          ...(prev[targetFocusId] ?? {}),
          [normDay]: stamped,
        };
        if (currentUser) {
          saveUserWorkouts(currentUser.id, targetFocusId, nextForFocus);
        }
        return {
          ...prev,
          [targetFocusId]: nextForFocus,
        };
      });
      setAiGeneratedPlan((prev) => {
        if (!prev) return prev;
        const exists = prev.schedule.some((w) => normalizeDayName(w.day, '') === normDay);
        const updatedSchedule = exists
          ? prev.schedule.map((w) => (normalizeDayName(w.day, '') === normDay ? stamped : w))
          : [...prev.schedule, stamped];
        const sliced = slicePlanToRemainingDays({ ...prev, schedule: updatedSchedule }, todayName);
        return { ...prev, ...sliced };
      });
    },
    [planFocus, todayName, currentUser]
  );

  const handleResetDay = useCallback(
    (day: string) => {
      const normDay = normalizeDayName(day, todayName);
      setCustomizedDays((prev) => {
        const next = { ...prev };
        delete next[normDay];
        return next;
      });
      setAdaptedDaysByFocus((prev) => {
        const nextForFocus = { ...(prev[planFocus] ?? {}) };
        delete nextForFocus[normDay];
        if (currentUser) {
          saveUserWorkouts(currentUser.id, planFocus, nextForFocus);
        }
        return {
          ...prev,
          [planFocus]: nextForFocus,
        };
      });
      notify(`Reset ${normDay} to plan default`, 'info');
    },
    [planFocus, todayName, currentUser, notify]
  );

  const handleToggleDayRest = useCallback(
    (workout: DailyWorkout) => {
      const normDay = normalizeDayName(workout.day, todayName);
      if (workout.workout_type === 'rest') {
        const runWorkout: DailyWorkout = {
          day: normDay,
          name: 'Easy Aerobic Base Run',
          workout_type: 'easy',
          warmup_miles: 0.5,
          main_miles: 3.0,
          cooldown_miles: 0.5,
          distance_miles: 4.0,
          pace_target: `${zones.easy.label} (Conversational Aerobic)`,
          hr_cap: '135–152 bpm',
          description:
            '• Warmup: 0.5 mi gentle jog.\n• Main Set: 3.0 mi comfortable aerobic miles.\n• Cooldown: 0.5 mi easy walk + mobility.',
          injury_prevention_note: 'Athlete-converted active day replacing rest.',
          ai_generated: false,
          is_pinned: true,
          user_customized: true,
          adaptation_reason: `Athlete converted ${normDay} from Rest Day to 4.0 mi Easy Run.`,
        };
        applyDayWorkoutOverride(normDay, runWorkout);
        notify(`${normDay} changed from rest to 4.0 mi easy run`, 'success');
      } else {
        const restWorkout: DailyWorkout = {
          day: normDay,
          name: 'Rest & Mobility Day',
          workout_type: 'rest',
          warmup_miles: 0,
          main_miles: 0,
          cooldown_miles: 0,
          distance_miles: 0,
          pace_target: 'Off (Full Rest)',
          hr_cap: 'Rest',
          description:
            '• Warmup: Off.\n• Main Set: Full rest from running — optional 15 min light mobility.\n• Cooldown: Prioritize hydration & sleep.',
          injury_prevention_note: 'Athlete-selected rest day for dedicated recovery.',
          ai_generated: false,
          is_pinned: true,
          user_customized: true,
          adaptation_reason: `Athlete set ${normDay} as Rest Day.`,
        };
        applyDayWorkoutOverride(normDay, restWorkout);
        notify(`${normDay} set to rest day`, 'info');
      }
    },
    [todayName, zones, applyDayWorkoutOverride, notify]
  );

  // Generate full remaining-week AI training plan from synced watch data & PRs (respects remaining days & customized/pinned overrides)
  const handleGenerateAiPlan = async (customGoal: string, focusOverride?: TrainingFocusId) => {
    const targetFocus = focusOverride ?? planFocus;
    if (focusOverride && focusOverride !== planFocus) {
      setPlanFocus(focusOverride);
    }
    setAiGeneratedPlan(null);
    setAiPlanLoading(true);
    setAiPlanError(null);
    try {
      const res = await fetch('/api/ai/generate-plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          focus_id: targetFocus,
          focus_label: TRAINING_FOCUS_LABELS[targetFocus],
          custom_goal: customGoal,
          today_day: todayName,
          target_race: targetRace,
          customized_days: customizedDays,
          pinned_workouts: Object.values(customizedDays),
          activities: activities.slice(0, 14),
          health,
          fitness,
          zones,
          prs: runnerEfforts,
        }),
      });
      const data = (await res.json()) as {
        plan?: TrainingPlan & { honor_explicit_intensity?: boolean; no_rest_days?: boolean };
        error?: string;
      };
      if (!res.ok || !data.plan) {
        throw new Error(data.error || `Failed to generate AI plan (HTTP ${res.status})`);
      }
      const sliced = slicePlanToRemainingDays(data.plan, todayName);
      setAiGeneratedPlan({
        ...data.plan,
        ...sliced,
        focus_id: targetFocus,
      } as TrainingPlan);
      setAdaptedDaysByFocus((prev) => {
        const currentFocusOverrides = prev[targetFocus] ?? {};
        const preservedPinned = Object.fromEntries(
          Object.entries(currentFocusOverrides).filter(
            ([k, w]) => w?.is_pinned || w?.user_customized || customizedDays[normalizeDayName(k, '')]
          )
        );
        return { ...prev, [targetFocus]: preservedPinned };
      });
      notify(`Generated week plan: ${sliced.title} (${sliced.weekly_mileage} mi remaining)`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to generate AI plan';
      setAiPlanError(msg);
      notify(msg, 'error');
    } finally {
      setAiPlanLoading(false);
    }
  };

  // Generate or modify a single custom AI workout for a specific day (with pinned persistence & client fallback)
  const handleGenerateSingleWorkout = async (day: string, goalPrompt: string) => {
    const requestedNormDay = normalizeDayName(day, todayName);
    setAiWorkoutLoading(true);
    setAiWorkoutDay(requestedNormDay);
    setAiPlanError(null);
    try {
      const res = await fetch('/api/ai/generate-workout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          day: requestedNormDay,
          today_day: todayName,
          goal_prompt: goalPrompt,
          activities: activities.slice(0, 5),
          health,
          fitness,
          zones,
          prs: runnerEfforts,
          current_plan: {
            title: trainingPlan.title,
            weekly_mileage: trainingPlan.weekly_mileage,
            target_race: targetRace,
            schedule: trainingPlan.schedule,
          },
        }),
      });
      const data = (await res.json()) as { workout?: DailyWorkout; error?: string };
      let resolvedWorkout: DailyWorkout;
      if (!res.ok || !data.workout) {
        const parsedLocal = parseDayTargetedPrompt(goalPrompt, requestedNormDay, zones);
        resolvedWorkout = {
          day: parsedLocal.day,
          name: parsedLocal.name,
          workout_type: parsedLocal.workout_type,
          distance_miles: parsedLocal.distance_miles,
          warmup_miles: parsedLocal.warmup_miles,
          main_miles: parsedLocal.main_miles,
          cooldown_miles: parsedLocal.cooldown_miles,
          pace_target: parsedLocal.pace_target,
          hr_cap: parsedLocal.hr_cap,
          description: parsedLocal.description,
          injury_prevention_note: parsedLocal.injury_prevention_note,
          ai_generated: true,
          is_pinned: true,
          user_customized: true,
          adaptation_reason: parsedLocal.reason,
        };
      } else {
        const targetDay = normalizeDayName(data.workout.day || requestedNormDay, requestedNormDay);
        resolvedWorkout = {
          ...data.workout,
          day: targetDay,
          ai_generated: true,
          is_pinned: true,
          user_customized: true,
        };
      }
      applyDayWorkoutOverride(resolvedWorkout.day, resolvedWorkout);
      notify(`Updated ${resolvedWorkout.day}: ${resolvedWorkout.name} (${resolvedWorkout.distance_miles} mi)`, 'success');
    } catch {
      const parsedLocal = parseDayTargetedPrompt(goalPrompt, requestedNormDay, zones);
      const fallbackWorkout: DailyWorkout = {
        day: parsedLocal.day,
        name: parsedLocal.name,
        workout_type: parsedLocal.workout_type,
        distance_miles: parsedLocal.distance_miles,
        warmup_miles: parsedLocal.warmup_miles,
        main_miles: parsedLocal.main_miles,
        cooldown_miles: parsedLocal.cooldown_miles,
        pace_target: parsedLocal.pace_target,
        hr_cap: parsedLocal.hr_cap,
        description: parsedLocal.description,
        injury_prevention_note: parsedLocal.injury_prevention_note,
        ai_generated: true,
        is_pinned: true,
        user_customized: true,
        adaptation_reason: parsedLocal.reason,
      };
      applyDayWorkoutOverride(fallbackWorkout.day, fallbackWorkout);
      notify(`Updated ${fallbackWorkout.day}: ${fallbackWorkout.name} (${fallbackWorkout.distance_miles} mi)`, 'success');
    } finally {
      setAiWorkoutLoading(false);
      setAiWorkoutDay(null);
    }
  };

  // Resilient AI Performance Coach (with Garmlink MCP server-side query tool when connected)
  const handleSendCoachMessage = async (text: string) => {
    const nowTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const userMsg: CoachMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: text,
      timestamp: nowTime,
    };
    const nextHistory = [...coachMessages, userMsg];
    setCoachMessages(nextHistory);
    setCoachSending(true);

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (garmlinkSessionRef.current) {
        headers.Authorization = `Bearer ${garmlinkSessionRef.current}`;
      }

      const planSnapshot = {
        focus_id: planFocus,
        title: trainingPlan.title,
        weekly_mileage: trainingPlan.weekly_mileage,
        schedule: trainingPlan.schedule.map((w) => ({
          day: w.day,
          name: w.name,
          workout_type: w.workout_type,
          distance_miles: w.distance_miles,
          pace_target: w.pace_target,
        })),
      };

      const fmtCoachDur = (sec: number): string => {
        const s = Math.round(Math.max(0, sec));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        return h > 0
          ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
          : `${m}:${String(r).padStart(2, '0')}`;
      };
      const formattedRecentRuns = activities.slice(0, 12).map((a) => {
        const distMi = a.distance_m > 0 ? a.distance_m / 1609.344 : 0;
        const paceS = distMi > 0 && a.duration_s > 0 ? a.duration_s / distMi : 0;
        return {
          date: a.date,
          name: a.name,
          distanceFormatted: distMi > 0 ? `${distMi.toFixed(2)} mi` : '—',
          durationFormatted: a.duration_s > 0 ? fmtCoachDur(a.duration_s) : '—',
          avgPaceFormatted: paceS > 0 ? `${fmtCoachDur(paceS)}/mi` : '—',
          avgHr: a.avg_hr ?? null,
          maxHr: a.max_hr ?? null,
          cadence: a.avg_cadence ?? null,
        };
      });

      const res = await fetch('/api/ai/coach', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          message: text,
          history: nextHistory
            .filter((m) => m.id !== 'welcome' && !m.error)
            .map((m) => ({ role: m.role, content: m.content })),
          context: {
            today: todayName,
            runner_profile: {
              ...runnerProfile,
              name: currentUser?.name || runnerProfile.name,
            },
            garmlink_connected: garmlink.connected,
            synced_activities_count: activities.length,
            recent_activities: formattedRecentRuns,
            health,
            fitness,
            zones,
            prs: runnerEfforts,
            active_prediction: activePrediction,
            volume_4w: garmlinkVolume4w,
            target_race: targetRace,
            customized_days: customizedDays,
            current_plan: planSnapshot,
            training_plan: planSnapshot,
          },
        }),
      });

      const data = (await res.json()) as {
        reply?: string;
        tool_calls?: Array<{ name: string; args: Record<string, unknown> }>;
        garmlink_queries?: string[];
        error?: string;
      };

      if (!res.ok || !data.reply) {
        throw new Error(data.error || `Coach API returned HTTP ${res.status}`);
      }

      const appliedLabels: string[] = [...(data.garmlink_queries ?? [])];

      for (const tc of data.tool_calls ?? []) {
        if (tc.name === 'replace_workout_day') {
          const day = normalizeDayName(String(tc.args.day || todayName), todayName);
          const wType = (tc.args.workout_type as WorkoutType) || 'easy';
          const updated: DailyWorkout = {
            day,
            name: String(tc.args.name || 'AI Workout'),
            workout_type: wType,
            distance_miles: Number(tc.args.distance_miles ?? (wType === 'rest' ? 0 : 4.0)),
            warmup_miles: tc.args.warmup_miles != null ? Number(tc.args.warmup_miles) : undefined,
            main_miles: tc.args.main_miles != null ? Number(tc.args.main_miles) : undefined,
            cooldown_miles: tc.args.cooldown_miles != null ? Number(tc.args.cooldown_miles) : undefined,
            pace_target: String(tc.args.pace_target || zones.easy.label),
            hr_cap: String(tc.args.hr_cap || '< 145 bpm'),
            description: String(tc.args.description || ''),
            injury_prevention_note: String(tc.args.injury_prevention_note || ''),
            ai_generated: true,
            is_pinned: true,
            user_customized: true,
            adaptation_reason: String(tc.args.reason || 'Updated by AI Coach'),
          };
          applyDayWorkoutOverride(day, updated);
          appliedLabels.push(`Updated ${day}: ${updated.name} (${updated.distance_miles} mi)`);
        } else if (tc.name === 'schedule_race_taper') {
          const race_name = String(tc.args.race_name || 'Target Race');
          const race_dist = String(tc.args.race_dist || '5K');
          const race_day = normalizeDayName(String(tc.args.race_day || 'Thursday'), 'Thursday');
          setAiGeneratedPlan(null);
          setTargetRace({ name: race_name, dist: race_dist, day: race_day });
          appliedLabels.push(`Scheduled race-week taper for ${race_name} (${race_dist}) on ${race_day}`);
        }
      }

      if (appliedLabels.length > 0) {
        notify(appliedLabels[0], 'success');
      }

      setCoachMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          content: data.reply || '',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          tool_actions: appliedLabels,
        },
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI Coach error';
      setCoachMessages((prev) => [
        ...prev,
        {
          id: `e-${Date.now()}`,
          role: 'assistant',
          content: msg,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          error: true,
          retryPrompt: text,
        },
      ]);
    } finally {
      setCoachSending(false);
    }
  };

  useEffect(() => {
    if (!mobileNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileNavOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileNavOpen]);

  const navItems: Array<{ id: ActiveTab; label: string; icon: typeof Watch }> = [
    { id: 'watch', label: 'Today', icon: Watch },
    { id: 'practice', label: 'Practice', icon: ClipboardList },
    { id: 'strength', label: 'Strength', icon: Dumbbell },
    { id: 'predictor', label: 'Predict', icon: Gauge },
    // Coach tab paused until summer — run-level coach lives inside each run drawer
  ];

  const activeBreadcrumb =
    navItems.find((n) => n.id === activeTab)?.label ?? 'Today';

  const accountLabel = currentUser?.name || currentUser?.email?.split('@')[0] || 'Sign in';
  const accountRole = garmlink.connected ? 'Garmin' : currentUser ? 'Account' : '';

  return (
    <div className="min-h-screen bg-[#111621] text-[#F8FAFC]">
      {/* Toast Notifications */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed right-4 bottom-20 left-4 z-50 flex flex-col gap-2 sm:left-auto sm:max-w-sm lg:right-6 lg:bottom-6"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`rk-rise-in pointer-events-auto flex items-start justify-between gap-3 rounded-xl border bg-[#222C3D] px-4 py-3 text-xs font-normal shadow-[0_8px_24px_rgba(0,0,0,0.4)] ${
                t.tone === 'success'
                  ? 'border-[#22C55E]/30 text-[#F8FAFC]'
                  : t.tone === 'error'
                    ? 'border-[#EF4444]/35 text-[#F8FAFC]'
                    : 'border-white/[0.11] text-[#F8FAFC]'
              }`}
            >
              <div className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                    t.tone === 'success'
                      ? 'bg-[#22C55E]'
                      : t.tone === 'error'
                        ? 'bg-[#EF4444]'
                        : 'bg-[#94A3B8]'
                  }`}
                />
                <span className="leading-5">{t.message}</span>
              </div>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                aria-label="Dismiss notification"
                className="rk-focus shrink-0 rounded-md p-1 text-[#94A3B8] transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="flex min-h-screen">
        {/* Desktop Sidebar */}
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-white/[0.11] bg-[#0B0F17] lg:flex">
          <div className="flex h-14 items-center gap-2 px-4">
            <span className="h-2 w-2 rounded-full bg-[#1A9FFF]" aria-hidden="true" />
            <span className="text-base font-semibold text-[#F8FAFC] whitespace-nowrap">
              RaceKit
            </span>
          </div>

          <nav className="flex-1 space-y-1 px-3 py-4" aria-label="Primary navigation">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setActiveTab(item.id)}
                  className={`rk-focus flex h-9 w-full items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] whitespace-nowrap ${
                    active
                      ? 'bg-[#222C3D] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                      : 'text-[#CBD5E1] hover:bg-white/[0.04] hover:text-[#F8FAFC]'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${active ? 'text-[#F8FAFC]' : 'text-[#94A3B8]'}`}
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Quiet Athlete Footer */}
          <button
            type="button"
            onClick={() => setAuthModalOpen(true)}
            className="rk-focus w-full border-t border-white/[0.11] px-4 py-4 text-left text-xs transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-white/[0.03]"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-[#F8FAFC]">{accountLabel}</span>
              <span className="shrink-0 font-mono text-xs text-[#94A3B8]">{accountRole}</span>
            </div>
            <div className="mt-1 font-mono text-xs tabular-nums text-[#94A3B8]">
              {garmlinkHealth?.vo2max != null
                ? `VO2max ${garmlinkHealth.vo2max.toFixed(1)}${fitness.critical_speed_pace && fitness.critical_speed_pace !== '—' ? ` · CS ${fitness.critical_speed_pace}` : ''}`
                : garmlink.connected
                  ? 'Garmin Connect synced'
                  : 'Connect Garmin watch'}
            </div>
            {activePrediction.time_s > 0 && (
              <div className="mt-1 font-mono text-xs tabular-nums text-[#94A3B8]">
                {selectedDistance} · <span className="text-[#CBD5E1]">{activePrediction.time_fmt}</span>
              </div>
            )}
          </button>
        </aside>

        {/* Mobile Slide-Over Navigation Drawer */}
        {mobileNavOpen && (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <div
              className="fixed inset-0 bg-black/70 rk-fade-in"
              onClick={() => setMobileNavOpen(false)}
              aria-hidden="true"
            />
            <aside
              role="dialog"
              aria-modal="true"
              aria-label="Navigation menu"
              className="rk-drawer-in relative z-10 flex w-60 flex-col border-r border-white/[0.11] bg-[#0B0F17]"
            >
              <div className="flex h-14 items-center justify-between px-4">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-[#1A9FFF]" aria-hidden="true" />
                  <span className="text-base font-semibold text-[#F8FAFC]">RaceKit</span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileNavOpen(false)}
                  aria-label="Close navigation menu"
                  className="rk-focus rounded-lg p-2 text-[#94A3B8] transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-white/[0.06] hover:text-[#F8FAFC]"
                >
                  <X className="h-4 w-4" strokeWidth={1.5} />
                </button>
              </div>
              <nav className="flex-1 space-y-1 px-3 py-4" aria-label="Mobile navigation">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={active ? 'page' : undefined}
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileNavOpen(false);
                      }}
                      className={`rk-focus flex h-9 w-full items-center gap-2 rounded-lg px-3 text-sm font-medium transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] whitespace-nowrap ${
                        active
                          ? 'bg-[#222C3D] text-[#F8FAFC] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                          : 'text-[#CBD5E1] hover:bg-white/[0.04] hover:text-[#F8FAFC]'
                      }`}
                    >
                      <Icon
                        className={`h-4 w-4 shrink-0 ${active ? 'text-[#F8FAFC]' : 'text-[#94A3B8]'}`}
                        strokeWidth={1.5}
                        aria-hidden="true"
                      />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </nav>
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  setAuthModalOpen(true);
                }}
                className="rk-focus w-full border-t border-white/[0.11] px-4 py-4 text-left text-xs transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-white/[0.03]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-[#F8FAFC]">{accountLabel}</span>
                  <span className="shrink-0 font-mono text-xs text-[#94A3B8]">{accountRole}</span>
                </div>
                <div className="mt-1 font-mono text-xs tabular-nums text-[#94A3B8]">
                  {garmlinkHealth?.vo2max != null
                    ? `VO2max ${garmlinkHealth.vo2max.toFixed(1)}${fitness.critical_speed_pace && fitness.critical_speed_pace !== '—' ? ` · CS ${fitness.critical_speed_pace}` : ''}`
                    : garmlink.connected
                      ? 'Garmin Connect synced'
                      : 'Connect Garmin watch'}
                </div>
                {activePrediction.time_s > 0 && (
                  <div className="mt-1 font-mono text-xs tabular-nums text-[#94A3B8]">
                    {selectedDistance} · <span className="text-[#CBD5E1]">{activePrediction.time_fmt}</span>
                  </div>
                )}
              </button>
            </aside>
          </div>
        )}

        {/* Main Workspace Column */}
        <div className="flex min-w-0 flex-1 flex-col bg-[#111621]">
          {/* Single Slim Top Bar */}
          <header className="sticky top-0 z-40 flex h-14 shrink-0 items-center justify-between gap-4 border-b border-white/[0.11] bg-[#111621] px-4 lg:px-8">
            <div className="flex min-w-0 items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open navigation menu"
                className="rk-focus rounded-lg p-2 text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-white/[0.06] hover:text-[#F8FAFC] lg:hidden"
              >
                <Menu className="h-4 w-4" strokeWidth={1.5} />
              </button>
              <div className="flex items-center gap-2 truncate text-sm">
                <span className="hidden whitespace-nowrap font-normal text-[#94A3B8] sm:inline">
                  RaceKit
                </span>
                <span className="hidden text-[#94A3B8]/60 sm:inline" aria-hidden="true">/</span>
                <span className="truncate font-medium text-[#F8FAFC]">{activeBreadcrumb}</span>
</div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {/* Single Watch Status Control */}
              {garmlink.syncing ? (
                <span className="inline-flex h-8 items-center gap-2 rounded-lg border border-white/[0.11] bg-[#18202E] px-3 text-xs font-medium text-[#F8FAFC] whitespace-nowrap">
                  <RefreshCw className="h-4 w-4 animate-spin text-[#CBD5E1]" strokeWidth={1.5} aria-hidden="true" />
                  <span>Syncing</span>
                </span>
              ) : garmlink.connected && garmlink.tools_discovered.length > 0 ? (
                <button
                  type="button"
                  onClick={() => garminDirectConnected ? void syncFromGarminDirect() : void syncFromGarmlink(null, { triggerRefresh: true })}
                  className="rk-focus inline-flex h-8 items-center gap-2 rounded-lg border border-white/[0.11] bg-[#18202E] px-3 text-xs font-medium text-[#F8FAFC] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] hover:bg-[#222C3D] whitespace-nowrap"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-[#22C55E]" aria-hidden="true" />
                  <span>Sync watch</span>
                </button>
              ) : garmlink.error ? (
                <button
                  type="button"
                  onClick={() => (garminDirectConnected ? void syncFromGarminDirect() : void syncFromGarmlink())}
                  className="rk-focus inline-flex h-8 items-center gap-2 rounded-lg border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-3 text-xs font-medium text-[#F8FAFC] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] hover:bg-[#F59E0B]/20 whitespace-nowrap"
                >
                  <AlertCircle className="h-4 w-4 text-[#F59E0B]" strokeWidth={1.5} aria-hidden="true" />
                  <span>Retry sync</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setGarminDirectModalOpen(true)}
                  className="rk-focus inline-flex h-8 items-center gap-2 rounded-lg border border-white/[0.11] bg-[#18202E] px-3 text-xs font-medium text-[#CBD5E1] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] hover:bg-[#222C3D] hover:text-[#F8FAFC] whitespace-nowrap"
                >
                  <Watch className="h-4 w-4 text-[#94A3B8]" strokeWidth={1.5} aria-hidden="true" />
                  <span>Connect watch</span>
                </button>
              )}

              {/* Account Button */}
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="rk-focus inline-flex h-8 items-center gap-2 rounded-lg border border-white/[0.11] bg-[#18202E] px-3 text-xs font-medium text-[#F8FAFC] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] hover:bg-[#222C3D] whitespace-nowrap"
              >
                <span className="flex h-5 w-5 items-center justify-center rounded bg-[#222C3D] font-mono text-xs text-[#CBD5E1]">
                  {currentUser?.name ? currentUser.name.charAt(0).toUpperCase() : 'A'}
                </span>
                <span className="hidden sm:inline">
                  {currentUser?.name || 'Sign in'}
                </span>
              </button>
</div>
          </header>

          {/* Main Content Viewport */}
          <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 lg:px-8 lg:py-8">
            {activeTab === 'watch' && (
              <WatchSyncView
                garmlink={garmlink}
                health={health}
                liveHealthHistory={healthHistory}
                liveGear={liveGear}
                ownerPasscode={isOwnerUnlocked ? ownerPasscode : undefined}
                activities={displayActivities}
                efforts={runnerEfforts}
                zones={zones}
                onConnectGarmlink={() => setGarminDirectModalOpen(true)}
                onSyncGarmlink={() => garminDirectConnected ? void syncFromGarminDirect() : void syncFromGarmlink(null, { triggerRefresh: true })}
                onDisconnectGarmlink={() => garminDirectConnected ? void handleDisconnectGarminDirect() : void handleDisconnectGarmlink()}
                onImportActivity={(act) =>
                  setActivities((prev) =>
                    [act, ...prev].sort((a, b) => b.date.localeCompare(a.date))
                  )
                }
                onClearActivities={() => {
                  setActivities([]);
                  notify('Cleared synced watch activities', 'info');
                }}
                onUpdateHealth={setHealth}
                onGoToAiPlan={() => setActiveTab('strength')}
                onGoToPredict={() => setActiveTab('predictor')}
                onAskCoach={(prompt) => {
                  setCoachDraft(prompt);
                  setActiveTab('coach');
                }}
                onNotify={notify}
              />
            )}

            {activeTab === 'practice' && (
              <SoloPracticeView
                activities={displayActivities}
                health={health}
                healthHistory={healthHistory}
                fitness={fitness}
                zones={zones}
                userKey={currentUser?.id ?? (isOwnerUnlocked ? 'owner' : 'guest')}
                onNotify={notify}
              />
            )}

            {activeTab === 'strength' && (
              <StrengthDayView
                activities={garmlinkActivities}
                strengthActivities={strengthActivities}
                strengthHistory={strengthHistory}
                health={garmlinkHealth}
                userKey={currentUser?.id ?? (isOwnerUnlocked ? 'owner' : 'guest')}
                onNotify={notify}
              />
            )}

            {activeTab === 'predictor' && (
              <RacePredictorView
                connected={garmlink.connected || garmlinkActivities.length > 0 || garmlinkPersonalRecords.length > 0}
                syncing={garmlink.syncing}
                lastSyncedAt={garmlink.last_synced_at}
                activities={garmlinkActivities}
                personalRecords={garmlinkPersonalRecords}
                health={garmlinkHealth}
                vo2maxDisplay={garmlinkHealth?.vo2max_display ?? null}
                vo2maxPrecise={garmlinkHealth?.vo2max_precise ?? null}
                vo2maxHistory={garmlinkVo2maxHistory}
                volume4w={garmlinkVolume4w}
                garminPredictions={garmlinkHealth?.garmin_race_predictions ?? null}
                selectedDistance={selectedDistance}
                onSelectDistance={setSelectedDistance}
                onSyncGarmlink={() => garminDirectConnected ? void syncFromGarminDirect() : void syncFromGarmlink(null, { triggerRefresh: true })}
                onConnectGarmlink={() => setGarminDirectModalOpen(true)}
              />
            )}

            {activeTab === 'coach' && (
              <AiCoachView
                messages={coachMessages}
                sending={coachSending}
                garmlink={garmlink}
                activities={displayActivities}
                health={health}
                fitness={fitness}
                zones={zones}
                predictions={allPredictions}
                efforts={runnerEfforts}
                draft={coachDraft}
                onChangeDraft={setCoachDraft}
                onSendMessage={handleSendCoachMessage}
              />
            )}
          </main>
        </div>
      </div>
      <GarminDirectModal
        isOpen={garminDirectModalOpen}
        connected={garminDirectConnected}
        signedIn={Boolean(currentUser && !currentUser.is_demo)}
        onClose={() => setGarminDirectModalOpen(false)}
        onConnectKey={handleConnectGarminDirectKey}
        onDisconnect={handleDisconnectGarminDirect}
        onFallbackGarmlink={() => void handleConnectGarmlink()}
      />
      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        currentUser={currentUser}
        onUserAuthenticated={(user) => {
          setDemoMode(false);
          setCurrentUser(user);
          try {
            localStorage.setItem('racekit_active_session', JSON.stringify(user));
          } catch {}
          const userWorkouts = loadUserWorkouts(user.id, planFocus);
          if (Object.keys(userWorkouts).length > 0) {
            setAdaptedDaysByFocus((prev) => ({ ...prev, [planFocus]: userWorkouts }));
          }
          const userTarget = loadUserTargetRace(user.id);
          if (userTarget) setTargetRace(userTarget);
          const userPRs = loadUserPRs(user.id);
          setEfforts(userPRs && userPRs.length > 0 ? userPRs : []);
          const userTelemetry = loadUserTelemetry(user.id);
          setHealth(userTelemetry?.health ?? null);
          setActivities(userTelemetry?.activities && userTelemetry.activities.length > 0 ? userTelemetry.activities : []);
          if (!userTelemetry?.health) {
            setHealthHistory([]);
            setLiveGear(null);
            setStrengthActivities([]);
            setStrengthHistory([]);
          }
          notify(`Signed in as ${user.name}`, 'success');
          if (!loadUserGarminSealedKey(user.id) && !garminDirectConnectedRef.current) {
            void syncFromGarmlink();
          }
        }}
        onSignOut={async () => {
          await signOutUser();
          try {
            await fetch('/api/garmin/disconnect', { method: 'POST', credentials: 'same-origin' });
          } catch {}
          setGarminDirectConnected(false);
          garminDirectConnectedRef.current = false;
          restoredGarminUidRef.current = null;
          await clearGarmlinkClientState(true);
          setDemoMode(false);
          setCurrentUser(null);
          setOwnerPasscode('');
          setIsOwnerUnlocked(false);
          try {
            localStorage.removeItem('racekit_owner_passcode');
            localStorage.removeItem('racekit_active_session');
            localStorage.removeItem('racekit_runner_profile');
            localStorage.removeItem(STORAGE_KEY);
            localStorage.removeItem(HEALTH_HISTORY_KEY);
          } catch {}
          setRunnerProfile({
            name: 'Guest Runner',
            units: 'mi',
            benchmark_dist_m: 5000,
            benchmark_label: '5K',
            benchmark_time_s: 1200,
            benchmark_time_fmt: '20:00',
            vdot: 50.0,
            weekly_miles: 20,
            primary_focus: 'track_mid',
            is_owner: false,
            onboarded: false,
          });
          setHealth(null);
          setActivities([]);
          setEfforts([]);
          setCustomizedDays({});
          setAdaptedDaysByFocus({
            track_mid: {},
            track_long: {},
            xc: {},
            half_marathon: {},
            base_building: {},
          });
          notify('Signed out and cleared local telemetry', 'info');
        }}
      />
</div>
  );
}
