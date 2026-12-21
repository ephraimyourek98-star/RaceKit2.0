import { formatTime } from './predictionEngine';
import type { HealthSnapshot, TrainingZones, WatchActivity } from './types';

export type RunCategory =
  | 'race'
  | 'speed'
  | 'threshold'
  | 'long'
  | 'steady'
  | 'easy'
  | 'recovery'
  | 'short';

export interface RunPoint {
  title: string;
  detail: string;
}

export interface RunFix {
  action: string;
  target: string;
}

export interface RunAdaptation {
  system: string;
  impact: string;
  level: 'Primary' | 'Secondary';
}

export interface RunIntervalSummary {
  work_count: number;
  work_distance_m: number;
  work_duration_s: number;
  work_pace_s_per_km: number | null;
  work_pace_s_per_mi: number | null;
  fastest_rep_pace_s_per_km?: number | null;
  fastest_rep_pace_s_per_mi?: number | null;
  rest_count?: number;
  rest_distance_m?: number;
  rest_duration_s?: number;
}

export interface RunDebrief {
  category: RunCategory;
  categoryLabel: string;
  filterGroup: 'hard' | 'easy' | 'short';
  verdict: 'Strong' | 'Solid' | 'Easy Win' | 'Push Carefully' | 'Needs Data';
  score: number;
  headline: string;
  summary: string;
  paceSPerMi: number | null;
  paceFmt: string;
  paceKmFmt: string;
  distMi: number;
  distKm: number;
  elevPerMiFt: number;
  elevPerKmM: number;
  pctMaxHr: number | null;
  zoneIndex: number | null;
  zoneLabel: string | null;
  estStrideM: number | null;
  estSteps: number | null;
  well: RunPoint[];
  bad: RunPoint[];
  fixes: RunFix[];
  helped: RunAdaptation[];
  coachPrompt: string;
}

const TRAINING_EFFECT_LABELS: Record<string, string> = {
  ANAEROBIC_CAPACITY: 'Anaerobic Capacity',
  VO2_MAX: 'VO2 Max',
  VO2MAX: 'VO2 Max',
  LACTATE_THRESHOLD: 'Lactate Threshold',
  TEMPO: 'Tempo',
  AEROBIC_BASE: 'Aerobic Base',
  HIGH_AEROBIC: 'High Aerobic',
  RECOVERY: 'Recovery',
  SPEED: 'Speed',
  SPRINT: 'Sprint',
  NO_BENEFIT: 'No Benefit',
  OVERREACHING: 'Overreaching',
};

/** Format Garmin's raw trainingEffectLabel (e.g. ANAEROBIC_CAPACITY -> Anaerobic Capacity). */
export function formatTrainingEffectLabel(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '—';
  const trimmed = raw.trim();
  if (!trimmed) return '—';
  const upper = trimmed.toUpperCase();
  if (TRAINING_EFFECT_LABELS[upper]) return TRAINING_EFFECT_LABELS[upper];
  return trimmed
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .replace(/\bVo2\b/g, 'VO2');
}

/** Return true when an activity was logged on a track. */
export function isTrackWorkoutActivity(activity: Pick<WatchActivity, 'activity_type' | 'name'>): boolean {
  return (
    /track/i.test(String(activity.activity_type ?? '')) ||
    /\btrack\b/i.test(String(activity.name ?? ''))
  );
}

/** Format track distances strictly in meters (e.g. 7,360 m, 600 m). */
export function formatTrackMeters(meters: number): string {
  return `${Math.max(0, Math.round(meters)).toLocaleString('en-US')} m`;
}

function fmtMinSec(sec: number): string {
  const rounded = Math.max(0, Math.round(sec));
  const m = Math.floor(rounded / 60);
  const s = rounded % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function estimateMaxHr(
  activity: WatchActivity,
  health: HealthSnapshot | null,
  allActivities: WatchActivity[]
): number {
  const fromZones = health?.hr_zones?.find((z) => z.zone === 5)?.high ?? null;
  const maxSeen = allActivities.reduce((m, a) => Math.max(m, a.max_hr ?? 0), activity.max_hr ?? 0);
  if (fromZones && fromZones >= maxSeen && fromZones >= 170) return fromZones;
  if (maxSeen >= 175 && maxSeen <= 225) return maxSeen;
  if (health?.lthr_bpm && health.lthr_bpm >= 140) return Math.round(health.lthr_bpm / 0.9);
  return 202;
}

export function getHrZone(
  avgHr: number | null,
  maxHr: number,
  health: HealthSnapshot | null
): {
  index: number;
  label: string;
} | null {
  if (avgHr == null || avgHr <= 0) return null;
  if (health?.hr_zones && health.hr_zones.length >= 5) {
    const sorted = [...health.hr_zones].sort((a, b) => a.zone - b.zone);
    for (const z of sorted) {
      const high = z.high ?? 999;
      if (avgHr <= high) {
        const names = ['Recovery', 'Aerobic Base', 'Tempo', 'Threshold', 'VO2 Max'];
        return { index: z.zone, label: `Z${z.zone} · ${names[Math.min(4, Math.max(0, z.zone - 1))]}` };
      }
    }
    return { index: 5, label: 'Z5 · VO2 Max' };
  }
  const pct = avgHr / Math.max(150, maxHr);
  if (pct < 0.67) return { index: 1, label: 'Z1 · Recovery' };
  if (pct < 0.77) return { index: 2, label: 'Z2 · Aerobic Base' };
  if (pct < 0.85) return { index: 3, label: 'Z3 · Tempo' };
  if (pct < 0.92) return { index: 4, label: 'Z4 · Threshold' };
  return { index: 5, label: 'Z5 · VO2 Max' };
}

export interface RunAnalysisContext {
  health?: HealthSnapshot | null;
  zones?: TrainingZones | null;
  allActivities?: WatchActivity[];
  intervals?: RunIntervalSummary | null;
  teLabel?: string | null;
}

export function analyzeRun(activity: WatchActivity, ctx: RunAnalysisContext = {}): RunDebrief {
  const health = ctx.health ?? null;
  const zones = ctx.zones ?? null;
  const all = ctx.allActivities ?? [];
  const intervals = ctx.intervals && ctx.intervals.work_count >= 2 ? ctx.intervals : null;
  const hasLoadedDetail = ctx.intervals !== undefined;

  const distM = Math.max(0, activity.distance_m);
  const distMi = distM / 1609.344;
  const distKm = distM / 1000;
  const durS = Math.max(0, activity.duration_s);
  const paceSPerMi = distMi > 0.05 && durS > 0 ? durS / distMi : null;
  const paceSPerKm = distKm > 0.08 && durS > 0 ? durS / distKm : null;
  const paceFmt = paceSPerMi != null ? `${fmtMinSec(paceSPerMi)}/mi` : '—';
  const paceKmFmt = paceSPerKm != null ? `${fmtMinSec(paceSPerKm)}/km` : '—';

  const elevFt = Math.max(0, activity.elevation_gain_ft ?? 0);
  const elevPerMiFt = distMi >= 0.25 ? Math.round(elevFt / distMi) : 0;
  const elevPerKmM = distKm >= 0.4 ? Math.round((elevFt * 0.3048) / distKm) : 0;

  const maxHrRef = estimateMaxHr(activity, health, all);
  const pctMaxHr =
    activity.avg_hr != null && activity.avg_hr > 0
      ? Math.round((activity.avg_hr / maxHrRef) * 100)
      : null;
  const zoneInfo = getHrZone(activity.avg_hr, maxHrRef, health);

  const avgCadence =
    activity.avg_cadence != null && activity.avg_cadence > 0 ? activity.avg_cadence : null;
  const estSteps = avgCadence != null && durS > 0 ? Math.round((avgCadence * durS) / 60) : null;
  const estStrideM =
    estSteps != null && estSteps > 0 && distM > 50 && avgCadence != null && avgCadence >= 110
      ? Number((distM / estSteps).toFixed(2))
      : null;

  const marathonPace = zones?.marathon?.pace_s ?? 430;
  const thresholdPace = zones?.threshold?.pace_s ?? 385;
  const intervalPace = zones?.interval?.pace_s ?? 355;

  const isTrack = isTrackWorkoutActivity(activity);
  const distDisplay = isTrack ? formatTrackMeters(distM) : `${distMi.toFixed(2)} mi`;

  const isVeryShort = distMi < 0.75 || durS < 300;
  const isMileEffort = distMi >= 0.85 && distMi <= 1.25 && paceSPerMi != null && paceSPerMi <= thresholdPace;
  const isFastPace = paceSPerMi != null && paceSPerMi <= intervalPace + 12;
  const isFastShortRep = paceSPerMi != null && paceSPerMi <= 378; // <= ~6:18/mi
  const isWarmupCooldownShort = paceSPerMi != null && paceSPerMi > 378 && paceSPerMi <= 580; // 6:19–9:40/mi
  const isThresholdPace = paceSPerMi != null && paceSPerMi <= thresholdPace + 18;
  const isSteadyPace = paceSPerMi != null && paceSPerMi <= marathonPace + 18;
  const isHighHr = pctMaxHr != null && pctMaxHr >= 88;
  const isVeryHighHr = pctMaxHr != null && pctMaxHr >= 92;
  const hasHighPeakHr = activity.max_hr != null && activity.max_hr >= maxHrRef - 18;
  const hasAnaerobicTrackTe =
    (activity.anaerobic_te != null && activity.anaerobic_te >= 2.5) ||
    /ANAEROBIC|SPEED|SPRINT/i.test(String(ctx.teLabel ?? ''));

  // Non-track road/XC runs are ONLY intervals when actual interval splits are confirmed.
  // Track runs may infer Track Intervals from summary HR/TE before split details load.
  const isTrackIntervals =
    Boolean(intervals) ||
    (!hasLoadedDetail &&
      isTrack &&
      !isVeryShort &&
      (hasAnaerobicTrackTe ||
        (activity.avg_hr != null && activity.avg_hr >= 158) ||
        (hasHighPeakHr && distMi >= 1.5 && durS >= 600)));

  const isLowCadenceWalk =
    !isTrackIntervals &&
    !isTrack &&
    avgCadence != null &&
    avgCadence < 120 &&
    paceSPerMi != null &&
    paceSPerMi > 660;

  let category: RunCategory = 'easy';
  let categoryLabel = 'Easy Aerobic';
  let filterGroup: 'hard' | 'easy' | 'short' = 'easy';

  if (intervals) {
    category = 'speed';
    categoryLabel = isTrack ? 'Track Intervals' : 'Intervals / Speed Work';
    filterGroup = 'hard';
  } else if (isVeryShort) {
    category = 'short';
    categoryLabel = isFastShortRep
      ? 'Speed Rep / Strides'
      : isWarmupCooldownShort
        ? 'Warmup / Cooldown'
        : 'Short Shakeout / Drill';
    filterGroup = 'short';
  } else if (isMileEffort) {
    category = 'race';
    categoryLabel = '1600m / Mile Effort';
    filterGroup = 'hard';
  } else if (distMi >= 2.8 && distMi <= 3.35 && paceSPerMi != null && paceSPerMi <= thresholdPace + 10) {
    category = 'race';
    categoryLabel = 'Hard 5K Effort';
    filterGroup = 'hard';
  } else if (isTrackIntervals) {
    category = 'speed';
    categoryLabel = isTrack ? 'Track Intervals' : 'Intervals / Speed Work';
    filterGroup = 'hard';
  } else if (distMi >= 7.0) {
    category = 'long';
    categoryLabel = 'Long Run';
    filterGroup = 'easy';
  } else if (isFastPace && durS <= 1500) {
    category = 'speed';
    categoryLabel = 'VO2 / Speed Work';
    filterGroup = 'hard';
  } else if (isThresholdPace || (isHighHr && distMi >= 2.0 && paceSPerMi != null && paceSPerMi <= marathonPace + 25)) {
    category = 'threshold';
    categoryLabel = isThresholdPace ? 'Threshold / Tempo' : 'High-Effort Run';
    filterGroup = 'hard';
  } else if (isSteadyPace) {
    category = 'steady';
    categoryLabel = 'Steady Aerobic';
    filterGroup = 'easy';
  } else if ((zoneInfo && zoneInfo.index <= 1) || isLowCadenceWalk) {
    category = 'recovery';
    categoryLabel = isLowCadenceWalk ? 'Run / Walk Session' : 'Recovery Run';
    filterGroup = 'easy';
  } else {
    category = 'easy';
    categoryLabel = 'Easy Aerobic';
    filterGroup = 'easy';
  }

  // Pace is ALWAYS min/mile; track distances are ALWAYS meters
  const workPaceMiFmt =
    intervals?.work_pace_s_per_mi != null
      ? `${fmtMinSec(intervals.work_pace_s_per_mi)}/mi`
      : intervals?.work_pace_s_per_km != null
        ? `${fmtMinSec(intervals.work_pace_s_per_km * 1.609344)}/mi`
        : null;
  const fastestRepMiFmt =
    intervals?.fastest_rep_pace_s_per_mi != null
      ? `${fmtMinSec(intervals.fastest_rep_pace_s_per_mi)}/mi`
      : intervals?.fastest_rep_pace_s_per_km != null
        ? `${fmtMinSec(intervals.fastest_rep_pace_s_per_km * 1.609344)}/mi`
        : null;
  const workDistLabel = intervals
    ? isTrack
      ? formatTrackMeters(intervals.work_distance_m)
      : `${(intervals.work_distance_m / 1609.344).toFixed(2)} mi`
    : null;

  const runningPeers = all.filter((a) => a.id !== activity.id && a.distance_m >= 1200);
  const peerAvgDistMi =
    runningPeers.length > 0
      ? runningPeers.reduce((s, a) => s + a.distance_m / 1609.344, 0) / runningPeers.length
      : null;

  const isHrvSuppressed =
    health?.hrv_last_night != null && health.hrv_last_night < (health.hrv_baseline_low ?? 48);
  const isLowAerobicShort =
    health?.training_balance_feedback === 'AEROBIC_LOW_SHORTAGE' ||
    (health?.load_aerobic_low != null &&
      health?.load_aerobic_low_min != null &&
      health.load_aerobic_low < health.load_aerobic_low_min);

  const well: RunPoint[] = [];
  const bad: RunPoint[] = [];
  const fixes: RunFix[] = [];
  const helped: RunAdaptation[] = [];

  let score = 78;

  // ── 1. Pace vs Heart Rate Efficiency ──
  if (intervals && workPaceMiFmt) {
    score += 10;
    well.push({
      title: `Fast work reps (${intervals.work_count} intervals)`,
      detail: `Averaged ${workPaceMiFmt} across ${workDistLabel} of active work${
        fastestRepMiFmt ? `, peaking at ${fastestRepMiFmt}` : ''
      }.`,
    });
    if (activity.max_hr != null && activity.max_hr >= maxHrRef - 16) {
      well.push({
        title: 'Strong anaerobic effort ceiling',
        detail: `Peaked at ${activity.max_hr} bpm across the interval set — real speed and VO2 stimulus.`,
      });
    }
  } else if (activity.avg_hr != null && paceSPerMi != null) {
    if (category === 'easy' || category === 'recovery') {
      if (zoneInfo && zoneInfo.index <= 2 && !isLowCadenceWalk) {
        score += 9;
        well.push({
          title: 'Controlled aerobic effort',
          detail: `Averaged ${activity.avg_hr} bpm (${pctMaxHr}% of max) at ${paceFmt} — right in the sustainable aerobic zone.`,
        });
      } else if (pctMaxHr != null && pctMaxHr >= 84 && !isLowCadenceWalk) {
        score -= 11;
        bad.push({
          title: 'Heart rate drifted high for this pace',
          detail: `You averaged ${activity.avg_hr} bpm (${pctMaxHr}% of max) while running ${paceFmt}. That adds fatigue without the speed benefit of a true workout.`,
        });
        fixes.push({
          action: 'Cap your easy-day pace or add short walk resets on climbs',
          target: `Keep avg HR under ${Math.round(maxHrRef * 0.77)} bpm (Z2 · ${zones?.easy?.label ?? 'easy effort'})`,
        });
      }
    } else if (category === 'race') {
      score += 10;
      well.push({
        title: 'Committed race-level output',
        detail: `Held ${paceFmt} over ${distDisplay} at ${activity.avg_hr} bpm avg${
          activity.max_hr ? ` (peaking at ${activity.max_hr} bpm)` : ''
        }.`,
      });
      if (activity.max_hr != null && activity.max_hr >= maxHrRef - 4) {
        well.push({
          title: 'Strong finishing drive',
          detail: `Reached ${activity.max_hr} bpm — evidence you were willing to dig deep near your ceiling.`,
        });
      }
    } else if (category === 'threshold' || category === 'speed') {
      if (isTrackIntervals) {
        score += 8;
        well.push({
          title: 'High-intensity track interval stimulus',
          detail: `Averaged ${activity.avg_hr} bpm${activity.max_hr ? ` (peak ${activity.max_hr} bpm)` : ''} across ${distDisplay} total including recovery reps.`,
        });
      } else if (zoneInfo && zoneInfo.index >= 4) {
        score += 6;
        well.push({
          title: 'Hit the intended intensity window',
          detail: `Averaged ${activity.avg_hr} bpm (${zoneInfo.label}) — solid stimulus at ${paceFmt}.`,
        });
      }
      if (!isTrackIntervals && isVeryHighHr && distMi >= 2.5 && !isThresholdPace) {
        score -= 9;
        bad.push({
          title: 'Cardiac strain exceeded pace output',
          detail: `${paceFmt} pushed avg HR to ${activity.avg_hr} bpm (${pctMaxHr}% of max). Likely heat, residual fatigue, hills, or starting too fast.`,
        });
        fixes.push({
          action: 'Open the first mile 10–15 sec/mi calmer and check hydration/sleep beforehand',
          target: `Aim for even splits around ${zones?.threshold?.label ?? fmtMinSec(Math.max(300, paceSPerMi - 5)) + '/mi'}`,
        });
      }
    }
  } else if (activity.avg_hr == null) {
    bad.push({
      title: 'No heart-rate data recorded',
      detail: 'Without HR, effort scoring has to rely on pace and elevation alone.',
    });
    fixes.push({
      action: 'Snug the watch band 1–2 notches above the wrist bone before running',
      target: 'Capture continuous optical HR for zone accuracy',
    });
  }

  // ── 2. Cadence & Mechanics ──
  if (avgCadence != null && !isTrackIntervals) {
    if (isLowCadenceWalk) {
      score -= 8;
      bad.push({
        title: `Frequent pauses or walking (${avgCadence} spm avg)`,
        detail: `${distDisplay} took ${formatTime(durS)} (${paceFmt}), pulling average cadence down to ${avgCadence} spm.`,
      });
      fixes.push({
        action: 'Swap unplanned stops for steady jogging or structured walk/run intervals',
        target: 'Target 155–168 spm during running segments',
      });
    } else if (avgCadence >= 170) {
      score += 6;
      well.push({
        title: 'Quick, economical turnover',
        detail: `Averaged ${avgCadence} spm${estStrideM ? ` (~${estStrideM} m stride)` : ''}, reducing braking force and keeping leg stiffness efficient.`,
      });
    } else if (avgCadence >= 162 && category !== 'race' && category !== 'speed') {
      score += 3;
      well.push({
        title: 'Solid everyday cadence',
        detail: `Held ${avgCadence} spm across the run — stable rhythm with low overstriding risk.`,
      });
    } else if (avgCadence < 158 && !isVeryShort) {
      score -= 5;
      bad.push({
        title: `Cadence sat slightly low (${avgCadence} spm)`,
        detail: 'Lower turnover often means longer ground-contact time and extra quad/shin loading, especially when tired.',
      });
      fixes.push({
        action: 'Add 4 × 15-second quick-feet strides twice a week after easy runs',
        target: `Lift rhythm toward ${category === 'race' || category === 'speed' ? '176–184' : '165–172'} spm`,
      });
    }
  }

  // ── 3. Terrain & Elevation Toughness ──
  if (elevPerMiFt >= 50 && distMi >= 1.0) {
    score += 5;
    well.push({
      title: 'Handled meaningful climbing',
      detail: `Logged +${Math.round(elevFt)} ft (${elevPerMiFt} ft/mi), building hill strength and eccentric quad resilience.`,
    });
    if (isHighHr && category !== 'race') {
      bad.push({
        title: 'Hills drove effort spikes',
        detail: `Climbing ${elevPerMiFt} ft/mi raises heart rate fast — pushing the same pace uphill compounds fatigue.`,
      });
      fixes.push({
        action: 'Run hills by effort, not watch pace; shorten stride and pump arms up crests',
        target: 'Hold steady breathing until the top, then recover over the first 100 m downhill',
      });
    }
  } else if (distMi >= 2.0 && elevPerMiFt <= 12 && !isTrackIntervals) {
    well.push({
      title: 'Clean flat pacing course',
      detail: `Only +${Math.round(elevFt)} ft of gain — ideal surface for dialing in exact rhythm and checking fitness.`,
    });
  }

  // ── 4. Volume & Recovery Context ──
  if (category === 'short') {
    score = Math.min(score, isFastShortRep ? 84 : 76);
    if (!isFastShortRep) {
      bad.push({
        title: 'Short standalone clip',
        detail: `At ${distDisplay} (${formatTime(durS)}), this looks like a warmup, cooldown, or drill rather than a full workout.`,
      });
      fixes.push({
        action: 'Keep logging reps inside one structured workout when tracking full-session load',
        target: 'Warmup + main set + cooldown gives cleaner pace & HR trends',
      });
    }
  } else if (peerAvgDistMi != null && distMi >= peerAvgDistMi * 1.25) {
    score += 4;
    well.push({
      title: 'Above-average session volume',
      detail: `${distDisplay} is ${Math.round(((distMi / peerAvgDistMi) - 1) * 100)}% longer than your recent average (${peerAvgDistMi.toFixed(2)} mi).`,
    });
  }

  if ((category === 'race' || category === 'speed' || category === 'threshold') && (isHighHr || hasHighPeakHr)) {
    if (isHrvSuppressed) {
      bad.push({
        title: 'Hard effort during suppressed HRV',
        detail: `Latest HRV (${health?.hrv_last_night} ms) sits below your ${health?.hrv_baseline_low ?? 48} ms baseline — follow with easy recovery miles.`,
      });
      fixes.push({
        action: 'Pair this hard session with an easy aerobic or rest day next',
        target: `Stay easy (${zones?.easy?.label ?? 'conversational'}) until HRV rebounds above ${health?.hrv_baseline_low ?? 48} ms`,
      });
    }
    if (isLowAerobicShort) {
      fixes.push({
        action: 'Rebalance your 4-week load focus with easy Zone 2 miles',
        target: 'Aim for 2–3 conversational runs before your next all-out effort',
      });
    }
  }

  // ── 5. Training Effect (honest — only if recorded!) ──
  if (activity.aerobic_te != null && activity.aerobic_te >= 3.5) {
    well.push({
      title: 'High aerobic stimulus recorded',
      detail: `Garmin rated Aerobic Training Effect ${activity.aerobic_te.toFixed(1)} / 5.0 — a meaningful boost to endurance capacity.`,
    });
  }
  if (activity.anaerobic_te != null && activity.anaerobic_te >= 2.5) {
    well.push({
      title: 'Strong anaerobic kick stimulus',
      detail: `Anaerobic Training Effect hit ${activity.anaerobic_te.toFixed(1)} / 5.0, sharpening speed tolerance.`,
    });
  }

  // ── Ensure every section has crisp, honest guidance ──
  if (well.length === 0) {
    well.push({
      title: isFastShortRep ? 'Sharp turnover rep' : 'Consistent training logged',
      detail: `Completed ${distDisplay} in ${formatTime(durS)} (${paceFmt}).`,
    });
  }
  if (bad.length === 0) {
    if (category === 'easy' || category === 'recovery') {
      bad.push({
        title: 'Keep easy days genuinely easy',
        detail: 'No red flags in this effort. Avoid letting easy miles creep 15–20 sec/mi faster than Zone 2.',
      });
    } else if (isTrackIntervals) {
      bad.push({
        title: 'Watch rep-to-rep pacing consistency',
        detail: 'Check the work splits above to make sure early reps did not burn out the final set.',
      });
    }
  }
  if (fixes.length === 0 && !isFastShortRep) {
    fixes.push({
      action: isTrackIntervals
        ? 'Hold target rep rhythm across every set before kicking the final rep'
        : 'Repeat this disciplined pacing next session',
      target:
        category === 'race'
          ? 'Even first half, then build through the final stretch'
          : isTrackIntervals && workPaceMiFmt
            ? `Target ${workPaceMiFmt} work rep average with controlled first rep`
            : `Easy days ${zones?.easy?.label ?? 'conversational'} · Work days ${zones?.threshold?.label ?? 'controlled threshold'}`,
    });
  }

  // ── 6. Physiological Adaptations ("What it helped") ──
  if (category === 'race') {
    helped.push(
      {
        system: 'VO2 Max & Race-Specific Fitness',
        impact: 'Pushes peak oxygen uptake, lactate buffering, and mental pacing confidence under fatigue.',
        level: 'Primary',
      },
      {
        system: 'Running Economy at Speed',
        impact: 'Recruits fast-twitch fibers efficiently at target race cadence.',
        level: 'Secondary',
      }
    );
  } else if (category === 'speed') {
    helped.push(
      {
        system: 'Anaerobic Capacity & Speed Reserve',
        impact: 'Expands your D′ reserve and lactate tolerance for fast track reps, surges, and finishing kicks.',
        level: 'Primary',
      },
      {
        system: 'Neuromuscular Turnover & Stride Power',
        impact: 'Sharpens ground-contact stiffness, stride length, and race-pace mechanics.',
        level: 'Secondary',
      }
    );
  } else if (category === 'threshold') {
    helped.push(
      {
        system: 'Lactate Clearance & Threshold Pace',
        impact: 'Raises the fastest sustainable pace you can hold before legs flood with fatigue.',
        level: 'Primary',
      },
      {
        system: 'High-Aerobic Engine',
        impact: 'Directly strengthens your 1600m–5K cruising gear.',
        level: 'Secondary',
      }
    );
  } else if (category === 'long') {
    helped.push(
      {
        system: 'Capillary Density & Fatigue Resistance',
        impact: 'Builds deep mitochondrial endurance and strengthens tendons/bones for late-race strength.',
        level: 'Primary',
      },
      {
        system: 'Low-Aerobic Load Balance',
        impact: 'Closes the low-aerobic gap so hard workouts feel lighter and recovery speeds up.',
        level: 'Secondary',
      }
    );
  } else if (category === 'short') {
    helped.push({
      system: isFastShortRep ? 'Neuromuscular Pop & Stride Mechanics' : 'Warmup / Recovery Mobility',
      impact: isFastShortRep
        ? 'Keeps leg turnover crisp and tendons primed at fast speed without digging a fatigue hole.'
        : 'Loosens legs and raises circulation before or after main track work.',
      level: 'Primary',
    });
  } else {
    helped.push(
      {
        system: 'Aerobic Base & Mitochondrial Density',
        impact: 'Low-stress miles expand blood volume and oxygen delivery — the foundation for faster races.',
        level: 'Primary',
      },
      {
        system: 'Active Recovery & Load Balance',
        impact: isLowAerobicShort
          ? 'Directly chips away at your low-aerobic deficit while flushing soreness.'
          : 'Maintains running rhythm while letting HRV and glycogen bounce back.',
        level: 'Secondary',
      }
    );
  }

  if (elevPerMiFt >= 50 && distMi >= 1.0) {
    helped.push({
      system: 'Hill Strength & Power',
      impact: `+${Math.round(elevFt)} ft of climbing builds hip drive and eccentric quad durability for hilly courses.`,
      level: 'Secondary',
    });
  }

  score = Math.max(48, Math.min(96, Math.round(score)));
  let verdict: RunDebrief['verdict'] = 'Solid';
  if (activity.avg_hr == null && avgCadence == null) verdict = 'Needs Data';
  else if (category === 'easy' || category === 'recovery') verdict = score >= 82 ? 'Easy Win' : score >= 70 ? 'Solid' : 'Push Carefully';
  else if (score >= 86) verdict = 'Strong';
  else if (score >= 72) verdict = 'Solid';
  else verdict = 'Push Carefully';

  let headline = `${categoryLabel} logged at ${paceFmt}`;
  if (intervals && workPaceMiFmt) {
    headline = `${intervals.work_count} fast reps averaging ${workPaceMiFmt} across ${workDistLabel} of work.`;
  } else if (isTrackIntervals) {
    headline = `Track interval session · ${distDisplay} total${activity.max_hr ? ` (peak ${activity.max_hr} bpm)` : ''}.`;
  } else if (category === 'race') {
    headline = `High-output ${distDisplay} effort at ${paceFmt}${elevPerMiFt >= 45 ? ' over rolling terrain' : ''}.`;
  } else if (category === 'threshold' && isVeryHighHr && !isThresholdPace) {
    headline = `Solid work, though heart rate ran hot for ${paceFmt}.`;
  } else if (category === 'easy' && verdict === 'Easy Win') {
    headline = `Disciplined aerobic base work — right where easy days belong.`;
  } else if (isLowCadenceWalk) {
    headline = `Stop-and-go session — steady effort beats breaks for endurance gains.`;
  } else if (category === 'short') {
    headline = isFastShortRep
      ? `Fast ${formatTime(durS)} speed rep at ${paceFmt}.`
      : isWarmupCooldownShort
        ? `Easy ${distDisplay} warmup / cooldown at ${paceFmt}.`
        : `Short ${formatTime(durS)} shakeout / drill.`;
  } else if (category === 'long') {
    headline = `Strong endurance builder covering ${distDisplay}.`;
  }

  const summary =
    intervals && workPaceMiFmt
      ? `Total session ${distDisplay} in ${formatTime(durS)} — ${intervals.work_count} active reps totaled ${workDistLabel} in ${formatTime(intervals.work_duration_s)} at ${workPaceMiFmt}${activity.avg_hr != null ? `, avg HR ${activity.avg_hr} bpm` : ''}${activity.max_hr != null ? ` (max ${activity.max_hr} bpm)` : ''}.`
      : `You covered ${distDisplay} in ${formatTime(durS)} at ${paceFmt}${
          activity.avg_hr != null ? `, averaging ${activity.avg_hr} bpm` : ''
        }${elevFt > 0 ? ` with +${Math.round(elevFt)} ft of climb` : ''}.${
          avgCadence != null && !isTrackIntervals ? ` Average cadence was ${avgCadence} spm.` : ''
        }`;

  const coachPrompt = intervals && workPaceMiFmt
    ? `Analyze my interval workout from ${activity.date} (${activity.name}): ${intervals.work_count} work reps totaling ${workDistLabel} at ${workPaceMiFmt}, total session ${distDisplay} in ${formatTime(durS)}, avg HR ${activity.avg_hr ?? 'N/A'} bpm, max HR ${activity.max_hr ?? 'N/A'} bpm. Break down my rep pacing, what it built, and how to execute the next track session.`
    : `Analyze this run from ${activity.date} (${activity.name}): ${distDisplay} in ${formatTime(durS)} (${paceFmt}), avg HR ${
        activity.avg_hr ?? 'N/A'
      } bpm, max HR ${activity.max_hr ?? 'N/A'} bpm, elevation +${Math.round(elevFt)} ft, avg cadence ${
        avgCadence ?? 'N/A'
      } spm. Tell me specifically what went well, what hurt my efficiency, and how to execute the next similar workout better.`;

  return {
    category,
    categoryLabel,
    filterGroup,
    verdict,
    score,
    headline,
    summary,
    paceSPerMi,
    paceFmt,
    paceKmFmt,
    distMi,
    distKm,
    elevPerMiFt,
    elevPerKmM,
    pctMaxHr,
    zoneIndex: zoneInfo?.index ?? null,
    zoneLabel: zoneInfo?.label ?? null,
    estStrideM,
    estSteps,
    well: well.slice(0, 3),
    bad: bad.slice(0, 3),
    fixes: fixes.slice(0, 3),
    helped: helped.slice(0, 3),
    coachPrompt,
  };
}
