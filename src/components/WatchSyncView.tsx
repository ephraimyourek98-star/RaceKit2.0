import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ChevronRight,
  Link2,
  Moon,
  RefreshCw,
  Search,
  Sparkles,
  Trophy,
  Upload,
  Watch,
} from 'lucide-react';
import { MetricInfoPopover } from './MetricInfoPopover';
import {
  DailyHealthRollupCard,
  GarminPhysiologyCard,
  TrainingReadinessCard,
  ZoneRows,
} from './GarminLiveCards';
import { RunDetailDrawer } from './RunDetailDrawer';
import { formatTime } from '../lib/predictionEngine';
import { analyzeRun } from '../lib/runAnalysis';
import { isRunningActivityType, parseWatchActivityFile } from '../lib/watchData';
import type { GarmlinkGearItem, GarmlinkHistoryDay } from '../lib/watchData';
import type {
  Effort,
  GarmlinkSyncMeta,
  HealthSnapshot,
  HrvStatus,
  TrainingZones,
  WatchActivity,
} from '../lib/types';

interface HealthDetailRecord {
  date: string;
  vo2max: number | null;
  resting_hr: number | null;
  resting_hr_avg_7d?: number | null;
  body_battery: number | null;
  bb_highest?: number | null;
  bb_at_wake?: number | null;
  bb_charged?: number | null;
  bb_drained?: number | null;
  sleep_score: number | null;
  sleep_seconds: number | null;
  sleep_hours: number | null;
  sleep_time_fmt?: string | null;
  deep_sleep_s: number | null;
  light_sleep_s: number | null;
  rem_sleep_s: number | null;
  awake_sleep_s: number | null;
  deep_min?: number | null;
  light_min?: number | null;
  rem_min?: number | null;
  awake_min?: number | null;
  sleep_scores_breakdown?: Record<string, string>;
  spo2_avg?: number | null;
  respiration_avg?: number | null;
  sleep_stress_avg?: number | null;
  hrv_last_night: number | null;
  hrv_weekly_avg: number | null;
  hrv_status: HrvStatus | null;
  hrv_baseline_low: number | null;
  hrv_baseline_high: number | null;
  load_aerobic_low: number | null;
  load_aerobic_low_min: number | null;
  load_aerobic_low_max: number | null;
  load_aerobic_high: number | null;
  load_aerobic_high_min: number | null;
  load_aerobic_high_max: number | null;
  load_anaerobic: number | null;
  load_anaerobic_min: number | null;
  load_anaerobic_max: number | null;
  training_balance_feedback: string;
  training_status_phrase: string;
  acwr_ratio: number | null;
  acwr_status: string;
  acute_load: number | null;
  chronic_load: number | null;
  source: string;
  synced_at: string;
}

interface WatchSyncViewProps {
  garmlink: GarmlinkSyncMeta;
  health: HealthSnapshot | null;
  liveHealthHistory?: GarmlinkHistoryDay[];
  liveGear?: GarmlinkGearItem[] | null;
  ownerPasscode?: string;
  activities: WatchActivity[];
  efforts?: Effort[];
  zones?: TrainingZones | null;
  isDemoMode?: boolean;
  onExploreDemo?: () => void;
  onConnectGarmlink: () => void;
  onSyncGarmlink: () => void;
  onDisconnectGarmlink: () => void;
  onImportActivity: (act: WatchActivity) => void;
  onClearActivities: () => void;
  onUpdateHealth: (next: HealthSnapshot | null) => void;
  onGoToAiPlan: () => void;
  onGoToPredict?: () => void;
  onAskCoach?: (prompt: string) => void;
  onNotify: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

type SubTab = 'today' | 'runs' | 'health' | 'fitness';
type RunFilter = 'all' | 'hard' | 'easy' | 'short';
type UnitSystem = 'us' | 'metric';

function get30DayCalendar(endDateStr: string): string[] {
  const dates: string[] = [];
  const parts = endDateStr.split('-').map(Number);
  const end = new Date(Date.UTC(parts[0] || 2026, (parts[1] || 11) - 1, parts[2] || 23));
  for (let i = 29; i >= 0; i--) {
    const d = new Date(end);
    d.setUTCDate(end.getUTCDate() - i);
    dates.push(d.toISOString().slice(0, 10));
  }
  return dates;
}

function prettyPhrase(s: string | null | undefined): string {
  if (!s) return '—';
  return s
    .replace(/_\d+$/, '')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function WatchSyncView({
  garmlink,
  health,
  activities,
  efforts = [],
  zones = null,
  isDemoMode = false,
  onExploreDemo,
  onConnectGarmlink,
  onSyncGarmlink,
  onDisconnectGarmlink,
  liveHealthHistory,
  liveGear = null,
  ownerPasscode,
  onImportActivity,
  onGoToAiPlan,
  onGoToPredict,
  onAskCoach,
  onNotify,
}: WatchSyncViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [subTab, setSubTab] = useState<SubTab>('today');
  const [unitSystem, setUnitSystem] = useState<UnitSystem>('us');
  const [selectedDate, setSelectedDate] = useState<string>(() => health?.date ?? new Date().toISOString().slice(0, 10));
  const [bridgeHistory, setHealthHistory] = useState<HealthDetailRecord[]>([]);
  const [selectedRun, setSelectedRun] = useState<WatchActivity | null>(null);
  const [runFilter, setRunFilter] = useState<RunFilter>('all');
  const [runQuery, setRunQuery] = useState('');
  const [warningsExpanded, setWarningsExpanded] = useState(false);
  const [gearList, setGearList] = useState<
    Array<{
      gear_id: string;
      name: string;
      brand: string;
      model: string;
      type: string;
      category: string;
      distance_m: number;
      distance_miles: number;
      max_distance_miles: number;
      percent_worn: number;
      status: string;
      date_added: string;
    }>
  >([]);

  useEffect(() => {
    if (health?.date) setSelectedDate(health.date);
  }, [health?.date]);

  useEffect(() => {
    if (garmlink.sync_source !== 'local_bridge') {
      setGearList([]);
      return;
    }
    let active = true;
    const headers: Record<string, string> = ownerPasscode ? { 'x-owner-passcode': ownerPasscode } : {};
    fetch('/api/garmlink/gear', { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && Array.isArray(data)) setGearList(data);
      })
      .catch(() => {
        if (active) setGearList([]);
      });
    return () => {
      active = false;
    };
  }, [garmlink.sync_source, garmlink.last_synced_at, ownerPasscode]);

  useEffect(() => {
    if (garmlink.sync_source !== 'local_bridge') {
      setHealthHistory([]);
      return;
    }
    let active = true;
    const headers: Record<string, string> = ownerPasscode ? { 'x-owner-passcode': ownerPasscode } : {};
    fetch('/api/garmlink/health', { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: HealthDetailRecord[] | null) => {
        if (active && Array.isArray(data)) setHealthHistory(data);
      })
      .catch(() => {
        if (active) setHealthHistory([]);
      });
    return () => {
      active = false;
    };
  }, [garmlink.sync_source, garmlink.last_synced_at, ownerPasscode]);

  const snapshotRecord: HealthDetailRecord | null = health
    ? {
        date: health.date,
        vo2max: health.vo2max ?? null,
        resting_hr: health.resting_hr ?? null,
        resting_hr_avg_7d: health.resting_hr_avg_7d ?? null,
        body_battery: health.body_battery ?? null,
        bb_highest: health.bb_highest ?? null,
        bb_at_wake: health.bb_at_wake ?? null,
        bb_charged: health.bb_charged ?? null,
        bb_drained: health.bb_drained ?? null,
        sleep_score: health.sleep_score ?? null,
        sleep_seconds:
          health.sleep_seconds ?? (health.sleep_hours != null ? Math.round(health.sleep_hours * 3600) : null),
        sleep_hours: health.sleep_hours ?? null,
        sleep_time_fmt: health.sleep_time_fmt ?? null,
        deep_sleep_s: health.deep_sleep_s ?? (health.deep_min != null ? health.deep_min * 60 : null),
        light_sleep_s: health.light_sleep_s ?? (health.light_min != null ? health.light_min * 60 : null),
        rem_sleep_s: health.rem_sleep_s ?? (health.rem_min != null ? health.rem_min * 60 : null),
        awake_sleep_s: health.awake_sleep_s ?? (health.awake_min != null ? health.awake_min * 60 : null),
        deep_min: health.deep_min ?? null,
        light_min: health.light_min ?? null,
        rem_min: health.rem_min ?? null,
        awake_min: health.awake_min ?? null,
        sleep_scores_breakdown: health.sleep_scores_breakdown,
        spo2_avg: health.spo2_avg ?? health.spo2_avg_sleep ?? null,
        respiration_avg: health.respiration_avg ?? health.respiration_avg_sleep ?? null,
        sleep_stress_avg: health.sleep_stress_avg ?? null,
        hrv_last_night: health.hrv_last_night ?? null,
        hrv_weekly_avg: health.hrv_weekly_avg ?? null,
        hrv_status: health.hrv_status ?? null,
        hrv_baseline_low: health.hrv_baseline_low ?? null,
        hrv_baseline_high: health.hrv_baseline_high ?? null,
        load_aerobic_low: health.load_aerobic_low ?? null,
        load_aerobic_low_min: health.load_aerobic_low_min ?? null,
        load_aerobic_low_max: health.load_aerobic_low_max ?? null,
        load_aerobic_high: health.load_aerobic_high ?? null,
        load_aerobic_high_min: health.load_aerobic_high_min ?? null,
        load_aerobic_high_max: health.load_aerobic_high_max ?? null,
        load_anaerobic: health.load_anaerobic ?? null,
        load_anaerobic_min: health.load_anaerobic_min ?? null,
        load_anaerobic_max: health.load_anaerobic_max ?? null,
        training_balance_feedback: health.training_balance_feedback ?? '',
        training_status_phrase: health.training_status_phrase ?? '',
        acwr_ratio: health.acwr_ratio ?? null,
        acwr_status: health.acwr_status ?? '',
        acute_load: health.acute_load ?? null,
        chronic_load: health.chronic_load ?? null,
        source: health.source,
        synced_at: health.synced_at,
      }
    : null;

  const healthHistory: HealthDetailRecord[] =
    liveHealthHistory && liveHealthHistory.length > 0
      ? liveHealthHistory.map((night) => {
          const isSnapshotDay = snapshotRecord?.date === night.date;
          const measured = Object.fromEntries(Object.entries(night).filter(([, v]) => v !== null));
          // Only attach snapshot-level metrics (VO2max, load targets, BB, ACWR) to the snapshot day itself.
          return {
            date: night.date,
            vo2max: isSnapshotDay ? (snapshotRecord?.vo2max ?? null) : null,
            resting_hr: night.resting_hr ?? (isSnapshotDay ? (snapshotRecord?.resting_hr ?? null) : null),
            resting_hr_avg_7d: isSnapshotDay ? (snapshotRecord?.resting_hr_avg_7d ?? null) : null,
            body_battery: isSnapshotDay ? (snapshotRecord?.body_battery ?? null) : null,
            bb_highest: isSnapshotDay ? (snapshotRecord?.bb_highest ?? null) : null,
            bb_at_wake: isSnapshotDay ? (snapshotRecord?.bb_at_wake ?? null) : null,
            bb_charged: isSnapshotDay ? (snapshotRecord?.bb_charged ?? null) : null,
            bb_drained: isSnapshotDay ? (snapshotRecord?.bb_drained ?? null) : null,
            sleep_score: night.sleep_score,
            sleep_seconds: night.sleep_seconds,
            sleep_hours: night.sleep_hours,
            sleep_time_fmt: night.sleep_time_fmt,
            deep_sleep_s: night.deep_sleep_s,
            light_sleep_s: night.light_sleep_s,
            rem_sleep_s: night.rem_sleep_s,
            awake_sleep_s: night.awake_sleep_s,
            deep_min: night.deep_min,
            light_min: night.light_min,
            rem_min: night.rem_min,
            awake_min: night.awake_min,
            sleep_scores_breakdown: isSnapshotDay ? snapshotRecord?.sleep_scores_breakdown : undefined,
            spo2_avg: night.spo2_avg,
            respiration_avg: night.respiration_avg,
            sleep_stress_avg: night.sleep_stress_avg,
            hrv_last_night: night.hrv_last_night,
            hrv_weekly_avg: night.hrv_weekly_avg,
            hrv_status: (night.hrv_status ?? (isSnapshotDay ? snapshotRecord?.hrv_status : null)) as HrvStatus | null,
            hrv_baseline_low: night.hrv_baseline_low ?? (isSnapshotDay ? (snapshotRecord?.hrv_baseline_low ?? null) : null),
            hrv_baseline_high: night.hrv_baseline_high ?? (isSnapshotDay ? (snapshotRecord?.hrv_baseline_high ?? null) : null),
            load_aerobic_low: isSnapshotDay ? (snapshotRecord?.load_aerobic_low ?? null) : null,
            load_aerobic_low_min: isSnapshotDay ? (snapshotRecord?.load_aerobic_low_min ?? null) : null,
            load_aerobic_low_max: isSnapshotDay ? (snapshotRecord?.load_aerobic_low_max ?? null) : null,
            load_aerobic_high: isSnapshotDay ? (snapshotRecord?.load_aerobic_high ?? null) : null,
            load_aerobic_high_min: isSnapshotDay ? (snapshotRecord?.load_aerobic_high_min ?? null) : null,
            load_aerobic_high_max: isSnapshotDay ? (snapshotRecord?.load_aerobic_high_max ?? null) : null,
            load_anaerobic: isSnapshotDay ? (snapshotRecord?.load_anaerobic ?? null) : null,
            load_anaerobic_min: isSnapshotDay ? (snapshotRecord?.load_anaerobic_min ?? null) : null,
            load_anaerobic_max: isSnapshotDay ? (snapshotRecord?.load_anaerobic_max ?? null) : null,
            training_balance_feedback: isSnapshotDay ? (snapshotRecord?.training_balance_feedback ?? '') : '',
            training_status_phrase: isSnapshotDay ? (snapshotRecord?.training_status_phrase ?? '') : '',
            acwr_ratio: isSnapshotDay ? (snapshotRecord?.acwr_ratio ?? null) : null,
            acwr_status: isSnapshotDay ? (snapshotRecord?.acwr_status ?? '') : '',
            acute_load: isSnapshotDay ? (snapshotRecord?.acute_load ?? null) : null,
            chronic_load: isSnapshotDay ? (snapshotRecord?.chronic_load ?? null) : null,
            source: night.source,
            ...(isSnapshotDay ? measured : {}),
            synced_at: snapshotRecord?.synced_at ?? `${night.date}T12:00:00Z`,
          } as HealthDetailRecord;
        })
      : bridgeHistory;

  const activeRecord =
    healthHistory.find((h) => h.date === selectedDate) || snapshotRecord || healthHistory[0] || null;

  const isLatestRecord =
    healthHistory.length === 0 || !activeRecord || activeRecord.date === healthHistory[0]?.date;
  const liveSpo2 = health?.spo2_avg_sleep ?? health?.spo2_avg ?? null;
  const sleepSpo2 = activeRecord?.spo2_avg ?? (isLatestRecord ? liveSpo2 : null);

  const processFile = async (file: File) => {
    try {
      const text = await file.text();
      const imported = parseWatchActivityFile(text, file.name);
      onImportActivity(imported);
      onNotify(
        `Imported "${imported.name}" (${(imported.distance_m / 1609.344).toFixed(2)} mi).`,
        'success'
      );
      setSelectedRun(imported);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not read that activity file.', 'error');
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await processFile(file);
      e.target.value = '';
    }
  };

  const formatDist = (distM: number) =>
    unitSystem === 'metric' ? `${(distM / 1000).toFixed(2)} km` : `${(distM / 1609.344).toFixed(2)} mi`;

  const formatPaceUnit = (durationS: number, distM: number) => {
    if (distM <= 10 || durationS <= 0) return '—';
    const denom = unitSystem === 'metric' ? distM / 1000 : distM / 1609.344;
    const paceS = durationS / denom;
    const m = Math.floor(paceS / 60);
    const s = Math.round(paceS % 60);
    const sec = s === 60 ? 0 : s;
    const min = s === 60 ? m + 1 : m;
    return `${min}:${sec.toString().padStart(2, '0')}${unitSystem === 'metric' ? '/km' : '/mi'}`;
  };

  const formatElev = (gainFt?: number | null) => {
    if (gainFt == null || Number.isNaN(gainFt) || gainFt <= 0) return '—';
    return unitSystem === 'metric' ? `+${Math.round(gainFt * 0.3048)} m` : `+${Math.round(gainFt)} ft`;
  };

  // Keep the Runs tab focused on running activities (exclude 0-distance strength workouts etc.)
  const runningActivities = useMemo(
    () => activities.filter((a) => isRunningActivityType(a.activity_type)),
    [activities]
  );

  // Precompute run debrief metadata for snappy filters and row verdict labels
  const analyzedRuns = useMemo(
    () =>
      runningActivities.map((a) => ({
        activity: a,
        debrief: analyzeRun(a, { health, zones, allActivities: runningActivities }),
      })),
    [runningActivities, health, zones]
  );

  const filteredRuns = useMemo(() => {
    const q = runQuery.trim().toLowerCase();
    return analyzedRuns.filter(({ activity, debrief }) => {
      if (runFilter !== 'all' && debrief.filterGroup !== runFilter) return false;
      if (q && !activity.name.toLowerCase().includes(q) && !activity.date.includes(q) && !debrief.categoryLabel.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [analyzedRuns, runFilter, runQuery]);

  const totalDistM = runningActivities.reduce((acc, a) => acc + a.distance_m, 0);
  const totalDurS = runningActivities.reduce((acc, a) => acc + a.duration_s, 0);
  const totalElevFt = runningActivities.reduce((acc, a) => acc + (a.elevation_gain_ft ?? 0), 0);
  const hrRuns = runningActivities.filter((a) => a.avg_hr != null && a.avg_hr > 0);
  const avgRunHr =
    hrRuns.length > 0 ? Math.round(hrRuns.reduce((s, a) => s + (a.avg_hr ?? 0), 0) / hrRuns.length) : null;

  const activeGearList = liveGear !== null ? liveGear : gearList;

  const baselineLow = activeRecord?.hrv_baseline_low ?? snapshotRecord?.hrv_baseline_low ?? null;
  const baselineHigh = activeRecord?.hrv_baseline_high ?? snapshotRecord?.hrv_baseline_high ?? null;
  const hasHrvBaseline = baselineLow != null && baselineHigh != null;
  const isHrvLow = Boolean(
    activeRecord?.hrv_last_night != null && baselineLow != null && activeRecord.hrv_last_night < baselineLow
  );
  const hrvDropMs =
    activeRecord?.hrv_last_night != null && baselineLow != null && activeRecord.hrv_last_night < baselineLow
      ? Math.round(baselineLow - activeRecord.hrv_last_night)
      : 0;

  const lowAerobic = activeRecord?.load_aerobic_low ?? null;
  const highAerobic = activeRecord?.load_aerobic_high ?? null;
  const anaerobic = activeRecord?.load_anaerobic ?? null;
  const lowMin = activeRecord?.load_aerobic_low_min ?? null;
  const lowMax = activeRecord?.load_aerobic_low_max ?? null;
  const highMin = activeRecord?.load_aerobic_high_min ?? null;
  const highMax = activeRecord?.load_aerobic_high_max ?? null;
  const anaMin = activeRecord?.load_anaerobic_min ?? null;
  const anaMax = activeRecord?.load_anaerobic_max ?? null;
  const isLowShortage =
    activeRecord?.training_balance_feedback === 'AEROBIC_LOW_SHORTAGE' ||
    (lowAerobic != null && lowMin != null && lowAerobic < lowMin);

  const hasAnyData = Boolean(health || activities.length > 0);

  // Calm editorial daily headline
  const heroHeadline = !health
    ? 'Your running journal, stripped of noise.'
    : isHrvLow
      ? 'Keep today easy and let recovery catch up.'
      : (health.body_battery ?? 50) >= 75 && (health.sleep_score ?? 75) >= 75
        ? 'Recovered and ready to press.'
        : isLowShortage
          ? 'Steady aerobic miles pay off most today.'
          : 'Balanced load. Stay consistent.';

  const heroSub = !health
    ? 'Connect Garmin Connect or try sample data to explore clickable run debriefs, health trends, and pace predictions.'
    : isHrvLow
      ? `Overnight HRV is ${activeRecord?.hrv_last_night} ms (${hrvDropMs} ms below your ${
          hasHrvBaseline ? `${baselineLow}–${baselineHigh}` : baselineLow
        } ms baseline). Favor Zone 2 or rest.`
      : `Snapshot from ${activeRecord?.date ?? health.date}${
          runningActivities.length > 0 ? ` · ${runningActivities.length} runs synced` : ''
        }${isDemoMode ? ' · Sample preview' : ''}.`;

  const navTabs: Array<{ id: SubTab; label: string }> = [
    { id: 'today', label: 'Today' },
    { id: 'runs', label: `Runs${runningActivities.length > 0 ? ` · ${runningActivities.length}` : ''}` },
    { id: 'health', label: 'Health' },
    { id: 'fitness', label: 'Fitness & Gear' },
  ];

  // Shared clean clickable run row
  const renderRunRow = ({ activity, debrief }: { activity: WatchActivity; debrief: ReturnType<typeof analyzeRun> }) => {
    const verdictDot =
      debrief.verdict === 'Strong' || debrief.verdict === 'Easy Win'
        ? '#34C77B'
        : debrief.verdict === 'Push Carefully'
          ? '#F0A535'
          : '#A1A1AA';

    return (
      <button
        key={activity.id}
        type="button"
        onClick={() => setSelectedRun(activity)}
        data-testid={`run-row-${activity.id}`}
        className="group flex w-full items-center justify-between gap-4 py-4 px-2 -mx-2 rounded-xl text-left transition-colors hover:bg-white/[0.035] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#FF5A36]"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
            <span className="truncate text-[14.5px] font-semibold tracking-tight text-[#F5F5F7] group-hover:text-white">
              {activity.name}
            </span>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-[#A1A1AA]">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: verdictDot }} />
              {debrief.categoryLabel}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#71717A] tabular-nums">
            <span>{activity.date}</span>
            <span>·</span>
            <span>{formatTime(activity.duration_s)}</span>
            {activity.avg_hr != null && (
              <>
                <span>·</span>
                <span>{activity.avg_hr} bpm</span>
              </>
            )}
            {activity.elevation_gain_ft > 0 && (
              <>
                <span>·</span>
                <span>{formatElev(activity.elevation_gain_ft)}</span>
              </>
            )}
            {activity.avg_cadence != null && (
              <>
                <span>·</span>
                <span className="hidden sm:inline">{activity.avg_cadence} spm</span>
              </>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-4">
          <div className="text-right">
            <div className="font-mono text-[15px] font-semibold tabular-nums text-[#F5F5F7]">
              {formatDist(activity.distance_m)}
            </div>
            <div className="font-mono text-xs tabular-nums text-[#A1A1AA]">
              {formatPaceUnit(activity.duration_s, activity.distance_m)}
            </div>
          </div>
          <div className="hidden sm:flex flex-col items-end w-10">
            <span className="font-mono text-xs font-semibold tabular-nums text-[#D4D4D8]">
              {debrief.score}
            </span>
            <span className="text-[10px] text-[#52525B]">score</span>
          </div>
          <ChevronRight className="h-4 w-4 text-[#52525B] transition-transform group-hover:translate-x-0.5 group-hover:text-[#F5F5F7]" />
        </div>
      </button>
    );
  };

  // Deduplicated PRs for Fitness tab
  const dedupedPrs = useMemo(() => {
    const seen = new Set<string>();
    const out: Effort[] = [];
    const is1k = (x: Effort) => Math.abs(x.distance_m - 1000) < 1 || /\b1\s?k\b/i.test(x.label);
    const isEst = (x: Effort) => /estimat/i.test(`${x.label} ${x.source ?? ''} ${x.id ?? ''}`);
    const hasVerified1k = efforts.some((x) => x.source === 'garmlink_pr' && is1k(x) && !isEst(x));
    for (const e of efforts) {
      if (hasVerified1k && is1k(e) && isEst(e)) continue;
      const l = e.label.toLowerCase().trim();
      const key = l === 'mile' || l === '1 mile' || Math.abs(e.distance_m - 1609.344) < 1 ? '1_mile' : l;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(l === 'mile' ? { ...e, label: '1 Mile' } : e);
      }
    }
    return out;
  }, [efforts]);

  const calendarDates = useMemo(
    () => get30DayCalendar(health?.date ?? new Date().toISOString().slice(0, 10)),
    [health?.date]
  );

  return (
    <div className="space-y-8">
      <input
        ref={fileInputRef}
        type="file"
        accept=".gpx,.tcx,.json"
        onChange={handleFileChange}
        className="hidden"
        aria-label="Import watch activity file"
      />

      {/* ── Editorial Hero Header (No duplicate command bars) ── */}
      <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl">
          <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-[#71717A]">
            <span>{isDemoMode ? 'Sample Athlete Preview' : 'Daily Brief'}</span>
            {health?.date && (
              <>
                <span className="text-white/20">·</span>
                <span className="font-mono font-normal tracking-normal normal-case">{health.date}</span>
              </>
            )}
            {garmlink.connected && !isDemoMode && (
              <>
                <span className="text-white/20">·</span>
                <span
                  className={`normal-case tracking-normal font-medium ${
                    garmlink.sync_source === 'garmlink_live' ? 'text-[#34C77B]' : 'text-[#F0A535]'
                  }`}
                >
                  {garmlink.sync_source === 'garmlink_live' ? 'Garmlink live' : 'Local cache'}
                </span>
                {garmlink.sync_source === 'garmlink_live' && (
                  <button
                    type="button"
                    onClick={onDisconnectGarmlink}
                    className="ml-1 text-[#71717A] normal-case tracking-normal font-normal underline decoration-white/20 underline-offset-2 transition-colors hover:text-[#F5F5F7]"
                  >
                    Disconnect
                  </button>
                )}
              </>
            )}
          </div>
          <h1 className="mt-2 font-editorial text-4xl sm:text-[46px] font-normal leading-[1.06] tracking-[-0.02em] text-[#F5F5F7]">
            {heroHeadline}
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-[#A1A1AA]">{heroSub}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Unit Switch */}
          <div
            className="inline-flex items-center rounded-full border border-white/[0.08] bg-[#131316] p-0.5 text-xs font-medium"
            role="group"
            aria-label="Distance units"
          >
            <button
              type="button"
              onClick={() => setUnitSystem('us')}
              className={`rounded-full px-3 py-1 transition-colors ${
                unitSystem === 'us' ? 'bg-white/[0.12] text-[#F5F5F7]' : 'text-[#71717A] hover:text-[#F5F5F7]'
              }`}
            >
              mi
            </button>
            <button
              type="button"
              onClick={() => setUnitSystem('metric')}
              className={`rounded-full px-3 py-1 transition-colors ${
                unitSystem === 'metric' ? 'bg-white/[0.12] text-[#F5F5F7]' : 'text-[#71717A] hover:text-[#F5F5F7]'
              }`}
            >
              km
            </button>
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.09] bg-[#131316] px-3.5 py-1.5 text-xs font-medium text-[#D4D4D8] transition-colors hover:border-white/20 hover:text-white"
          >
            <Upload className="h-3.5 w-3.5 text-[#A1A1AA]" />
            <span>Import GPX / TCX</span>
          </button>

          {!garmlink.connected && (
            <button
              type="button"
              onClick={onConnectGarmlink}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#FF5A36] px-4 py-1.5 text-xs font-semibold text-[#0A0A0B] transition-opacity hover:opacity-90"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>Connect Garmin</span>
            </button>
          )}
        </div>
      </header>

      {/* ── Clean Underline Sub-Navigation ── */}
      <nav
        className="flex items-center gap-7 overflow-x-auto overflow-y-hidden border-b border-white/[0.08]"
        style={{ scrollbarWidth: 'none' }}
        aria-label="Overview sections"
      >
        {navTabs.map((t) => {
          const active = subTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`relative whitespace-nowrap pb-3 text-[13.5px] font-medium transition-colors ${
                active ? 'text-[#F5F5F7]' : 'text-[#71717A] hover:text-[#D4D4D8]'
              }`}
            >
              {t.label}
              {active && (
                <span className="absolute right-0 bottom-0 left-0 h-[2px] rounded-full bg-[#FF5A36]" />
              )}
            </button>
          );
        })}
      </nav>

      {/* ── Garmlink Sync Error Banner (actionable, never silently hidden) ── */}
      {garmlink.error && (
        <section
          role="alert"
          data-testid="garmlink-error-banner"
          className="flex flex-col gap-3 rounded-2xl border border-[#FF5A36]/30 bg-[#FF5A36]/[0.07] px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-3 min-w-0">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#FF8A70]" />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#F5F5F7]">Garmlink Sync Issue</div>
              <p className="mt-0.5 text-xs leading-relaxed text-[#D4D4D8] break-words">
                {garmlink.error}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={garmlink.syncing}
              onClick={onSyncGarmlink}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.14] bg-white/[0.06] px-3.5 py-1.5 text-xs font-medium text-[#F5F5F7] transition-colors hover:bg-white/[0.12] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${garmlink.syncing ? 'animate-spin' : ''}`} />
              <span>Retry</span>
            </button>
            <button
              type="button"
              disabled={garmlink.syncing}
              onClick={onConnectGarmlink}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#FF5A36] px-3.5 py-1.5 text-xs font-semibold text-[#0A0A0B] transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <Link2 className="h-3 w-3" />
              <span>Reconnect</span>
            </button>
          </div>
        </section>
      )}

      {/* ── Non-blocking Partial Sync Warnings Banner ── */}
      {!garmlink.error &&
        garmlink.sync_source === 'garmlink_live' &&
        (garmlink.warnings?.length ?? 0) > 0 && (
          <section
            data-testid="garmlink-warnings-banner"
            className="rounded-2xl border border-[#F0A535]/25 bg-[#F0A535]/[0.06] px-5 py-3 text-xs text-[#D4D4D8]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#F0A535]" />
                <span>
                  {garmlink.warnings!.length} Garmlink notice{garmlink.warnings!.length === 1 ? '' : 's'} during the last sync.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setWarningsExpanded((v) => !v)}
                className="font-medium text-[#F0A535] underline decoration-[#F0A535]/30 underline-offset-2 hover:opacity-80"
              >
                {warningsExpanded ? 'Hide details' : 'View details'}
              </button>
            </div>
            {warningsExpanded && (
              <ul className="mt-2.5 space-y-1 border-t border-white/[0.06] pt-2.5 text-[11px] text-[#A1A1AA]">
                {garmlink.warnings!.map((w, i) => (
                  <li key={i} className="break-words">{w}</li>
                ))}
              </ul>
            )}
          </section>
        )}

      {/* ── Unconnected Welcome Panel ── */}
      {!hasAnyData && (
        <section className="rounded-3xl border border-white/[0.08] bg-[#131316] p-8 sm:p-10">
          <div className="max-w-xl space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-[#FF8A70]">
              <Watch className="h-4 w-4" />
              <span>No watch synced yet</span>
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-[#F5F5F7]">
              See every run coached in plain English.
            </h2>
            <p className="text-sm leading-relaxed text-[#A1A1AA]">
              Authorize Garmin Connect via Garmlink, import a GPX/TCX file, or explore a sample athlete profile right now to click into runs and inspect full coaching debriefs, sleep stages, and HRV trends.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onConnectGarmlink}
                className="inline-flex items-center gap-2 rounded-full bg-[#FF5A36] px-5 py-2.5 text-xs font-semibold text-[#0A0A0B] transition-opacity hover:opacity-90"
              >
                <Link2 className="h-4 w-4" />
                <span>Connect Garmin Connect</span>
              </button>
              {onExploreDemo && (
                <button
                  type="button"
                  onClick={onExploreDemo}
                  data-testid="explore-demo-btn"
                  className="inline-flex items-center gap-2 rounded-full border border-white/[0.14] bg-white/[0.04] px-5 py-2.5 text-xs font-semibold text-[#F5F5F7] transition-colors hover:bg-white/[0.09]"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#F0A535]" />
                  <span>Explore Sample Data</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-xs font-medium text-[#A1A1AA] transition-colors hover:text-[#F5F5F7]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>Upload file</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* ── SUB-VIEW 1: TODAY ── */}
      {subTab === 'today' && hasAnyData && (
        <div className="space-y-10">
          {/* 4 Quiet Core Vitals — open layout, single hairline, zero box soup */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-x-8 gap-y-6">
            <div>
              <div className="flex items-center gap-1.5 text-xs text-[#71717A]">
                <span>VO2 Max</span>
                <MetricInfoPopover metricKey="vdot" iconOnly />
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-4xl font-semibold tabular-nums tracking-tight text-[#F5F5F7]">
                  {activeRecord?.vo2max != null ? activeRecord.vo2max : '—'}
                </span>
                {activeRecord?.vo2max != null && (
                  <span className="text-xs text-[#71717A]">ml/kg/min</span>
                )}
              </div>
              <div className="mt-1.5 text-xs text-[#34C77B]">
                {activeRecord?.training_status_phrase
                  ? prettyPhrase(activeRecord.training_status_phrase)
                  : activeRecord?.vo2max != null
                    ? 'Measured by Garmin'
                    : 'Not synced'}
              </div>
            </div>

            <div className="lg:border-l lg:border-white/[0.07] lg:pl-8">
              <div className="text-xs text-[#71717A]">Body Battery</div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span className="font-mono text-4xl font-semibold tabular-nums tracking-tight text-[#F5F5F7]">
                  {activeRecord?.body_battery != null ? activeRecord.body_battery : '—'}
                </span>
                {activeRecord?.body_battery != null && (
                  <span className="text-xs text-[#71717A]">/ 100</span>
                )}
              </div>
              <div className="mt-1.5 font-mono text-xs tabular-nums text-[#71717A]">
                {activeRecord?.bb_charged != null && activeRecord?.bb_drained != null
                  ? `+${activeRecord.bb_charged} charged · −${activeRecord.bb_drained} drained`
                  : activeRecord?.bb_at_wake != null
                    ? `Wake ${activeRecord.bb_at_wake}`
                    : 'Daily energy reserve'}
              </div>
            </div>

            <div className="lg:border-l lg:border-white/[0.07] lg:pl-8">
              <div className="text-xs text-[#71717A]">Sleep</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-4xl font-semibold tabular-nums tracking-tight text-[#F5F5F7]">
                  {activeRecord?.sleep_seconds
                    ? activeRecord.sleep_time_fmt ?? `${activeRecord.sleep_hours ?? ''}h`
                    : '—'}
                </span>
              </div>
              <div className="mt-1.5 text-xs text-[#71717A]">
                {activeRecord?.sleep_seconds
                  ? activeRecord.sleep_score != null
                    ? `Score ${activeRecord.sleep_score} · Deep ${activeRecord.deep_min ?? 0}m`
                    : 'Recorded overnight'
                  : garmlink.sync_source === 'garmlink_live'
                    ? 'No sleep recorded'
                    : 'Not synced'}
              </div>
            </div>

            <div className="lg:border-l lg:border-white/[0.07] lg:pl-8">
              <div className="flex items-center gap-1.5 text-xs text-[#71717A]">
                <span>Overnight HRV</span>
                <MetricInfoPopover metricKey="hrv" iconOnly />
              </div>
              <div className="mt-2 flex items-baseline gap-1.5">
                <span
                  className={`font-mono text-4xl font-semibold tabular-nums tracking-tight ${
                    isHrvLow ? 'text-[#F0A535]' : 'text-[#F5F5F7]'
                  }`}
                >
                  {activeRecord?.hrv_last_night != null ? activeRecord.hrv_last_night : '—'}
                </span>
                {activeRecord?.hrv_last_night != null && (
                  <span className="text-xs text-[#71717A]">ms</span>
                )}
              </div>
              <div className="mt-1.5 text-xs text-[#71717A]">
                {activeRecord?.resting_hr != null
                  ? hasHrvBaseline
                    ? `RHR ${activeRecord.resting_hr} bpm · Base ${baselineLow}–${baselineHigh}`
                    : `RHR ${activeRecord.resting_hr} bpm`
                  : hasHrvBaseline
                    ? `Baseline ${baselineLow}–${baselineHigh} ms`
                    : 'Personal baseline pending'}
              </div>
            </div>
          </section>

          {/* Daily Health Strip (when extra live metrics exist) */}
          <DailyHealthRollupCard health={health} />

          {/* Recent Runs — THE primary clickable action */}
          <section className="border-t border-white/[0.07] pt-7">
            <div className="mb-3 flex items-end justify-between gap-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                  Recent Runs
                </div>
                <p className="mt-1 text-xs text-[#71717A]">
                  Click any run to see what went well, what went wrong, how to fix it, and what it helped.
                </p>
              </div>
              {runningActivities.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSubTab('runs')}
                  className="whitespace-nowrap text-xs font-medium text-[#FF8A70] transition-opacity hover:opacity-80"
                >
                  All {runningActivities.length} runs →
                </button>
              )}
            </div>

            {analyzedRuns.length > 0 ? (
              <div className="divide-y divide-white/[0.06]">
                {analyzedRuns.slice(0, 6).map(renderRunRow)}
              </div>
            ) : (
              <p className="py-6 text-sm text-[#71717A]">
                No runs logged yet. Import a GPX/TCX file or connect Garmin Connect to inspect run debriefs.
              </p>
            )}
          </section>

          {/* Quiet Load Focus Snapshot */}
          {(lowAerobic != null || highAerobic != null || anaerobic != null) && (
            <section className="border-t border-white/[0.07] pt-7">
              <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                    4-Week Load Balance
                  </div>
                  <p className="mt-1 text-xs text-[#A1A1AA]">
                    {isLowShortage
                      ? 'Low aerobic volume is below target — add conversational Zone 2 miles.'
                      : 'Energy pathways are sitting inside healthy target bands.'}
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs">
                  {activeRecord?.acwr_ratio != null && (
                    <span className="inline-flex items-center gap-1.5 font-mono text-[#A1A1AA]">
                      ACWR <strong className="text-[#F5F5F7]">{activeRecord.acwr_ratio.toFixed(2)}</strong>
                      <MetricInfoPopover metricKey="acwr" iconOnly />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setSubTab('fitness')}
                    className="font-medium text-[#A1A1AA] hover:text-[#F5F5F7]"
                  >
                    Full breakdown →
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-x-8 gap-y-5">
                {[
                  {
                    label: 'Low Aerobic',
                    value: lowAerobic ?? 0,
                    min: lowMin,
                    max: lowMax,
                    color: '#F0A535',
                    status: lowMin == null ? 'Logged' : (lowAerobic ?? 0) < lowMin ? 'Below target' : 'In range',
                  },
                  {
                    label: 'High Aerobic',
                    value: highAerobic ?? 0,
                    min: highMin,
                    max: highMax,
                    color: '#7C93C3',
                    status:
                      highMin == null || highMax == null
                        ? 'Logged'
                        : (highAerobic ?? 0) > highMax
                          ? 'Above target'
                          : (highAerobic ?? 0) < highMin
                            ? 'Low'
                            : 'In range',
                  },
                  {
                    label: 'Anaerobic',
                    value: anaerobic ?? 0,
                    min: anaMin,
                    max: anaMax,
                    color: '#FF5A36',
                    status:
                      anaMin == null || anaMax == null
                        ? 'Logged'
                        : (anaerobic ?? 0) > anaMax
                          ? 'High'
                          : (anaerobic ?? 0) < anaMin
                            ? 'Low'
                            : 'In range',
                  },
                ].map((b) => (
                  <div key={b.label}>
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="font-medium text-[#F5F5F7]">{b.label}</span>
                      <span className="text-[#71717A]">{b.status}</span>
                    </div>
                    <div className="mt-1.5 flex items-baseline gap-2">
                      <span className="font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
                        {Math.round(b.value)}
                      </span>
                      {b.min != null && b.max != null && (
                        <span className="font-mono text-[11px] text-[#52525B]">
                          / {b.min}–{b.max}
                        </span>
                      )}
                    </div>
                    <div className="mt-2.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.min(100, Math.max(4, (b.value / Math.max(1, b.max ?? b.value)) * 100))}%`,
                          backgroundColor: b.color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Live Training Readiness (when available) */}
          <TrainingReadinessCard health={health} />
        </div>
      )}

      {/* ── SUB-VIEW 2: RUNS (Full Searchable, Filterable Log + Debriefs) ── */}
      {subTab === 'runs' && (
        <div className="space-y-8">
          {/* Summary Strip */}
          <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-6 gap-y-5 border-b border-white/[0.07] pb-6">
            <div>
              <div className="text-[11px] text-[#71717A]">Runs</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
                {runningActivities.length}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#71717A]">Total Distance</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
                {formatDist(totalDistM)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#71717A]">Moving Time</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
                {formatTime(totalDurS)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#71717A]">Avg Pace</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
                {totalDistM > 0 ? formatPaceUnit(totalDurS, totalDistM) : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#71717A]">Total Climb</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
                {totalElevFt > 0 ? formatElev(totalElevFt) : '—'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#71717A]">Avg HR</div>
              <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#F5F5F7]">
                {avgRunHr != null ? `${avgRunHr} bpm` : '—'}
              </div>
            </div>
          </section>

          {/* Filter & Search Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'hard', label: 'Hard & Races' },
                  { id: 'easy', label: 'Easy & Base' },
                  { id: 'short', label: 'Short & Drills' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setRunFilter(f.id)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                    runFilter === f.id
                      ? 'bg-[#F5F5F7] text-[#0A0A0B]'
                      : 'text-[#A1A1AA] hover:bg-white/[0.06] hover:text-[#F5F5F7]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[#52525B]" />
              <input
                type="search"
                value={runQuery}
                onChange={(e) => setRunQuery(e.target.value)}
                placeholder="Search runs or dates…"
                className="w-full rounded-full border border-white/[0.08] bg-[#131316] py-1.5 pr-3 pl-9 text-xs text-[#F5F5F7] placeholder-[#52525B] outline-none transition-colors focus:border-white/25"
              />
            </div>
          </div>

          {/* Clickable List */}
          {filteredRuns.length > 0 ? (
            <div className="divide-y divide-white/[0.06]">{filteredRuns.map(renderRunRow)}</div>
          ) : (
            <div className="rounded-2xl border border-dashed border-white/[0.1] p-10 text-center">
              <Activity className="mx-auto h-6 w-6 text-[#52525B]" />
              <p className="mt-2 text-sm font-medium text-[#D4D4D8]">No matching runs</p>
              <p className="mt-1 text-xs text-[#71717A]">
                {activities.length === 0
                  ? 'Connect Garmin, import a GPX/TCX file, or try sample data.'
                  : 'Try clearing your filter or search query.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* ── SUB-VIEW 3: HEALTH (All Sleep, HRV, RHR, Daily Vitals & Trends) ── */}
      {subTab === 'health' && (
        <div className="space-y-10">
          {/* Selected Night Sleep Architecture */}
          <section>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                  Sleep Architecture · {selectedDate}
                </div>
                <div className="mt-2 flex items-baseline gap-3">
                  <span className="font-mono text-4xl font-semibold tabular-nums text-[#F5F5F7]">
                    {activeRecord?.sleep_seconds
                      ? activeRecord.sleep_time_fmt ?? `${activeRecord.sleep_hours ?? ''}h`
                      : 'Not recorded'}
                  </span>
                  {activeRecord?.sleep_score != null && (
                    <span className="text-sm text-[#A1A1AA]">
                      Score <strong className="font-mono text-[#F5F5F7]">{activeRecord.sleep_score}</strong> / 100
                    </span>
                  )}
                </div>
              </div>
              {healthHistory[0]?.date && healthHistory[0].date !== selectedDate && (
                <button
                  type="button"
                  onClick={() => setSelectedDate(healthHistory[0].date)}
                  className="text-xs font-medium text-[#FF8A70] hover:opacity-80"
                >
                  Jump to latest ({healthHistory[0].date})
                </button>
              )}
            </div>

            {activeRecord?.sleep_seconds ? (() => {
              const deepS = activeRecord.deep_sleep_s ?? 0;
              const lightS = activeRecord.light_sleep_s ?? 0;
              const remS = activeRecord.rem_sleep_s ?? 0;
              const awakeS = activeRecord.awake_sleep_s ?? 0;
              const inBedS = Math.max(1, deepS + lightS + remS + awakeS);
              const deepPct = Math.round((deepS / inBedS) * 100);
              const lightPct = Math.round((lightS / inBedS) * 100);
              const awakePct = Math.round((awakeS / inBedS) * 100);
              const remPct = remS > 0 ? Math.max(0, 100 - deepPct - lightPct - awakePct) : 0;

              return (
                <div className="mt-6 space-y-6">
                  <div className="flex h-3 w-full overflow-hidden rounded-full bg-white/[0.06]">
                    <div className="bg-[#5B6FA8]" style={{ width: `${deepPct}%` }} title={`Deep ${deepPct}%`} />
                    <div className="bg-[#7C93C3]" style={{ width: `${lightPct}%` }} title={`Light ${lightPct}%`} />
                    <div className="bg-[#A78BFA]" style={{ width: `${remPct}%` }} title={`REM ${remPct}%`} />
                    <div className="bg-[#FF5A36]/75" style={{ width: `${awakePct}%` }} title={`Awake ${awakePct}%`} />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-x-6 gap-y-5">
                    <div>
                      <div className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
                        <span className="h-2 w-2 rounded-full bg-[#5B6FA8]" /> Deep
                      </div>
                      <div className="mt-1 font-mono text-lg font-semibold text-[#F5F5F7]">
                        {Math.floor(deepS / 60)}m <span className="text-xs font-normal text-[#71717A]">{deepPct}%</span>
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
                        <span className="h-2 w-2 rounded-full bg-[#7C93C3]" /> Light
                      </div>
                      <div className="mt-1 font-mono text-lg font-semibold text-[#F5F5F7]">
                        {Math.floor(lightS / 60)}m <span className="text-xs font-normal text-[#71717A]">{lightPct}%</span>
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
                        <span className="h-2 w-2 rounded-full bg-[#A78BFA]" /> REM
                      </div>
                      <div className="mt-1 font-mono text-lg font-semibold text-[#F5F5F7]">
                        {Math.floor(remS / 60)}m <span className="text-xs font-normal text-[#71717A]">{remPct}%</span>
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
                        <span className="h-2 w-2 rounded-full bg-[#FF5A36]/75" /> Awake
                      </div>
                      <div className="mt-1 font-mono text-lg font-semibold text-[#F5F5F7]">
                        {Math.floor(awakeS / 60)}m <span className="text-xs font-normal text-[#71717A]">{awakePct}%</span>
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#71717A]">SpO2</div>
                      <div className="mt-1 font-mono text-lg font-semibold text-[#F5F5F7]">
                        {sleepSpo2 != null ? `${sleepSpo2}%` : '—'}
                      </div>
                      {activeRecord.spo2_avg == null && sleepSpo2 != null && health?.spo2_date && health.spo2_date !== activeRecord.date && (
                        <div className="text-[10px] text-[#52525B]">from {health.spo2_date}</div>
                      )}
                    </div>
                    <div>
                      <div className="text-[11px] text-[#71717A]">Respiration</div>
                      <div className="mt-1 font-mono text-lg font-semibold text-[#F5F5F7]">
                        {activeRecord.respiration_avg != null ? `${activeRecord.respiration_avg} brpm` : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#71717A]">Sleep Stress</div>
                      <div className="mt-1 font-mono text-lg font-semibold text-[#F5F5F7]">
                        {activeRecord.sleep_stress_avg != null ? activeRecord.sleep_stress_avg : '—'}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })() : (
              <div className="mt-5 flex items-center gap-3 rounded-2xl bg-[#131316] px-5 py-5 text-xs text-[#A1A1AA]">
                <Moon className="h-4 w-4 text-[#71717A]" />
                <span>No sleep stages recorded for {selectedDate}. Click any measured night below to inspect it.</span>
              </div>
            )}
          </section>

          {/* 30-Day Nightly Sleep Trends */}
          <section className="border-t border-white/[0.07] pt-7">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                  30-Day Sleep Duration
                </div>
                <p className="mt-1 text-xs text-[#71717A]">Click any bar to inspect that night’s stages.</p>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-[#71717A]">
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#5B6FA8]" />Deep</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#7C93C3]" />Light</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#A78BFA]" />REM</span>
                <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-[#FF5A36]/75" />Awake</span>
              </div>
            </div>

            <div className="rounded-2xl bg-[#131316] p-5">
              <div className="relative flex h-44 items-end gap-1 sm:gap-1.5 overflow-x-auto pb-6 pt-3">
                <div className="pointer-events-none absolute top-[11%] right-0 left-0 border-b border-dashed border-[#34C77B]/35">
                  <span className="absolute -top-4 right-0 font-mono text-[10px] text-[#34C77B]/80">8h target</span>
                </div>
                {calendarDates.map((dateStr) => {
                  const rec = healthHistory.find((h) => h.date === dateStr);
                  const hasSleep = Boolean(rec?.sleep_seconds && rec.sleep_seconds > 0);
                  const isSelected = dateStr === selectedDate;
                  const deep = rec?.deep_sleep_s ?? 0;
                  const light = rec?.light_sleep_s ?? 0;
                  const rem = rec?.rem_sleep_s ?? 0;
                  const awake = rec?.awake_sleep_s ?? 0;
                  const winS = Math.max(1, deep + light + rem + awake);
                  const hrs = (rec?.sleep_seconds ?? 0) / 3600;
                  const hPct = Math.min(100, Math.max(10, (hrs / 9) * 100));

                  return (
                    <button
                      key={dateStr}
                      type="button"
                      onClick={() => setSelectedDate(dateStr)}
                      title={hasSleep ? `${dateStr}: ${hrs.toFixed(1)}h (Score ${rec?.sleep_score ?? '—'})` : `${dateStr}: Not worn`}
                      className="group relative flex h-full min-w-[14px] flex-1 flex-col items-center justify-end"
                    >
                      {hasSleep ? (
                        <div
                          className={`flex w-full max-w-[20px] flex-col justify-end overflow-hidden rounded-t-md transition-opacity ${
                            isSelected ? 'ring-1 ring-[#F5F5F7] ring-offset-2 ring-offset-[#131316]' : 'opacity-80 group-hover:opacity-100'
                          }`}
                          style={{ height: `${hPct}%` }}
                        >
                          <div className="bg-[#FF5A36]/75 w-full" style={{ height: `${(awake / winS) * 100}%` }} />
                          <div className="bg-[#A78BFA] w-full" style={{ height: `${(rem / winS) * 100}%` }} />
                          <div className="bg-[#7C93C3] w-full" style={{ height: `${(light / winS) * 100}%` }} />
                          <div className="bg-[#5B6FA8] w-full" style={{ height: `${(deep / winS) * 100}%` }} />
                        </div>
                      ) : (
                        <div
                          className={`w-full max-w-[20px] rounded-t-sm bg-white/[0.04] ${
                            isSelected ? 'ring-1 ring-[#F5F5F7]' : ''
                          }`}
                          style={{ height: '6%' }}
                        />
                      )}
                      {isSelected && (
                        <span className="absolute -bottom-5 font-mono text-[9px] font-semibold text-[#F5F5F7] whitespace-nowrap">
                          {dateStr.slice(5)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* 30-Day HRV & Resting HR Curve */}
          <section className="border-t border-white/[0.07] pt-7">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                  30-Day Overnight HRV
                </div>
                <p className="mt-1 text-xs text-[#71717A]">
                  {hasHrvBaseline
                    ? `Shaded band marks your ${baselineLow}–${baselineHigh} ms personal baseline. Gaps show unworn nights.`
                    : 'Gaps show unworn nights.'}
                </p>
              </div>
              <div className="flex items-center gap-5 font-mono text-xs tabular-nums">
                <span className="text-[#71717A]">
                  7d avg <strong className="text-[#F5F5F7]">{activeRecord?.hrv_weekly_avg ?? '—'} ms</strong>
                </span>
                <span className="text-[#71717A]">
                  RHR <strong className="text-[#F5F5F7]">{activeRecord?.resting_hr ?? '—'} bpm</strong>
                </span>
              </div>
            </div>

            {(() => {
              const svgW = 920;
              const svgH = 200;
              const padL = 30;
              const padR = 14;
              const padT = 16;
              const padB = 26;
              const plotW = svgW - padL - padR;
              const plotH = svgH - padT - padB;
              const vals = calendarDates
                .map((d) => healthHistory.find((h) => h.date === d)?.hrv_last_night)
                .filter((v): v is number => v != null);
              const yMin = Math.min(20, ...(baselineLow != null ? [baselineLow - 12] : []), ...vals.map((v) => v - 5));
              const yMax = Math.max(85, ...(baselineHigh != null ? [baselineHigh + 10] : []), ...vals.map((v) => v + 5));
              const getY = (v: number) => padT + plotH - ((v - yMin) / Math.max(1, yMax - yMin)) * plotH;
              const getX = (i: number) => padL + (i / Math.max(1, calendarDates.length - 1)) * plotW;

              const segments: Array<Array<{ x: number; y: number }>> = [];
              let cur: Array<{ x: number; y: number }> = [];
              calendarDates.forEach((d, i) => {
                const v = healthHistory.find((h) => h.date === d)?.hrv_last_night;
                if (v != null) cur.push({ x: getX(i), y: getY(v) });
                else if (cur.length) {
                  segments.push(cur);
                  cur = [];
                }
              });
              if (cur.length) segments.push(cur);

              return (
                <div className="rounded-2xl bg-[#131316] p-4 sm:p-5">
                  <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-auto max-h-[220px] select-none">
                    {[40, 60, 80].map((tick) =>
                      tick >= yMin && tick <= yMax ? (
                        <g key={tick}>
                          <line x1={padL} y1={getY(tick)} x2={svgW - padR} y2={getY(tick)} stroke="rgba(255,255,255,0.06)" />
                          <text x={padL - 8} y={getY(tick) + 3} textAnchor="end" fill="#52525B" fontSize="9" fontFamily="monospace">
                            {tick}
                          </text>
                        </g>
                      ) : null
                    )}
                    {hasHrvBaseline && (
                      <rect
                        x={padL}
                        y={getY(baselineHigh!)}
                        width={plotW}
                        height={Math.max(2, getY(baselineLow!) - getY(baselineHigh!))}
                        fill="#34C77B"
                        fillOpacity="0.08"
                      />
                    )}
                    {segments.map((seg, idx) =>
                      seg.length >= 2 ? (
                        <polyline
                          key={idx}
                          fill="none"
                          stroke="#34C77B"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          points={seg.map((p) => `${p.x},${p.y}`).join(' ')}
                        />
                      ) : null
                    )}
                    {calendarDates.map((d, i) => {
                      const rec = healthHistory.find((h) => h.date === d);
                      const v = rec?.hrv_last_night;
                      if (v == null) return null;
                      const isLow = baselineLow != null && v < baselineLow;
                      return (
                        <g key={d} className="cursor-pointer" onClick={() => setSelectedDate(d)}>
                          <title>{`${d}: ${v} ms${isLow ? ' (below baseline)' : ''}`}</title>
                          <circle
                            cx={getX(i)}
                            cy={getY(v)}
                            r={d === selectedDate ? 5.5 : isLow ? 4.5 : 3}
                            fill={isLow ? '#F0A535' : '#34C77B'}
                            stroke="#131316"
                            strokeWidth="1.5"
                          />
                        </g>
                      );
                    })}
                    {calendarDates.map((d, i) =>
                      i % 6 === 0 || i === calendarDates.length - 1 ? (
                        <text key={d} x={getX(i)} y={svgH - 6} textAnchor="middle" fill="#52525B" fontSize="9" fontFamily="monospace">
                          {d.slice(5)}
                        </text>
                      ) : null
                    )}
                  </svg>
                </div>
              );
            })()}
          </section>

          <DailyHealthRollupCard health={health} />
        </div>
      )}

      {/* ── SUB-VIEW 4: FITNESS & GEAR (Readiness, Load, Threshold, Zones, PRs, Shoes) ── */}
      {subTab === 'fitness' && (
        <div className="space-y-10">
          {/* Top Metrics */}
          <section className="grid grid-cols-2 md:grid-cols-4 gap-x-8 gap-y-6">
            <div>
              <div className="text-[11px] text-[#71717A]">VO2 Max</div>
              <div className="mt-1.5 font-mono text-3xl font-semibold tabular-nums text-[#F5F5F7]">
                {activeRecord?.vo2max ?? '—'}
              </div>
              <div className="mt-1 text-xs text-[#34C77B]">
                {activeRecord?.training_status_phrase
                  ? prettyPhrase(activeRecord.training_status_phrase)
                  : activeRecord?.vo2max != null
                    ? 'Garmin estimate'
                    : 'Not synced'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[#71717A]">Acute Load (7d)</div>
              <div className="mt-1.5 font-mono text-3xl font-semibold tabular-nums text-[#F5F5F7]">
                {activeRecord?.acute_load ?? '—'}
              </div>
              <div className="mt-1 text-xs text-[#71717A]">
                Chronic {activeRecord?.chronic_load ?? '—'}
              </div>
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-[11px] text-[#71717A]">
                <span>Workload Ratio (ACWR)</span>
                <MetricInfoPopover metricKey="acwr" iconOnly />
              </div>
              <div className="mt-1.5 font-mono text-3xl font-semibold tabular-nums text-[#F5F5F7]">
                {activeRecord?.acwr_ratio != null ? activeRecord.acwr_ratio.toFixed(2) : '—'}
              </div>
              <div className="mt-1 text-xs text-[#71717A]">Sweet spot 0.8–1.3</div>
            </div>
            <div>
              <div className="text-[11px] text-[#71717A]">Low Aerobic Focus</div>
              <div className="mt-1.5 font-mono text-3xl font-semibold tabular-nums text-[#F5F5F7]">
                {lowAerobic != null ? Math.round(lowAerobic) : '—'}
              </div>
              <div className={`mt-1 text-xs ${isLowShortage ? 'text-[#F0A535]' : 'text-[#34C77B]'}`}>
                {lowAerobic != null
                  ? lowMin != null && lowMax != null
                    ? `Target ${lowMin}–${lowMax}`
                    : 'Garmin 4-week load'
                  : 'Not synced'}
              </div>
            </div>
          </section>

          <TrainingReadinessCard health={health} />
          <GarminPhysiologyCard health={health} />

          {/* Zones */}
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-10 border-t border-white/[0.07] pt-7">
            <div>
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                Heart Rate Zones
              </div>
              {health?.hr_zones && health.hr_zones.length > 0 ? (
                <ZoneRows zones={health.hr_zones} unit="bpm" labeled />
              ) : (
                <ZoneRows
                  labeled
                  unit="bpm"
                  zones={[
                    { zone: 1, low: 110, high: 135 },
                    { zone: 2, low: 136, high: 155 },
                    { zone: 3, low: 156, high: 172 },
                    { zone: 4, low: 173, high: 185 },
                    { zone: 5, low: 186, high: 206 },
                  ]}
                />
              )}
              {!health?.hr_zones?.length && (
                <p className="mt-2 text-[11px] text-[#52525B]">Default estimate — connect Garmin to pull your exact zones.</p>
              )}
            </div>

            {/* Personal Records */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                  Personal Records
                </span>
                <Trophy className="h-3.5 w-3.5 text-[#F0A535]" />
              </div>
              {dedupedPrs.length > 0 || health?.longest_run_m != null ? (
                <div className="divide-y divide-white/[0.06]">
                  {dedupedPrs.map((e) => (
                    <div key={e.id} className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <span className="font-medium text-[#F5F5F7]">{e.label}</span>
                        <span className="ml-2 text-[#52525B] font-mono">{e.date}</span>
                      </div>
                      <div className="font-mono tabular-nums">
                        <span className="font-semibold text-[#F5F5F7]">{formatTime(e.time_s)}</span>
                        <span className="ml-2.5 text-[#71717A]">{formatPaceUnit(e.time_s, e.distance_m)}</span>
                      </div>
                    </div>
                  ))}
                  {health?.longest_run_m != null && (
                    <div className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <span className="font-medium text-[#F5F5F7]">Longest Run</span>
                        {health.longest_run_date && (
                          <span className="ml-2 text-[#52525B] font-mono">{health.longest_run_date}</span>
                        )}
                      </div>
                      <span className="font-mono font-semibold text-[#F5F5F7]">
                        {formatDist(health.longest_run_m)}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="py-4 text-xs text-[#71717A]">No personal records recorded yet.</p>
              )}
            </div>
          </section>

          {/* Shoes & Gear */}
          <section className="border-t border-white/[0.07] pt-7">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">
                Shoe Rotation
              </span>
              <button
                type="button"
                onClick={onGoToPredict ?? onGoToAiPlan}
                className="text-xs font-medium text-[#A1A1AA] hover:text-[#F5F5F7]"
              >
                Compare shoes in Predict →
              </button>
            </div>
            {activeGearList.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-x-8 gap-y-6">
                {activeGearList.map((g) => {
                  const pct = Math.min(
                    100,
                    g.percent_worn ?? (g.distance_miles / (g.max_distance_miles || 400)) * 100
                  );
                  const distVal = unitSystem === 'metric' ? g.distance_miles * 1.609344 : g.distance_miles;
                  const maxVal = unitSystem === 'metric' ? g.max_distance_miles * 1.609344 : g.max_distance_miles;
                  const unitLabel = unitSystem === 'metric' ? 'km' : 'mi';
                  return (
                    <div key={g.gear_id}>
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11px] uppercase tracking-wider text-[#71717A]">{g.brand}</div>
                          <div className="truncate text-sm font-semibold text-[#F5F5F7]">{g.name}</div>
                        </div>
                        <span className="font-mono text-xs text-[#A1A1AA] shrink-0">
                          {distVal.toFixed(0)} / {maxVal.toFixed(0)} {unitLabel}
                        </span>
                      </div>
                      <div className="mt-2.5 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${pct}%`,
                            backgroundColor: pct >= 80 ? '#FF5A36' : pct >= 50 ? '#F0A535' : '#34C77B',
                          }}
                        />
                      </div>
                      <div className="mt-1.5 text-[11px] text-[#52525B]">
                        {Math.max(0, maxVal - distVal).toFixed(0)} {unitLabel} left · {g.status}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-[#71717A]">
                No shoes synced from Garmin Connect yet. You can compare racing shoes anytime in the Predict tab.
              </p>
            )}
          </section>
        </div>
      )}

      {/* ── Slide-Over Run Coaching Debrief Drawer ── */}
      <RunDetailDrawer
        activity={selectedRun}
        allActivities={runningActivities}
        health={health}
        zones={zones}
        unitSystem={unitSystem}
        onClose={() => setSelectedRun(null)}
        onSelectActivity={setSelectedRun}
        onAskCoach={(prompt) => onAskCoach?.(prompt)}
      />
    </div>
  );
}
