import {
  unwrapMcpToolResult,
  type ActivityIntervalsSummary,
  type ActivitySplitRow,
  type NormalizedActivityDetail,
} from './watchData';

type SplitRole = NonNullable<ActivitySplitRow['split_role']>;

function toNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function pacePerKmOf(sp: ActivitySplitRow): number | null {
  if (sp.pace_s_per_km != null && Number.isFinite(sp.pace_s_per_km) && sp.pace_s_per_km > 0) {
    return sp.pace_s_per_km;
  }
  if (sp.pace_s_per_mi != null && Number.isFinite(sp.pace_s_per_mi) && sp.pace_s_per_mi > 0) {
    return sp.pace_s_per_mi / 1.609344;
  }
  return null;
}

/**
 * Return true ONLY when a lap is genuinely slow, walking, or standing rest.
 * Never treats a short fast finishing sprint (e.g. 29 m at 5:38/mi, 177 spm) as rest/recovery.
 */
export function isSlowOrStandingLap(
  sp: ActivitySplitRow,
  medFastPaceKm?: number | null
): boolean {
  const paceKm = pacePerKmOf(sp);
  if (paceKm === null) return true;
  if (paceKm > 390) return true; // slower than 6:30/km (~10:28/mi)
  if (sp.avg_cadence != null && sp.avg_cadence > 0 && sp.avg_cadence < 120) return true;
  if (
    medFastPaceKm != null &&
    medFastPaceKm > 0 &&
    paceKm >= medFastPaceKm * 1.45 &&
    sp.duration_s >= 15
  ) {
    return true;
  }
  return false;
}

function restOrRecoveryRole(sp: ActivitySplitRow): 'rest' | 'recovery' {
  const paceKm = pacePerKmOf(sp);
  if (
    paceKm === null ||
    paceKm > 720 ||
    (sp.avg_cadence != null && sp.avg_cadence > 0 && sp.avg_cadence < 100)
  ) {
    return 'rest';
  }
  return 'recovery';
}

function summarizeWorkIntervals(
  splits: ActivitySplitRow[],
  source: 'typed_splits' | 'pace_heuristic'
): ActivityIntervalsSummary | null {
  const workSplits = splits.filter(
    (sp) => sp.split_role === 'work' && sp.distance_m >= 80 && sp.duration_s > 0
  );
  const restSplits = splits.filter((sp) => sp.split_role !== 'work');
  if (workSplits.length < 2 || restSplits.length < 1) return null;

  const workDistM = workSplits.reduce((acc, sp) => acc + sp.distance_m, 0);
  const workDurS = workSplits.reduce((acc, sp) => acc + sp.duration_s, 0);
  const restDistM = restSplits.reduce((acc, sp) => acc + sp.distance_m, 0);
  const restDurS = restSplits.reduce((acc, sp) => acc + sp.duration_s, 0);
  const workPaceKm =
    workDistM > 0 && workDurS > 0 ? Number((workDurS / (workDistM / 1000)).toFixed(1)) : null;
  const workPaceMi =
    workDistM > 0 && workDurS > 0 ? Number((workDurS / (workDistM / 1609.344)).toFixed(1)) : null;
  const fastKmVals = workSplits
    .map((sp) => pacePerKmOf(sp))
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
  const fastestKm = fastKmVals.length > 0 ? Number(Math.min(...fastKmVals).toFixed(1)) : null;

  return {
    work_count: workSplits.length,
    work_distance_m: Math.round(workDistM),
    work_duration_s: Number(workDurS.toFixed(1)),
    work_pace_s_per_km: workPaceKm,
    work_pace_s_per_mi: workPaceMi,
    fastest_rep_pace_s_per_km: fastestKm,
    fastest_rep_pace_s_per_mi:
      fastestKm != null ? Number((fastestKm * 1.609344).toFixed(1)) : null,
    rest_count: restSplits.length,
    rest_distance_m: Math.round(restDistM),
    rest_duration_s: Number(restDurS.toFixed(1)),
    source,
  };
}

function extractExplicitTypedSplitRoles(activityRaw: unknown): {
  roleByLapIndex: Map<number, SplitRole>;
  hasExplicitIntervalStructure: boolean;
} {
  const roleByLapIndex = new Map<number, SplitRole>();
  if (!activityRaw) return { roleByLapIndex, hasExplicitIntervalStructure: false };

  const root = (unwrapMcpToolResult(activityRaw) ?? {}) as Record<string, unknown>;
  const actObj =
    root.activity && typeof root.activity === 'object' && !Array.isArray(root.activity)
      ? (root.activity as Record<string, unknown>)
      : root.data && typeof root.data === 'object' && !Array.isArray(root.data)
        ? (root.data as Record<string, unknown>)
        : root;
  const detailsObj =
    root.details && typeof root.details === 'object' && !Array.isArray(root.details)
      ? (root.details as Record<string, unknown>)
      : actObj.details && typeof actObj.details === 'object' && !Array.isArray(actObj.details)
        ? (actObj.details as Record<string, unknown>)
        : {};
  const typedSplitsContainer =
    detailsObj.typed_splits && typeof detailsObj.typed_splits === 'object'
      ? (detailsObj.typed_splits as Record<string, unknown>)
      : root.typed_splits && typeof root.typed_splits === 'object'
        ? (root.typed_splits as Record<string, unknown>)
        : {};
  const rawTypedSplits = Array.isArray(typedSplitsContainer.splits)
    ? typedSplitsContainer.splits
    : Array.isArray(detailsObj.typed_splits)
      ? detailsObj.typed_splits
      : [];

  let activeBlockCount = 0;
  let nonActiveLapCount = 0;

  for (const ts of rawTypedSplits) {
    if (!ts || typeof ts !== 'object') continue;
    const rec = ts as Record<string, unknown>;
    const t = String(rec.type ?? rec.splitType ?? '').toUpperCase().trim();
    let role: SplitRole | null = null;
    if (t === 'INTERVAL_ACTIVE') role = 'work';
    else if (t === 'INTERVAL_RECOVERY') role = 'recovery';
    else if (t === 'INTERVAL_REST') role = 'rest';
    else if (t === 'INTERVAL_WARMUP') role = 'warmup';
    else if (t === 'INTERVAL_COOLDOWN') role = 'cooldown';
    if (!role) continue;

    const lapIdxs = Array.isArray(rec.lapIndexes) ? rec.lapIndexes : [];
    if (lapIdxs.length === 0) continue;

    if (role === 'work') activeBlockCount += 1;
    else nonActiveLapCount += lapIdxs.length;

    for (const li of lapIdxs) {
      const n = toNum(li);
      if (n !== null) roleByLapIndex.set(Math.round(n), role);
    }
  }

  return {
    roleByLapIndex,
    hasExplicitIntervalStructure: activeBlockCount >= 2 && nonActiveLapCount >= 1,
  };
}

/**
 * Strictly distinguish true interval workouts from continuous runs.
 * Continuous runs (including a fast finishing kick like 0.02 mi at 5:38/mi or a cooldown walk
 * at the very end) NEVER produce `intervals` or "Work Rep Pace" — all laps stay `'lap'`.
 */
export function refineActivityDetailIntervals(
  activityRaw: unknown,
  detail: NormalizedActivityDetail
): NormalizedActivityDetail {
  const splits = detail.splits.map((s) => ({ ...s }));
  if (splits.length < 3) {
    return {
      ...detail,
      splits: splits.map((s) => ({ ...s, split_role: 'lap' })),
      intervals: null,
    };
  }

  // Case 1: Garmin explicitly wrote multiple INTERVAL_ACTIVE blocks + recovery/rest/cooldown blocks
  const { roleByLapIndex, hasExplicitIntervalStructure } =
    extractExplicitTypedSplitRoles(activityRaw);

  if (hasExplicitIntervalStructure) {
    for (const sp of splits) {
      const mapped = roleByLapIndex.get(sp.index);
      if (mapped) sp.split_role = mapped;
    }
    const workPaces = splits
      .filter((s) => s.split_role === 'work' && s.distance_m >= 80 && !isSlowOrStandingLap(s))
      .map((s) => pacePerKmOf(s))
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b);
    const medWork = workPaces.length > 0 ? workPaces[Math.floor(workPaces.length / 2)] : null;
    for (const sp of splits) {
      if (sp.split_role !== 'work') continue;
      if (isSlowOrStandingLap(sp, medWork) || (sp.distance_m < 80 && medWork != null && (pacePerKmOf(sp) ?? 999) > medWork * 1.25)) {
        sp.split_role = restOrRecoveryRole(sp);
      }
    }
    const summary = summarizeWorkIntervals(splits, 'typed_splits');
    if (summary) {
      return { ...detail, splits, intervals: summary };
    }
  }

  // Case 2: Single INTERVAL_ACTIVE block, untyped laps, or client-side validation (activityRaw === null).
  // Require >= 2 fast running reps AND at least 1 genuine slow/standing rest/recovery lap STRICTLY
  // BETWEEN the first and last fast work rep (prevents continuous runs + fast/walk finish tails from misfiring).
  const fastCandidates = splits
    .map((sp, idx) => ({ sp, idx, paceKm: pacePerKmOf(sp) }))
    .filter(
      ({ sp, paceKm }) =>
        sp.distance_m >= 80 &&
        sp.duration_s > 0 &&
        paceKm !== null &&
        paceKm <= 275 &&
        !isSlowOrStandingLap(sp)
    );

  if (fastCandidates.length >= 2) {
    const sortedFast = fastCandidates.map((c) => c.paceKm!).sort((a, b) => a - b);
    const medFast = sortedFast[Math.floor(sortedFast.length / 2)];

    const workIndices = fastCandidates
      .filter(({ sp, paceKm }) => paceKm! <= medFast * 1.25 && !isSlowOrStandingLap(sp, medFast))
      .map((c) => c.idx);

    if (workIndices.length >= 2) {
      const firstWork = workIndices[0];
      const lastWork = workIndices[workIndices.length - 1];

      let hasBetweenRest = false;
      for (let i = firstWork + 1; i < lastWork; i++) {
        const mid = splits[i];
        if (mid.duration_s >= 15 && isSlowOrStandingLap(mid, medFast)) {
          hasBetweenRest = true;
          break;
        }
      }

      if (hasBetweenRest) {
        const workSet = new Set(workIndices);
        for (let i = 0; i < splits.length; i++) {
          if (workSet.has(i)) {
            splits[i].split_role = 'work';
          } else {
            splits[i].split_role = restOrRecoveryRole(splits[i]);
          }
        }
        const source: 'typed_splits' | 'pace_heuristic' =
          detail.intervals?.source === 'typed_splits' && activityRaw == null
            ? 'typed_splits'
            : 'pace_heuristic';
        const summary = summarizeWorkIntervals(splits, source);
        if (summary) {
          return { ...detail, splits, intervals: summary };
        }
      }
    }
  }

  // Otherwise: continuous run — keep every split as a regular lap with zero interval metrics
  return {
    ...detail,
    splits: splits.map((s) => ({ ...s, split_role: 'lap' })),
    intervals: null,
  };
}
