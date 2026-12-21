import { useEffect, useMemo, useRef, useState } from 'react';
import {
  computeGearRemainingMiles,
  isUnknownGearLabel,
} from '../lib/watchData';
import {
  Activity,
  AlertCircle,
  ChevronRight,
  Link2,
  Moon,
  RefreshCw,
  Search,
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

const ACRONYMS = new Set(['acwr', 'hrv', 'rhr', 'vo2', 'ftp', 'lthr', 'spo2', 'hr', 'pr', 'rem']);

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

function formatShortDate(iso: string | null | undefined, includeYear = false): string {
  if (!iso) return '—';
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {}),
  });
}

function prettyPhrase(s: string | null | undefined): string {
  if (!s) return '—';
  const words = s
    .replace(/_\d+$/, '')
    .replace(/_/g, ' ')
    .trim()
    .toLowerCase()
    .split(/\s+/);
  return words
    .map((word, idx) => {
      if (ACRONYMS.has(word)) return word.toUpperCase();
      if (idx === 0) return word.charAt(0).toUpperCase() + word.slice(1);
      return word;
    })
    .join(' ');
}

function vo2StatusColor(phrase: string | null | undefined): string {
  if (!phrase) return 'text-ink-muted';
  if (/superior|productive|peaking|improving|excellent/i.test(phrase)) return 'text-sage';
  if (/overreaching|strained|detraining|poor/i.test(phrase)) return 'text-ink';
  if (/unproductive|fatigued|caution/i.test(phrase)) return 'text-amber';
  return 'text-ink-secondary';
}

function computeNiceTicks(minVal: number, maxVal: number, targetCount = 4): number[] {
  const span = Math.max(10, maxVal - minVal);
  const rawStep = span / Math.max(1, targetCount);
  const step = rawStep <= 5 ? 5 : rawStep <= 10 ? 10 : rawStep <= 15 ? 15 : rawStep <= 20 ? 20 : 25;
  const start = Math.ceil(minVal / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= maxVal; v += step) {
    ticks.push(v);
  }
  return ticks;
}

interface HrvTrendChartProps {
  calendarDates: string[];
  healthHistory: HealthDetailRecord[];
  selectedDate: string;
  onSelectDate: (date: string) => void;
  baselineLow: number | null;
  baselineHigh: number | null;
  hasHrvBaseline: boolean;
}

function HrvTrendChart({
  calendarDates,
  healthHistory,
  selectedDate,
  onSelectDate,
  baselineLow,
  baselineHigh,
  hasHrvBaseline,
}: HrvTrendChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [chartWidth, setChartWidth] = useState(720);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const next = Math.max(280, Math.round(el.clientWidth));
      setChartWidth(next);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const recordsByDate = useMemo(() => {
    const map = new Map<string, HealthDetailRecord>();
    for (const h of healthHistory) map.set(h.date, h);
    return map;
  }, [healthHistory]);

  const svgH = 280;
  const padL = 40;
  const padR = 16;
  const padT = 20;
  const padB = 34;
  const plotW = Math.max(100, chartWidth - padL - padR);
  const plotH = svgH - padT - padB;

  const vals = calendarDates
    .map((d) => recordsByDate.get(d)?.hrv_last_night)
    .filter((v): v is number => v != null);

  const rawMin = Math.min(
    ...(baselineLow != null ? [baselineLow - 10] : [35]),
    ...(vals.length ? vals.map((v) => v - 6) : [35])
  );
  const rawMax = Math.max(
    ...(baselineHigh != null ? [baselineHigh + 10] : [80]),
    ...(vals.length ? vals.map((v) => v + 6) : [80])
  );
  const yMin = Math.max(10, Math.floor(rawMin / 5) * 5);
  const yMax = Math.ceil(rawMax / 5) * 5;
  const yTicks = computeNiceTicks(yMin, yMax, 4);

  const getY = (v: number) => padT + plotH - ((v - yMin) / Math.max(1, yMax - yMin)) * plotH;
  const getX = (i: number) => padL + (i / Math.max(1, calendarDates.length - 1)) * plotW;

  const segments: Array<Array<{ x: number; y: number }>> = [];
  let cur: Array<{ x: number; y: number }> = [];
  calendarDates.forEach((d, i) => {
    const v = recordsByDate.get(d)?.hrv_last_night;
    if (v != null) cur.push({ x: getX(i), y: getY(v) });
    else if (cur.length) {
      segments.push(cur);
      cur = [];
    }
  });
  if (cur.length) segments.push(cur);

  const labelStep = chartWidth < 460 ? 14 : 7;
  const xTickIndices = calendarDates
    .map((_, i) => i)
    .filter((i) => i % labelStep === 0 || i === calendarDates.length - 1)
    .filter((i, idx, arr) => idx === arr.length - 1 || arr[arr.length - 1] - i >= 4);

  const handlePointerMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const ratio = Math.max(0, Math.min(1, relX / Math.max(1, rect.width)));
    const idx = Math.round(ratio * (calendarDates.length - 1));
    setActiveIdx(idx);
  };

  const activeDate = activeIdx != null ? calendarDates[activeIdx] : null;
  const activeRec = activeDate ? recordsByDate.get(activeDate) : undefined;
  const activeVal = activeRec?.hrv_last_night ?? null;
  const activeX = activeIdx != null ? getX(activeIdx) : 0;
  const activeStatus =
    activeVal == null
      ? 'No reading'
      : baselineLow != null && activeVal < baselineLow
        ? 'Below baseline'
        : baselineHigh != null && activeVal > baselineHigh
          ? 'Above baseline'
          : hasHrvBaseline
            ? 'In baseline'
            : 'Recorded';

  const activeStatusTone =
    activeVal == null
      ? 'text-ink-muted'
      : baselineLow != null && activeVal < baselineLow
        ? 'text-amber'
        : 'text-sage';

  const tooltipLeftPct = (activeX / Math.max(1, chartWidth)) * 100;
  const flipTooltipLeft = tooltipLeftPct > 65;

  return (
    <div className="rounded-2xl border border-hairline bg-surface p-4 sm:p-5">
      <div ref={containerRef} className="relative h-[280px] w-full select-none">
        <svg
          width={chartWidth}
          height={svgH}
          viewBox={`0 0 ${chartWidth} ${svgH}`}
          className="block h-[280px] w-full overflow-visible"
          role="img"
          aria-label="30-day overnight HRV trend chart"
        >
          {/* Y-axis gridlines and true 12px labels */}
          {yTicks.map((tick) => (
            <g key={tick}>
              <line
                x1={padL}
                y1={getY(tick)}
                x2={chartWidth - padR}
                y2={getY(tick)}
                stroke="rgba(237, 237, 237, 0.08)"
              />
              <text
                x={padL - 10}
                y={getY(tick) + 4}
                textAnchor="end"
                fill="#85858b"
                fontSize="12"
                fontFamily="JetBrains Mono, SF Mono, Menlo, monospace"
              >
                {tick}
              </text>
            </g>
          ))}

          {/* Personal baseline band */}
          {hasHrvBaseline && (
            <g>
              <rect
                x={padL}
                y={getY(baselineHigh!)}
                width={plotW}
                height={Math.max(2, getY(baselineLow!) - getY(baselineHigh!))}
                fill="#4cc38a"
                fillOpacity="0.1"
              />
              <line
                x1={padL}
                y1={getY(baselineHigh!)}
                x2={chartWidth - padR}
                y2={getY(baselineHigh!)}
                stroke="#4cc38a"
                strokeOpacity="0.25"
                strokeDasharray="3 4"
              />
              <line
                x1={padL}
                y1={getY(baselineLow!)}
                x2={chartWidth - padR}
                y2={getY(baselineLow!)}
                stroke="#4cc38a"
                strokeOpacity="0.25"
                strokeDasharray="3 4"
              />
            </g>
          )}

          {/* Pointer / focus crosshair */}
          {activeIdx != null && (
            <line
              x1={activeX}
              y1={padT}
              x2={activeX}
              y2={padT + plotH}
              stroke="rgba(237, 237, 237, 0.28)"
              strokeDasharray="3 3"
            />
          )}

          {/* Gap-segmented HRV trend line */}
          {segments.map((seg, idx) =>
            seg.length >= 2 ? (
              <polyline
                key={idx}
                fill="none"
                stroke="#4cc38a"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={seg.map((p) => `${p.x},${p.y}`).join(' ')}
              />
            ) : null
          )}

          {/* Invisible pointer capture layer over plot area */}
          <rect
            x={padL}
            y={padT}
            width={plotW}
            height={plotH}
            fill="transparent"
            onPointerMove={handlePointerMove}
            onPointerLeave={() => setActiveIdx(null)}
            onClick={() => {
              if (activeDate) onSelectDate(activeDate);
            }}
            className="cursor-crosshair"
          />

          {/* Interactive data points (keyboard focusable) */}
          {calendarDates.map((d, i) => {
            const rec = recordsByDate.get(d);
            const v = rec?.hrv_last_night;
            if (v == null) return null;
            const isLow = baselineLow != null && v < baselineLow;
            const isSelected = d === selectedDate;
            const isActive = i === activeIdx;
            const labelDate = formatShortDate(d);
            const ariaStatus = isLow ? ', below baseline' : hasHrvBaseline ? ', within baseline' : '';
            const rhrPart = rec?.resting_hr != null ? `, resting heart rate ${rec.resting_hr} bpm` : '';

            return (
              <g
                key={d}
                role="button"
                tabIndex={0}
                aria-label={`${labelDate}: ${v} ms${ariaStatus}${rhrPart}`}
                onClick={() => onSelectDate(d)}
                onFocus={() => setActiveIdx(i)}
                onBlur={() => setActiveIdx((prev) => (prev === i ? null : prev))}
                onPointerEnter={() => setActiveIdx(i)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectDate(d);
                  }
                }}
                className="cursor-pointer outline-none focus-visible:outline-none"
              >
                <circle cx={getX(i)} cy={getY(v)} r={12} fill="transparent" />
                {isActive && (
                  <circle
                    cx={getX(i)}
                    cy={getY(v)}
                    r={9}
                    fill="none"
                    stroke="#FF5A36"
                    strokeOpacity="0.85"
                    strokeWidth="1.5"
                  />
                )}
                <circle
                  cx={getX(i)}
                  cy={getY(v)}
                  r={isSelected || isActive ? 5 : isLow ? 4 : 3}
                  fill={isLow ? '#d99b38' : '#4cc38a'}
                  stroke="#19191b"
                  strokeWidth="1.5"
                />
              </g>
            );
          })}

          {/* Weekly X-axis labels at true 12px */}
          {xTickIndices.map((i) => {
            const d = calendarDates[i];
            const anchor = i === 0 ? 'start' : i === calendarDates.length - 1 ? 'end' : 'middle';
            return (
              <text
                key={d}
                x={getX(i)}
                y={svgH - 8}
                textAnchor={anchor}
                fill="#85858b"
                fontSize="12"
                fontFamily="JetBrains Mono, SF Mono, Menlo, monospace"
              >
                {formatShortDate(d)}
              </text>
            );
          })}
        </svg>

        {/* Pointer / keyboard focus tooltip */}
        {activeIdx != null && activeDate && (
          <div
            className="pointer-events-none absolute top-2 z-20 min-w-[148px] rounded-lg border border-hairline bg-[#232325] px-3 py-2 text-xs text-ink shadow-[0_8px_24px_rgba(0,0,0,0.4)]"
            style={
              flipTooltipLeft
                ? { right: `${Math.max(2, 100 - tooltipLeftPct + 2)}%` }
                : { left: `${Math.min(72, Math.max(2, tooltipLeftPct + 2))}%` }
            }
          >
            <div className="flex items-center justify-between gap-3">
              <span className="font-medium text-ink">{formatShortDate(activeDate)}</span>
              {activeRec?.resting_hr != null && (
                <span className="font-mono tabular-nums text-ink-secondary">
                  RHR {activeRec.resting_hr}
                </span>
              )}
            </div>
            <div className="mt-1 flex items-baseline justify-between gap-3">
              <span className="font-mono text-sm font-medium tabular-nums text-ink">
                {activeVal != null ? `${activeVal} ms` : '—'}
              </span>
              <span className={activeStatusTone}>{activeStatus}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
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
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [subTab, setSubTab] = useState<SubTab>('today');
  const [unitSystem, setUnitSystem] = useState<UnitSystem>('us');
  const [selectedDate, setSelectedDate] = useState<string>(
    () => health?.date ?? new Date().toISOString().slice(0, 10)
  );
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
    const onKey = (e: KeyboardEvent) => {
      if (subTab !== 'runs' || selectedRun || e.key !== '/') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      requestAnimationFrame(() => searchInputRef.current?.focus());
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [subTab, selectedRun]);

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
        `Imported "${imported.name}" (${(imported.distance_m / 1609.344).toFixed(2)} mi)`,
        'success'
      );
      setSelectedRun(imported);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not read that activity file', 'error');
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

  const runningActivities = useMemo(
    () => activities.filter((a) => isRunningActivityType(a.activity_type)),
    [activities]
  );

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
      if (
        q &&
        !activity.name.toLowerCase().includes(q) &&
        !activity.date.includes(q) &&
        !formatShortDate(activity.date).toLowerCase().includes(q) &&
        !debrief.categoryLabel.toLowerCase().includes(q)
      ) {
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

  const hasReadiness = health?.readiness?.score != null;
  const hasAnyData = Boolean(health || activities.length > 0);
  const hasLoadData = lowAerobic != null || highAerobic != null || anaerobic != null;

  const heroHeadline = !health
    ? 'Your running journal, stripped of noise'
    : isHrvLow
      ? 'Keep today easy and let recovery catch up'
      : (health.body_battery ?? 50) >= 75 && (health.sleep_score ?? 75) >= 75
        ? 'Recovered and ready to press'
        : isLowShortage
          ? 'Steady aerobic miles pay off most today'
          : 'Balanced load — stay consistent';

  const heroSub = !health
    ? 'Connect Garmin or try sample data to explore run debriefs, health trends, and pace predictions'
    : isHrvLow
      ? `Overnight HRV is ${activeRecord?.hrv_last_night} ms (${hrvDropMs} ms below your ${
          hasHrvBaseline ? `${baselineLow}–${baselineHigh}` : baselineLow
        } ms baseline) — favor Zone 2 or rest`
      : `Snapshot from ${formatShortDate(activeRecord?.date ?? health.date, true)}${
          runningActivities.length > 0 ? ` · ${runningActivities.length} runs synced` : ''
        }${isDemoMode ? ' · Sample preview' : ''}`;

  const navTabs: Array<{ id: SubTab; label: string }> = [
    { id: 'today', label: 'Today' },
    { id: 'runs', label: `Runs${runningActivities.length > 0 ? ` · ${runningActivities.length}` : ''}` },
    { id: 'health', label: 'Health' },
    { id: 'fitness', label: 'Fitness & gear' },
  ];

  const renderRunColumnsHeader = () => (
    <div className="hidden grid-cols-[minmax(0,1fr)_104px_96px_64px_20px] gap-4 border-b border-hairline pb-2 text-xs text-ink-muted sm:grid">
      <span>Run</span>
      <span className="text-right">Distance</span>
      <span className="text-right">Pace</span>
      <span className="text-right">Score</span>
      <span aria-hidden="true" />
    </div>
  );

  const renderRunRow = ({
    activity,
    debrief,
  }: {
    activity: WatchActivity;
    debrief: ReturnType<typeof analyzeRun>;
  }) => {
    const verdictDot =
      debrief.verdict === 'Strong' || debrief.verdict === 'Easy Win'
        ? '#4cc38a'
        : debrief.verdict === 'Push Carefully'
          ? '#d99b38'
          : '#85858b';

    return (
      <button
        key={activity.id}
        type="button"
        onClick={() => setSelectedRun(activity)}
        data-testid={`run-row-${activity.id}`}
        className="rk-focus group -mx-2 grid w-[calc(100%+16px)] grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-lg px-2 py-4 text-left transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-surface active:scale-[0.99] sm:grid-cols-[minmax(0,1fr)_104px_96px_64px_20px]"
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-sm font-medium text-ink group-hover:text-[#ededed]">
              {activity.name}
            </span>
            <span className="inline-flex items-center gap-2 text-xs text-ink-muted">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: verdictDot }} />
              {debrief.categoryLabel}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-ink-muted">
            <span>{formatShortDate(activity.date)}</span>
            <span>·</span>
            <span className="font-mono">{formatTime(activity.duration_s)}</span>
            {activity.avg_hr != null && (
              <>
                <span>·</span>
                <span className="font-mono">{activity.avg_hr} bpm</span>
              </>
            )}
            {activity.elevation_gain_ft > 0 && (
              <>
                <span>·</span>
                <span className="font-mono">{formatElev(activity.elevation_gain_ft)}</span>
              </>
            )}
            {activity.avg_cadence != null && (
              <>
                <span>·</span>
                <span className="hidden font-mono sm:inline">{activity.avg_cadence} spm</span>
              </>
            )}
          </div>
        </div>

        {/* Mobile compact distance + pace */}
        <div className="flex shrink-0 items-center gap-3 sm:hidden">
          <div className="text-right font-mono tabular-nums">
            <div className="text-sm font-medium text-ink">{formatDist(activity.distance_m)}</div>
            <div className="text-xs text-ink-secondary">
              {formatPaceUnit(activity.duration_s, activity.distance_m)}
            </div>
          </div>
          <ChevronRight
            className="h-4 w-4 text-ink-muted transition-transform duration-150 ease-[var(--ease-rk)] group-hover:translate-x-0.5 group-hover:text-ink"
            strokeWidth={1.5}
          />
        </div>

        {/* Desktop aligned Distance / Pace / Score / Chevron */}
        <span className="hidden text-right font-mono text-sm font-medium tabular-nums text-ink sm:block">
          {formatDist(activity.distance_m)}
        </span>
        <span className="hidden text-right font-mono text-sm tabular-nums text-ink-secondary sm:block">
          {formatPaceUnit(activity.duration_s, activity.distance_m)}
        </span>
        <span className="hidden text-right font-mono text-sm tabular-nums text-ink-secondary sm:block">
          {debrief.score}
        </span>
        <ChevronRight
          className="hidden h-4 w-4 text-ink-muted transition-transform duration-150 ease-[var(--ease-rk)] group-hover:translate-x-0.5 group-hover:text-ink sm:block"
          strokeWidth={1.5}
        />
      </button>
    );
  };

  const renderLoadBars = () => {
    const pathways = [
      {
        label: 'Low aerobic',
        value: lowAerobic ?? 0,
        min: lowMin,
        max: lowMax,
        status: lowMin == null ? 'Logged' : (lowAerobic ?? 0) < lowMin ? 'Below target' : 'In range',
        barClass: lowMin == null ? 'bg-ink-secondary' : (lowAerobic ?? 0) < lowMin ? 'bg-amber' : 'bg-sage',
      },
      {
        label: 'High aerobic',
        value: highAerobic ?? 0,
        min: highMin,
        max: highMax,
        status:
          highMin == null || highMax == null
            ? 'Logged'
            : (highAerobic ?? 0) > highMax
              ? 'Above target'
              : (highAerobic ?? 0) < highMin
                ? 'Low'
                : 'In range',
        barClass:
          highMin == null || highMax == null
            ? 'bg-ink-secondary'
            : (highAerobic ?? 0) > highMax
              ? 'bg-accent'
              : (highAerobic ?? 0) < highMin
                ? 'bg-amber'
                : 'bg-sage',
      },
      {
        label: 'Anaerobic',
        value: anaerobic ?? 0,
        min: anaMin,
        max: anaMax,
        status:
          anaMin == null || anaMax == null
            ? 'Logged'
            : (anaerobic ?? 0) > anaMax
              ? 'High'
              : (anaerobic ?? 0) < anaMin
                ? 'Low'
                : 'In range',
        barClass:
          anaMin == null || anaMax == null
            ? 'bg-ink-secondary'
            : (anaerobic ?? 0) > anaMax
              ? 'bg-accent'
              : (anaerobic ?? 0) < anaMin
                ? 'bg-amber'
                : 'bg-sage',
      },
    ];

    return (
      <div className="grid grid-cols-1 gap-x-8 gap-y-5 md:grid-cols-3">
        {pathways.map((b) => {
          const scaleMax = Math.max(1, b.max ?? 0, b.value);
          const fillRatio = Math.max(0, Math.min(1, b.value / scaleMax));
          const minTickPct = b.min != null ? Math.max(0, Math.min(100, (b.min / scaleMax) * 100)) : null;

          return (
            <div key={b.label}>
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium text-ink">{b.label}</span>
                <span className="text-ink-muted">{b.status}</span>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-2xl font-medium tabular-nums text-ink">
                  {Math.round(b.value)}
                </span>
                {b.min != null && b.max != null && (
                  <span className="font-mono text-xs tabular-nums text-ink-muted">
                    / {b.min}–{b.max}
                  </span>
                )}
              </div>
              <div className="relative mt-3 h-1 w-full">
                <div className="h-full w-full overflow-hidden rounded bg-[rgba(237,237,237,0.08)]">
                  <div
                    className={`h-full w-full origin-left rounded transition-transform duration-300 ease-[var(--ease-rk)] ${b.barClass}`}
                    style={{ transform: `scaleX(${fillRatio})` }}
                  />
                </div>
                {minTickPct != null && (
                  <span
                    className="pointer-events-none absolute -top-1 -bottom-1 w-px bg-[#ededed]/60"
                    style={{ left: `${minTickPct}%` }}
                    title={`Min target: ${b.min}`}
                  />
                )}
              </div>
              {b.min != null && (
                <div className="mt-2 font-mono text-xs tabular-nums text-ink-muted">
                  Min target {b.min}
                </div>
              )}
            </div>
          );
        })}
      </div>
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

  const batteryNote =
    activeRecord?.body_battery != null
      ? `Body battery ${activeRecord.body_battery} / 100${
          activeRecord.bb_charged != null && activeRecord.bb_drained != null
            ? ` · +${activeRecord.bb_charged} charged · −${activeRecord.bb_drained} drained`
            : activeRecord.bb_at_wake != null
              ? ` · Wake ${activeRecord.bb_at_wake}`
              : ''
        }`
      : null;

  return (
    <div className="rk-rise-in space-y-8">
      <input
        ref={fileInputRef}
        type="file"
        accept=".gpx,.tcx,.json"
        onChange={handleFileChange}
        className="hidden"
        aria-label="Import watch activity file"
      />

      {/* Header */}
      <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl">
          <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
            <span className="font-medium">{isDemoMode ? 'Sample athlete preview' : 'Daily brief'}</span>
            {health?.date && (
              <>
                <span>·</span>
                <span className="font-mono tabular-nums">{formatShortDate(health.date, true)}</span>
              </>
            )}
            {garmlink.connected && !isDemoMode && (
              <>
                <span>·</span>
                <span
                  className={`font-medium ${
                    garmlink.sync_source === 'garmlink_live' ? 'text-sage' : 'text-amber'
                  }`}
                >
                  {garmlink.sync_source === 'garmlink_live' ? 'Garmlink live' : 'Local cache'}
                </span>
                {garmlink.sync_source === 'garmlink_live' && (
                  <button
                    type="button"
                    onClick={onDisconnectGarmlink}
                    className="rk-focus ml-1 rounded text-ink-muted underline decoration-[rgba(237,237,237,0.2)] underline-offset-2 transition-colors duration-150 ease-[var(--ease-rk)] hover:text-ink"
                  >
                    Disconnect
                  </button>
                )}
              </>
            )}
          </div>
          <h1 className="mt-2 text-3xl font-medium leading-[1.12] text-ink sm:text-[40px]">
            {heroHeadline}
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-ink-secondary">{heroSub}</p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {/* Unit Switch */}
          <div
            className="inline-flex items-center rounded-lg border border-hairline bg-surface p-1 text-xs font-medium"
            role="group"
            aria-label="Distance units"
          >
            <button
              type="button"
              onClick={() => setUnitSystem('us')}
              aria-pressed={unitSystem === 'us'}
              className={`rk-focus rounded px-3 py-1 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                unitSystem === 'us' ? 'bg-surface-raised text-ink' : 'text-ink-muted hover:text-ink'
              }`}
            >
              mi
            </button>
            <button
              type="button"
              onClick={() => setUnitSystem('metric')}
              aria-pressed={unitSystem === 'metric'}
              className={`rk-focus rounded px-3 py-1 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                unitSystem === 'metric' ? 'bg-surface-raised text-ink' : 'text-ink-muted hover:text-ink'
              }`}
            >
              km
            </button>
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="rk-focus inline-flex items-center gap-2 rounded-lg border border-hairline bg-surface px-4 py-2 text-xs font-medium text-ink-secondary transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-surface-raised hover:text-ink active:scale-[0.98]"
          >
            <Upload className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
            <span>Import GPX / TCX</span>
          </button>

          {!garmlink.connected && (
            <button
              type="button"
              onClick={onConnectGarmlink}
              className="rk-focus inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-[#0f0f10] transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98]"
            >
              <Link2 className="h-4 w-4" strokeWidth={1.5} />
              <span>Connect Garmin</span>
            </button>
          )}
        </div>
      </header>

      {/* Underline Sub-Navigation */}
      <nav
        className="flex items-center gap-7 overflow-x-auto overflow-y-hidden border-b border-hairline"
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
              aria-current={active ? 'page' : undefined}
              className={`rk-focus relative whitespace-nowrap rounded-t pb-3 text-sm font-medium transition-colors duration-150 ease-[var(--ease-rk)] ${
                active ? 'text-ink' : 'text-ink-muted hover:text-ink-secondary'
              }`}
            >
              {t.label}
              {active && <span className="absolute right-0 bottom-0 left-0 h-[2px] bg-accent" />}
            </button>
          );
        })}
      </nav>

      {/* Garmlink Sync Error Banner */}
      {garmlink.error && (
        <section
          role="alert"
          data-testid="garmlink-error-banner"
          className="flex flex-col gap-3 rounded-2xl border border-danger/30 bg-danger/[0.08] px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 items-start gap-3">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" strokeWidth={1.5} />
            <div className="min-w-0">
              <div className="text-xs font-medium text-ink">Garmlink sync issue</div>
              <p className="mt-1 break-words text-xs leading-relaxed text-ink-secondary">
                {garmlink.error}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={garmlink.syncing}
              onClick={onSyncGarmlink}
              className="rk-focus inline-flex items-center gap-2 rounded-lg border border-hairline bg-surface-raised px-4 py-2 text-xs font-medium text-ink transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-4 w-4 ${garmlink.syncing ? 'animate-spin' : ''}`}
                strokeWidth={1.5}
              />
              <span>Retry</span>
            </button>
            <button
              type="button"
              disabled={garmlink.syncing}
              onClick={onConnectGarmlink}
              className="rk-focus inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-[#0f0f10] transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
            >
              <Link2 className="h-4 w-4" strokeWidth={1.5} />
              <span>Reconnect</span>
            </button>
          </div>
        </section>
      )}

      {/* Non-blocking Partial Sync Warnings Banner */}
      {!garmlink.error &&
        garmlink.sync_source === 'garmlink_live' &&
        (garmlink.warnings?.length ?? 0) > 0 && (
          <section
            data-testid="garmlink-warnings-banner"
            className="rounded-2xl border border-amber/30 bg-amber/[0.08] px-5 py-3 text-xs text-ink-secondary"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber" strokeWidth={1.5} />
                <span>
                  {garmlink.warnings!.length} Garmlink notice{garmlink.warnings!.length === 1 ? '' : 's'} during the last sync
                </span>
              </div>
              <button
                type="button"
                onClick={() => setWarningsExpanded((v) => !v)}
                aria-expanded={warningsExpanded}
                className="rk-focus rounded font-medium text-amber underline decoration-amber/40 underline-offset-2 transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-80"
              >
                {warningsExpanded ? 'Hide details' : 'View details'}
              </button>
            </div>
            {warningsExpanded && (
              <ul className="mt-3 space-y-1 border-t border-hairline pt-3 text-xs text-ink-secondary">
                {garmlink.warnings!.map((w, i) => (
                  <li key={i} className="break-words">
                    {w}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

      {/* Unconnected Welcome Panel */}
      {!hasAnyData && (
        <section className="rounded-2xl border border-hairline bg-surface p-8 sm:p-10">
          <div className="max-w-xl space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-accent">
              <Watch className="h-4 w-4" strokeWidth={1.5} />
              <span>No watch synced yet</span>
            </div>
            <h2 className="text-2xl font-medium text-ink">
              See every run coached in plain English
            </h2>
            <p className="text-sm leading-relaxed text-ink-secondary">
              Authorize Garmin via Garmlink, import a GPX/TCX file, or explore a sample athlete profile to click into runs and inspect coaching debriefs, sleep stages, and HRV trends
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onConnectGarmlink}
                className="rk-focus inline-flex items-center gap-2 rounded-lg bg-accent px-5 py-2 text-xs font-medium text-[#0f0f10] transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-90 active:scale-[0.98]"
              >
                <Link2 className="h-4 w-4" strokeWidth={1.5} />
                <span>Connect Garmin</span>
              </button>
              {onExploreDemo && (
                <button
                  type="button"
                  onClick={onExploreDemo}
                  data-testid="explore-demo-btn"
                  className="rk-focus inline-flex items-center gap-2 rounded-lg border border-hairline bg-surface-raised px-5 py-2 text-xs font-medium text-ink transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-[rgba(237,237,237,0.12)] active:scale-[0.98]"
                >
                  <Activity className="h-4 w-4 text-ink-secondary" strokeWidth={1.5} />
                  <span>Explore sample data</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rk-focus inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-medium text-ink-secondary transition-colors duration-150 ease-[var(--ease-rk)] hover:bg-surface-raised hover:text-ink active:scale-[0.98]"
              >
                <Upload className="h-4 w-4" strokeWidth={1.5} />
                <span>Upload file</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* SUB-VIEW 1: TODAY */}
      {subTab === 'today' && hasAnyData && (
        <div className="rk-fade-in space-y-10">
          {/* Promoted Training Readiness beside 3 compact vitals (or 4 vitals when readiness missing) */}
          {hasReadiness ? (
            <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
              <div className="lg:col-span-8">
                <TrainingReadinessCard
                  health={health}
                  variant="card"
                  footerNote={batteryNote}
                />
              </div>

              <section className="flex flex-col justify-between divide-y divide-hairline rounded-2xl border border-hairline bg-surface px-6 py-2 lg:col-span-4">
                <div className="py-4">
                  <div className="flex items-center gap-2 text-xs text-ink-muted">
                    <span>VO2 max</span>
                    <MetricInfoPopover metricKey="vdot" iconOnly />
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="font-mono text-2xl font-medium tabular-nums text-ink">
                      {activeRecord?.vo2max != null ? activeRecord.vo2max : '—'}
                    </span>
                    {activeRecord?.vo2max != null && (
                      <span className="text-xs text-ink-muted">ml/kg/min</span>
                    )}
                  </div>
                  <div className={`mt-1 text-xs ${vo2StatusColor(activeRecord?.training_status_phrase)}`}>
                    {activeRecord?.training_status_phrase
                      ? prettyPhrase(activeRecord.training_status_phrase)
                      : activeRecord?.vo2max != null
                        ? 'Measured by Garmin'
                        : 'Not synced'}
                  </div>
                </div>

                <div className="py-4">
                  <div className="text-xs text-ink-muted">Sleep</div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span className="font-mono text-2xl font-medium tabular-nums text-ink">
                      {activeRecord?.sleep_seconds
                        ? activeRecord.sleep_time_fmt ?? `${activeRecord.sleep_hours ?? ''}h`
                        : '—'}
                    </span>
                  </div>
                  <div className="mt-1 text-xs tabular-nums text-ink-muted">
                    {activeRecord?.sleep_seconds
                      ? activeRecord.sleep_score != null
                        ? `Score ${activeRecord.sleep_score} · Deep ${activeRecord.deep_min ?? 0}m`
                        : 'Recorded overnight'
                      : garmlink.sync_source === 'garmlink_live'
                        ? 'No sleep recorded'
                        : 'Not synced'}
                  </div>
                </div>

                <div className="py-4">
                  <div className="flex items-center gap-2 text-xs text-ink-muted">
                    <span>Overnight HRV</span>
                    <MetricInfoPopover metricKey="hrv" iconOnly />
                  </div>
                  <div className="mt-1 flex items-baseline gap-2">
                    <span
                      className={`font-mono text-2xl font-medium tabular-nums ${
                        isHrvLow ? 'text-amber' : 'text-ink'
                      }`}
                    >
                      {activeRecord?.hrv_last_night != null ? activeRecord.hrv_last_night : '—'}
                    </span>
                    {activeRecord?.hrv_last_night != null && (
                      <span className="text-xs text-ink-muted">ms</span>
                    )}
                  </div>
                  <div className="mt-1 text-xs tabular-nums text-ink-muted">
                    {activeRecord?.resting_hr != null
                      ? hasHrvBaseline
                        ? `RHR ${activeRecord.resting_hr} bpm · Base ${baselineLow}–${baselineHigh} ms`
                        : `RHR ${activeRecord.resting_hr} bpm`
                      : hasHrvBaseline
                        ? `Baseline ${baselineLow}–${baselineHigh} ms`
                        : 'Personal baseline pending'}
                  </div>
                </div>
              </section>
            </div>
          ) : (
            <section className="grid grid-cols-2 gap-x-8 gap-y-6 lg:grid-cols-4">
              <div>
                <div className="flex items-center gap-2 text-xs text-ink-muted">
                  <span>VO2 max</span>
                  <MetricInfoPopover metricKey="vdot" iconOnly />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="font-mono text-4xl font-medium tabular-nums text-ink">
                    {activeRecord?.vo2max != null ? activeRecord.vo2max : '—'}
                  </span>
                  {activeRecord?.vo2max != null && (
                    <span className="text-xs text-ink-muted">ml/kg/min</span>
                  )}
                </div>
                <div className={`mt-2 text-xs ${vo2StatusColor(activeRecord?.training_status_phrase)}`}>
                  {activeRecord?.training_status_phrase
                    ? prettyPhrase(activeRecord.training_status_phrase)
                    : activeRecord?.vo2max != null
                      ? 'Measured by Garmin'
                      : 'Not synced'}
                </div>
              </div>

              <div className="lg:border-l lg:border-hairline lg:pl-8">
                <div className="text-xs text-ink-muted">Body battery</div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="font-mono text-4xl font-medium tabular-nums text-ink">
                    {activeRecord?.body_battery != null ? activeRecord.body_battery : '—'}
                  </span>
                  {activeRecord?.body_battery != null && (
                    <span className="font-mono text-xs tabular-nums text-ink-muted">/ 100</span>
                  )}
                </div>
                <div className="mt-2 font-mono text-xs tabular-nums text-ink-muted">
                  {activeRecord?.bb_charged != null && activeRecord?.bb_drained != null
                    ? `+${activeRecord.bb_charged} charged · −${activeRecord.bb_drained} drained`
                    : activeRecord?.bb_at_wake != null
                      ? `Wake ${activeRecord.bb_at_wake}`
                      : 'Daily energy reserve'}
                </div>
              </div>

              <div className="lg:border-l lg:border-hairline lg:pl-8">
                <div className="text-xs text-ink-muted">Sleep</div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="font-mono text-4xl font-medium tabular-nums text-ink">
                    {activeRecord?.sleep_seconds
                      ? activeRecord.sleep_time_fmt ?? `${activeRecord.sleep_hours ?? ''}h`
                      : '—'}
                  </span>
                </div>
                <div className="mt-2 text-xs tabular-nums text-ink-muted">
                  {activeRecord?.sleep_seconds
                    ? activeRecord.sleep_score != null
                      ? `Score ${activeRecord.sleep_score} · Deep ${activeRecord.deep_min ?? 0}m`
                      : 'Recorded overnight'
                    : garmlink.sync_source === 'garmlink_live'
                      ? 'No sleep recorded'
                      : 'Not synced'}
                </div>
              </div>

              <div className="lg:border-l lg:border-hairline lg:pl-8">
                <div className="flex items-center gap-2 text-xs text-ink-muted">
                  <span>Overnight HRV</span>
                  <MetricInfoPopover metricKey="hrv" iconOnly />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span
                    className={`font-mono text-4xl font-medium tabular-nums ${
                      isHrvLow ? 'text-amber' : 'text-ink'
                    }`}
                  >
                    {activeRecord?.hrv_last_night != null ? activeRecord.hrv_last_night : '—'}
                  </span>
                  {activeRecord?.hrv_last_night != null && (
                    <span className="text-xs text-ink-muted">ms</span>
                  )}
                </div>
                <div className="mt-2 text-xs tabular-nums text-ink-muted">
                  {activeRecord?.resting_hr != null
                    ? hasHrvBaseline
                      ? `RHR ${activeRecord.resting_hr} bpm · Base ${baselineLow}–${baselineHigh} ms`
                      : `RHR ${activeRecord.resting_hr} bpm`
                    : hasHrvBaseline
                      ? `Baseline ${baselineLow}–${baselineHigh} ms`
                      : 'Personal baseline pending'}
                </div>
              </div>
            </section>
          )}

          {/* Daily Health Strip */}
          <DailyHealthRollupCard health={health} />

          {/* Recent Runs */}
          <section className="border-t border-hairline pt-8">
            <div className="mb-4 flex items-end justify-between gap-4">
              <div>
                <div className="text-xs font-medium text-ink-muted">Recent runs</div>
                <p className="mt-1 text-xs text-ink-secondary">
                  Select any run to inspect pacing, effort zone, and coaching notes
                </p>
              </div>
              {runningActivities.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSubTab('runs')}
                  className="rk-focus whitespace-nowrap rounded text-xs font-medium text-accent transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-80"
                >
                  All {runningActivities.length} runs →
                </button>
              )}
            </div>

            {analyzedRuns.length > 0 ? (
              <div>
                {renderRunColumnsHeader()}
                <div className="divide-y divide-hairline">
                  {analyzedRuns.slice(0, 6).map(renderRunRow)}
                </div>
              </div>
            ) : (
              <p className="py-6 text-sm text-ink-muted">
                No runs logged yet — import a GPX/TCX file or connect Garmin to inspect run debriefs
              </p>
            )}
          </section>

          {/* 4-Week Load Balance */}
          {hasLoadData && (
            <section className="border-t border-hairline pt-8">
              <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-ink-muted">4-week load balance</div>
                  <p className="mt-1 text-xs text-ink-secondary">
                    {isLowShortage
                      ? 'Low aerobic volume is below target — add conversational Zone 2 miles'
                      : 'Energy pathways are sitting inside healthy target bands'}
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs">
                  {activeRecord?.acwr_ratio != null && (
                    <span className="inline-flex items-center gap-2 font-mono tabular-nums text-ink-secondary">
                      ACWR <span className="font-medium text-ink">{activeRecord.acwr_ratio.toFixed(2)}</span>
                      <MetricInfoPopover metricKey="acwr" iconOnly />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setSubTab('fitness')}
                    className="rk-focus rounded font-medium text-ink-secondary transition-colors duration-150 ease-[var(--ease-rk)] hover:text-ink"
                  >
                    Full breakdown →
                  </button>
                </div>
              </div>
              {renderLoadBars()}
            </section>
          )}
        </div>
      )}

      {/* SUB-VIEW 2: RUNS */}
      {subTab === 'runs' && (
        <div className="rk-fade-in space-y-8">
          {/* 1 hero stat + 4 compact */}
          <section className="grid grid-cols-1 gap-6 border-b border-hairline pb-6 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-4">
              <div className="text-xs text-ink-muted">Total distance</div>
              <div className="mt-1 font-mono text-3xl font-medium tabular-nums text-ink sm:text-4xl">
                {formatDist(totalDistM)}
              </div>
              <div className="mt-1 font-mono text-xs tabular-nums text-ink-muted">
                {runningActivities.length} run{runningActivities.length === 1 ? '' : 's'} logged
              </div>
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4 lg:col-span-8">
              <div>
                <div className="text-xs text-ink-muted">Moving time</div>
                <div className="mt-1 font-mono text-xl font-medium tabular-nums text-ink">
                  {formatTime(totalDurS)}
                </div>
              </div>
              <div>
                <div className="text-xs text-ink-muted">Avg pace</div>
                <div className="mt-1 font-mono text-xl font-medium tabular-nums text-ink">
                  {totalDistM > 0 ? formatPaceUnit(totalDurS, totalDistM) : '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-ink-muted">Total climb</div>
                <div className="mt-1 font-mono text-xl font-medium tabular-nums text-ink">
                  {totalElevFt > 0 ? formatElev(totalElevFt) : '—'}
                </div>
              </div>
              <div>
                <div className="text-xs text-ink-muted">Avg HR</div>
                <div className="mt-1 font-mono text-xl font-medium tabular-nums text-ink">
                  {avgRunHr != null ? `${avgRunHr} bpm` : '—'}
                </div>
              </div>
            </div>
          </section>

          {/* Filter & Search Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div role="group" aria-label="Filter runs" className="flex flex-wrap items-center gap-2">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'hard', label: 'Hard & races' },
                  { id: 'easy', label: 'Easy & base' },
                  { id: 'short', label: 'Short & drills' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setRunFilter(f.id)}
                  aria-pressed={runFilter === f.id}
                  className={`rk-focus rounded-lg px-3 py-2 text-xs font-medium transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] ${
                    runFilter === f.id
                      ? 'bg-ink text-[#0f0f10]'
                      : 'text-ink-secondary hover:bg-surface hover:text-ink'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-muted"
                strokeWidth={1.5}
              />
              <input
                ref={searchInputRef}
                type="search"
                value={runQuery}
                onChange={(e) => setRunQuery(e.target.value)}
                placeholder="Search"
                aria-label="Search runs or dates"
                className="rk-focus w-full rounded-lg border border-hairline bg-surface py-2 pr-10 pl-9 text-xs text-ink placeholder:text-ink-muted transition-colors duration-150 ease-[var(--ease-rk)] focus:border-[rgba(237,237,237,0.22)]"
              />
              {!runQuery && (
                <kbd
                  aria-hidden="true"
                  className="rk-keycap pointer-events-none absolute top-1/2 right-2 -translate-y-1/2"
                >
                  /
                </kbd>
              )}
            </div>
          </div>

          {/* Clickable List */}
          {filteredRuns.length > 0 ? (
            <div>
              {renderRunColumnsHeader()}
              <div className="divide-y divide-hairline">{filteredRuns.map(renderRunRow)}</div>
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-hairline p-10 text-center">
              <Activity className="mx-auto h-4 w-4 text-ink-muted" strokeWidth={1.5} />
              <p className="mt-2 text-sm font-medium text-ink">No matching runs</p>
              <p className="mt-1 text-xs text-ink-muted">
                {activities.length === 0
                  ? 'Connect Garmin, import a GPX/TCX file, or try sample data'
                  : 'Try clearing your filter or search query'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* SUB-VIEW 3: HEALTH */}
      {subTab === 'health' && (
        <div className="rk-fade-in space-y-10">
          {/* Health Hero Moment: 30-day Overnight HRV */}
          <section>
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-ink-muted">30-day overnight HRV</div>
                <p className="mt-1 text-xs text-ink-secondary">
                  {hasHrvBaseline
                    ? `Shaded band marks your ${baselineLow}–${baselineHigh} ms personal baseline · gaps show unworn nights`
                    : 'Gaps show unworn nights · hover or focus any point for details'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-5 font-mono text-xs tabular-nums">
                <span className="text-ink-muted">
                  Last night{' '}
                  <span className={`font-medium ${isHrvLow ? 'text-amber' : 'text-ink'}`}>
                    {activeRecord?.hrv_last_night ?? '—'} ms
                  </span>
                </span>
                <span className="text-ink-muted">
                  7d avg{' '}
                  <span className="font-medium text-ink">
                    {activeRecord?.hrv_weekly_avg ?? '—'} ms
                  </span>
                </span>
                <span className="text-ink-muted">
                  RHR{' '}
                  <span className="font-medium text-ink">
                    {activeRecord?.resting_hr ?? '—'} bpm
                  </span>
                </span>
              </div>
            </div>

            <HrvTrendChart
              calendarDates={calendarDates}
              healthHistory={healthHistory}
              selectedDate={selectedDate}
              onSelectDate={setSelectedDate}
              baselineLow={baselineLow}
              baselineHigh={baselineHigh}
              hasHrvBaseline={hasHrvBaseline}
            />
          </section>

          {/* Selected Night Sleep Architecture (separated stages vs vitals) */}
          <section className="border-t border-hairline pt-8">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-ink-muted">
                  Sleep architecture · {formatShortDate(selectedDate, true)}
                </div>
                <div className="mt-2 flex items-baseline gap-3">
                  <span className="font-mono text-3xl font-medium tabular-nums text-ink sm:text-4xl">
                    {activeRecord?.sleep_seconds
                      ? activeRecord.sleep_time_fmt ?? `${activeRecord.sleep_hours ?? ''}h`
                      : 'Not recorded'}
                  </span>
                  {activeRecord?.sleep_score != null && (
                    <span className="text-sm text-ink-secondary">
                      Score{' '}
                      <span className="font-mono font-medium tabular-nums text-ink">
                        {activeRecord.sleep_score}
                      </span>{' '}
                      <span className="font-mono tabular-nums text-ink-muted">/ 100</span>
                    </span>
                  )}
                </div>
              </div>
              {healthHistory[0]?.date && healthHistory[0].date !== selectedDate && (
                <button
                  type="button"
                  onClick={() => setSelectedDate(healthHistory[0].date)}
                  className="rk-focus rounded text-xs font-medium text-accent transition-opacity duration-150 ease-[var(--ease-rk)] hover:opacity-80"
                >
                  Jump to latest ({formatShortDate(healthHistory[0].date)})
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
                  <div className="flex h-3 w-full overflow-hidden rounded bg-[rgba(237,237,237,0.06)]">
                    <div className="bg-[#7c93c3]" style={{ width: `${deepPct}%` }} title={`Deep ${deepPct}%`} />
                    <div className="bg-[#7c93c3]/45" style={{ width: `${lightPct}%` }} title={`Light ${lightPct}%`} />
                    <div className="bg-[#4cc38a]/75" style={{ width: `${remPct}%` }} title={`REM ${remPct}%`} />
                    <div className="bg-[#d99b38]/80" style={{ width: `${awakePct}%` }} title={`Awake ${awakePct}%`} />
                  </div>

                  {/* Row 1: Sleep stages */}
                  <div className="grid grid-cols-2 gap-x-8 gap-y-4 sm:grid-cols-4">
                    <div>
                      <div className="flex items-center gap-2 text-xs text-ink-muted">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#7c93c3]" /> Deep
                      </div>
                      <div className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {Math.floor(deepS / 60)}m{' '}
                        <span className="text-xs font-normal text-ink-muted">{deepPct}%</span>
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center gap-2 text-xs text-ink-muted">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#7c93c3]/45" /> Light
                      </div>
                      <div className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {Math.floor(lightS / 60)}m{' '}
                        <span className="text-xs font-normal text-ink-muted">{lightPct}%</span>
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center gap-2 text-xs text-ink-muted">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#4cc38a]/75" /> REM
                      </div>
                      <div className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {Math.floor(remS / 60)}m{' '}
                        <span className="text-xs font-normal text-ink-muted">{remPct}%</span>
                      </div>
                    </div>
                    <div>
                      <div className="flex items-center gap-2 text-xs text-ink-muted">
                        <span className="h-1.5 w-1.5 rounded-full bg-[#d99b38]/80" /> Awake
                      </div>
                      <div className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {Math.floor(awakeS / 60)}m{' '}
                        <span className="text-xs font-normal text-ink-muted">{awakePct}%</span>
                      </div>
                    </div>
                  </div>

                  {/* Row 2: Separated nightly vitals */}
                  <div className="grid grid-cols-1 gap-x-8 gap-y-4 border-t border-hairline pt-5 sm:grid-cols-3">
                    <div>
                      <div className="text-xs text-ink-muted">SpO2</div>
                      <div className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {sleepSpo2 != null ? `${sleepSpo2}%` : '—'}
                      </div>
                      {activeRecord.spo2_avg == null &&
                        sleepSpo2 != null &&
                        health?.spo2_date &&
                        health.spo2_date !== activeRecord.date && (
                          <div className="mt-1 text-xs text-ink-muted">
                            From {formatShortDate(health.spo2_date)}
                          </div>
                        )}
                    </div>
                    <div>
                      <div className="text-xs text-ink-muted">Respiration</div>
                      <div className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {activeRecord.respiration_avg != null ? (
                          <>
                            {activeRecord.respiration_avg}
                            <span className="ml-1 text-xs font-normal text-ink-muted">brpm</span>
                          </>
                        ) : (
                          '—'
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-ink-muted">Sleep stress</div>
                      <div className="mt-1 font-mono text-lg font-medium tabular-nums text-ink">
                        {activeRecord.sleep_stress_avg != null ? (
                          <>
                            {activeRecord.sleep_stress_avg}
                            <span className="ml-1 text-xs font-normal text-ink-muted">/ 100</span>
                          </>
                        ) : (
                          '—'
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })() : (
              <div className="mt-5 flex items-center gap-3 rounded-2xl border border-hairline bg-surface px-5 py-5 text-xs text-ink-secondary">
                <Moon className="h-4 w-4 shrink-0 text-ink-muted" strokeWidth={1.5} />
                <span>
                  No sleep stages recorded for {formatShortDate(selectedDate, true)} — select any measured night below to inspect it
                </span>
              </div>
            )}
          </section>

          {/* Demoted h-40 tonal 30-day sleep duration chart (exact 8h target line inside bar area) */}
          <section className="border-t border-hairline pt-8">
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <div className="text-xs font-medium text-ink-muted">30-day sleep duration</div>
                <p className="mt-1 text-xs text-ink-secondary">
                  Select any bar to inspect that night’s stages
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs text-ink-muted">
                <span className="inline-flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#7c93c3]" /> Deep
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#7c93c3]/45" /> Light
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#4cc38a]/75" /> REM
                </span>
                <span className="inline-flex items-center gap-2">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#d99b38]/80" /> Awake
                </span>
              </div>
            </div>

            <div className="rounded-2xl border border-hairline bg-surface p-5">
              <div className="overflow-x-auto">
                <div className="min-w-[460px]">
                  {/* Exact h-40 bar plot area (zero internal padding so 8/9 target line is exact) */}
                  <div className="relative flex h-40 items-end gap-1">
                    <div
                      className="pointer-events-none absolute right-0 left-0 z-10 border-b border-dashed border-[#4cc38a]/45"
                      style={{ bottom: `${(8 / 9) * 100}%` }}
                    >
                      <span className="absolute right-0 bottom-1 rounded bg-surface px-1 font-mono text-xs tabular-nums text-sage">
                        8h
                      </span>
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
                      const hPct = Math.min(100, (hrs / 9) * 100);
                      const niceD = formatShortDate(dateStr);

                      return (
                        <button
                          key={dateStr}
                          type="button"
                          onClick={() => setSelectedDate(dateStr)}
                          title={
                            hasSleep
                              ? `${niceD}: ${hrs.toFixed(1)}h (Score ${rec?.sleep_score ?? '—'})`
                              : `${niceD}: Not worn`
                          }
                          aria-label={
                            hasSleep
                              ? `${niceD}: ${hrs.toFixed(1)} hours sleep, score ${rec?.sleep_score ?? 'unavailable'}`
                              : `${niceD}: No sleep recorded`
                          }
                          className="rk-focus group relative flex h-full flex-1 items-end justify-center rounded-t"
                        >
                          {hasSleep ? (
                            <div
                              className={`flex w-full max-w-[20px] flex-col justify-end overflow-hidden rounded-t transition-opacity duration-150 ease-[var(--ease-rk)] ${
                                isSelected
                                  ? 'ring-1 ring-[#ededed]'
                                  : 'opacity-80 group-hover:opacity-100'
                              }`}
                              style={{ height: `${hPct}%` }}
                            >
                              <div className="w-full bg-[#d99b38]/80" style={{ height: `${(awake / winS) * 100}%` }} />
                              <div className="w-full bg-[#4cc38a]/75" style={{ height: `${(rem / winS) * 100}%` }} />
                              <div className="w-full bg-[#7c93c3]/45" style={{ height: `${(light / winS) * 100}%` }} />
                              <div className="w-full bg-[#7c93c3]" style={{ height: `${(deep / winS) * 100}%` }} />
                            </div>
                          ) : (
                            <div
                              className={`h-[2px] w-full max-w-[20px] rounded-sm ${
                                isSelected ? 'bg-[#ededed]' : 'bg-[rgba(237,237,237,0.12)]'
                              }`}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Weekly X-axis labels cleanly below the h-40 bar area */}
                  <div className="mt-2 flex items-center justify-between font-mono text-xs tabular-nums text-ink-muted">
                    {calendarDates
                      .filter((_, i) => i === 0 || i === 7 || i === 14 || i === 21 || i === calendarDates.length - 1)
                      .map((d) => (
                        <span key={d} className={d === selectedDate ? 'font-medium text-ink' : undefined}>
                          {formatShortDate(d)}
                        </span>
                      ))}
                  </div>
                </div>
              </div>
            </div>
          </section>

          <DailyHealthRollupCard health={health} />
        </div>
      )}

      {/* SUB-VIEW 4: FITNESS & GEAR */}
      {subTab === 'fitness' && (
        <div className="rk-fade-in space-y-10">
          {/* Top Metrics */}
          <section className="grid grid-cols-2 gap-x-8 gap-y-6 md:grid-cols-4">
            <div>
              <div className="text-xs text-ink-muted">VO2 max</div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-mono text-3xl font-medium tabular-nums text-ink">
                  {activeRecord?.vo2max ?? '—'}
                </span>
                {activeRecord?.vo2max != null && (
                  <span className="text-xs text-ink-muted">ml/kg/min</span>
                )}
              </div>
              <div className={`mt-1 text-xs ${vo2StatusColor(activeRecord?.training_status_phrase)}`}>
                {activeRecord?.training_status_phrase
                  ? prettyPhrase(activeRecord.training_status_phrase)
                  : activeRecord?.vo2max != null
                    ? 'Garmin estimate'
                    : 'Not synced'}
              </div>
            </div>
            <div>
              <div className="text-xs text-ink-muted">Acute load (7d)</div>
              <div className="mt-2 font-mono text-3xl font-medium tabular-nums text-ink">
                {activeRecord?.acute_load ?? '—'}
              </div>
              <div className="mt-1 font-mono text-xs tabular-nums text-ink-muted">
                Chronic {activeRecord?.chronic_load ?? '—'}
              </div>
            </div>
            <div>
              <div className="flex items-center gap-2 text-xs text-ink-muted">
                <span>Workload ratio (ACWR)</span>
                <MetricInfoPopover metricKey="acwr" iconOnly />
              </div>
              <div className="mt-2 font-mono text-3xl font-medium tabular-nums text-ink">
                {activeRecord?.acwr_ratio != null ? activeRecord.acwr_ratio.toFixed(2) : '—'}
              </div>
              <div className="mt-1 text-xs tabular-nums text-ink-muted">Sweet spot 0.8–1.3</div>
            </div>
            <div>
              <div className="text-xs text-ink-muted">Low aerobic focus</div>
              <div className="mt-2 font-mono text-3xl font-medium tabular-nums text-ink">
                {lowAerobic != null ? Math.round(lowAerobic) : '—'}
              </div>
              <div
                className={`mt-1 text-xs tabular-nums ${
                  lowAerobic == null ? 'text-ink-muted' : isLowShortage ? 'text-amber' : 'text-sage'
                }`}
              >
                {lowAerobic != null
                  ? lowMin != null && lowMax != null
                    ? `Target ${lowMin}–${lowMax}`
                    : 'Garmin 4-week load'
                  : 'Not synced'}
              </div>
            </div>
          </section>

          {hasLoadData && (
            <section className="border-t border-hairline pt-8">
              <div className="mb-5">
                <div className="text-xs font-medium text-ink-muted">4-week load balance</div>
                <p className="mt-1 text-xs text-ink-secondary">
                  Vertical tick marks show minimum target thresholds per pathway
                </p>
              </div>
              {renderLoadBars()}
            </section>
          )}

          <TrainingReadinessCard health={health} variant="section" />
          <GarminPhysiologyCard health={health} />

          {/* Zones & Personal Records */}
          <section className="grid grid-cols-1 gap-10 border-t border-hairline pt-8 lg:grid-cols-2">
            <div>
              <div className="mb-2 text-xs font-medium text-ink-muted">Heart rate zones</div>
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
                <p className="mt-2 text-xs text-ink-muted">
                  Default estimate — connect Garmin to pull your exact zones
                </p>
              )}
            </div>

            <div>
              <div className="mb-2 text-xs font-medium text-ink-muted">Personal records</div>
              {dedupedPrs.length > 0 || health?.longest_run_m != null ? (
                <div className="divide-y divide-hairline">
                  {dedupedPrs.map((e) => (
                    <div key={e.id} className="flex items-center justify-between py-3 text-xs">
                      <div className="min-w-0">
                        <span className="font-medium text-ink">{e.label}</span>
                        <span className="ml-2 font-mono tabular-nums text-ink-muted">
                          {formatShortDate(e.date, true)}
                        </span>
                      </div>
                      <div className="shrink-0 font-mono tabular-nums">
                        <span className="font-medium text-ink">{formatTime(e.time_s)}</span>
                        <span className="ml-3 text-ink-muted">
                          {formatPaceUnit(e.time_s, e.distance_m)}
                        </span>
                      </div>
                    </div>
                  ))}
                  {health?.longest_run_m != null && (
                    <div className="flex items-center justify-between py-3 text-xs">
                      <div className="min-w-0">
                        <span className="font-medium text-ink">Longest run</span>
                        {health.longest_run_date && (
                          <span className="ml-2 font-mono tabular-nums text-ink-muted">
                            {formatShortDate(health.longest_run_date, true)}
                          </span>
                        )}
                      </div>
                      <span className="font-mono font-medium tabular-nums text-ink">
                        {formatDist(health.longest_run_m)}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="py-4 text-xs text-ink-muted">No personal records recorded yet</p>
              )}
            </div>
          </section>

          {/* Shoes & Gear */}
          <section className="border-t border-hairline pt-8">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-baseline gap-3">
                <span className="text-xs font-medium text-ink-muted">Shoe rotation</span>
                <span className="font-mono text-xs tabular-nums text-ink-muted">
                  Ticks at 50% / 80% wear
                </span>
              </div>
              <button
                type="button"
                onClick={onGoToPredict ?? onGoToAiPlan}
                className="rk-focus rounded text-xs font-medium text-ink-secondary transition-colors duration-150 ease-[var(--ease-rk)] hover:text-ink"
              >
                Compare shoes in Predict →
              </button>
            </div>
            {activeGearList.length > 0 ? (
              <div className="grid grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-3">
                {activeGearList.map((g) => {
                  const limitMi = g.max_distance_miles > 0 ? g.max_distance_miles : 400;
                  const remainingMi = computeGearRemainingMiles(g.distance_miles, limitMi);
                  const pct = Math.max(
                    0,
                    Math.min(100, (g.distance_miles / limitMi) * 100)
                  );
                  const distVal = unitSystem === 'metric' ? g.distance_miles * 1.609344 : g.distance_miles;
                  const maxVal = unitSystem === 'metric' ? limitMi * 1.609344 : limitMi;
                  const remVal = unitSystem === 'metric' ? remainingMi * 1.609344 : remainingMi;
                  const unitLabel = unitSystem === 'metric' ? 'km' : 'mi';
                  const barClass = pct >= 80 ? 'bg-danger' : pct >= 50 ? 'bg-amber' : 'bg-sage';
                  const showBrand = !isUnknownGearLabel(g.brand);
                  const showStatus = !isUnknownGearLabel(g.status);

                  return (
                    <div key={g.gear_id}>
                      <div className="flex items-baseline justify-between gap-2">
                        <div className="min-w-0">
                          {showBrand && <div className="text-xs text-ink-muted">{g.brand}</div>}
                          <div className="truncate text-sm font-medium text-ink">{g.name}</div>
                        </div>
                        <span className="shrink-0 font-mono text-xs tabular-nums text-ink-secondary">
                          {distVal.toFixed(0)} / {maxVal.toFixed(0)} {unitLabel}
                        </span>
                      </div>
                      <div className="relative mt-3 h-1 w-full">
                        <div className="h-full w-full overflow-hidden rounded bg-[rgba(237,237,237,0.08)]">
                          <div
                            className={`h-full w-full origin-left rounded transition-transform duration-300 ease-[var(--ease-rk)] ${barClass}`}
                            style={{ transform: `scaleX(${pct / 100})` }}
                          />
                        </div>
                        <span
                          className="pointer-events-none absolute -top-1 -bottom-1 w-px bg-[#ededed]/35"
                          style={{ left: '50%' }}
                          title="50% worn"
                        />
                        <span
                          className="pointer-events-none absolute -top-1 -bottom-1 w-px bg-[#ededed]/55"
                          style={{ left: '80%' }}
                          title="80% worn"
                        />
                      </div>
                      <div className="mt-2 font-mono text-xs tabular-nums text-ink-muted">
                        {remVal.toFixed(0)} {unitLabel} left{showStatus ? ` · ${g.status}` : ''}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-ink-muted">
                No shoes synced from Garmin yet — compare racing shoes anytime in Predict
              </p>
            )}
          </section>
        </div>
      )}

      {/* Slide-Over Run Coaching Debrief Drawer */}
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
