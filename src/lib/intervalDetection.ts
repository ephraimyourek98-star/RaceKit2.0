import {
  unwrapMcpToolResult,
  type ActivityIntervalsSummary,
  type ActivitySplitRow,
  type NormalizedActivityDetail,
} from './watchData';

export type SplitRole = NonNullable<ActivitySplitRow['split_role']>;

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
  if (paceKm > 280 && sp.avg_cadence != null && sp.avg_cadence > 0 && sp.avg_cadence < 120) return true;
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
    (paceKm > 280 && sp.avg_cadence != null && sp.avg_cadence > 0 && sp.avg_cadence < 100)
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
    (sp) => sp.split_role === 'work' && sp.distance_m >= 20 && sp.duration_s >= 2.5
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
      .filter((s) => s.split_role === 'work' && s.distance_m >= 20 && s.duration_s >= 2.5 && !isSlowOrStandingLap(s))
      .map((s) => pacePerKmOf(s))
      .filter((v): v is number => v !== null)
      .sort((a, b) => a - b);
    const medWork = workPaces.length > 0 ? workPaces[Math.floor(workPaces.length / 2)] : null;
    for (const sp of splits) {
      if (sp.split_role !== 'work') continue;
      if (isSlowOrStandingLap(sp, medWork) || (sp.distance_m < 20 && medWork != null && (pacePerKmOf(sp) ?? 999) > medWork * 1.25)) {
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
        sp.distance_m >= 20 &&
        sp.duration_s >= 2.5 &&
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

export interface ParsedWorkoutStructure {
  mode: 'interval' | 'continuous';
  workCount: number | null;
  workDistM: number | null;
  workDurS: number | null;
  restDistM: number | null;
  restDurS: number | null;
  isFloat: boolean;
}

function toDistanceMeters(val: number, unitRaw: string): number | null {
  const u = unitRaw.toLowerCase().trim();
  if (u === 'm' || u === 'meter' || u === 'meters') return val;
  if (u === 'k' || u === 'km' || u === 'kilometer' || u === 'kilometers') return val * 1000;
  if (u === 'mi' || u === 'mile' || u === 'miles') return val * 1609.344;
  return null;
}

function toDurationSeconds(val: number, unitRaw: string): number | null {
  const u = unitRaw.toLowerCase().trim();
  if (u === 's' || u === 'sec' || u === 'secs' || u === 'second' || u === 'seconds' || u === '"') return val;
  if (u === 'min' || u === 'mins' || u === 'minute' || u === 'minutes' || u === "'") return val * 60;
  return null;
}

export function parseWorkoutDescription(
  rawText: string,
  splits: ActivitySplitRow[] = []
): ParsedWorkoutStructure | null {
  const text = rawText.trim();
  if (!text) return null;

  const lower = text.toLowerCase();
  const isFloat = /\bfloat(?:s|ing)?\b/.test(lower);

  const hasIntervalSyntax =
    /\b\d+\s*[x×]\s*\d+/i.test(text) ||
    /\b(float|jog|rec|recovery|rest|rep|reps|interval|intervals)\b/i.test(lower);

  if (
    !hasIntervalSyntax &&
    /\b(continuous|steady|easy|long run|tempo|progression|threshold run|race|not intervals?|no intervals?)\b/i.test(lower)
  ) {
    return {
      mode: 'continuous',
      workCount: null,
      workDistM: null,
      workDurS: null,
      restDistM: null,
      restDurS: null,
      isFloat: false,
    };
  }

  let workCount: number | null = null;
  let workDistM: number | null = null;
  let workDurS: number | null = null;
  let restDistM: number | null = null;
  let restDurS: number | null = null;

  // Parse "NxVALUE[UNIT]" e.g. 6x1000, 6x1k, 8x400m, 4x1mi, 6x3min, 6x10
  const repMatch = text.match(
    /(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)\s*(km|k|mi|miles?|meters?|mins?|minutes?|secs?|seconds?|m|s|'|")?/i
  );
  if (repMatch) {
    const cnt = Number(repMatch[1]);
    const val = Number(repMatch[2]);
    const unit = (repMatch[3] ?? '').trim();
    if (Number.isFinite(cnt) && cnt >= 1) workCount = cnt;
    if (Number.isFinite(val) && val > 0) {
      if (unit) {
        workDistM = toDistanceMeters(val, unit);
        workDurS = toDurationSeconds(val, unit);
      } else if (val >= 100) {
        workDistM = val;
      } else if (val <= 30) {
        // Bare small number (e.g. "6x10" or "4x1" or "6x3"): infer from actual lap data
        const matchesMin = splits.filter(
          (s) => s.duration_s >= val * 60 * 0.7 && s.duration_s <= val * 60 * 1.3
        ).length;
        const matches1000 =
          val === 10
            ? splits.filter((s) => s.distance_m >= 750 && s.distance_m <= 1250).length
            : 0;
        const matchesMi =
          val <= 5
            ? splits.filter((s) => s.distance_m >= val * 1609.344 * 0.8 && s.distance_m <= val * 1609.344 * 1.2).length
            : 0;
        if (matches1000 >= 2 && matches1000 >= matchesMin) {
          workDistM = 1000;
        } else if (matchesMi >= 2 && matchesMi > matchesMin) {
          workDistM = val * 1609.344;
        } else if (matchesMin >= 2) {
          workDurS = val * 60;
        } else if (val === 10) {
          workDistM = 1000;
        } else {
          workDurS = val * 60;
        }
      }
    }
  }

  // Parse float / rest / recovery spec e.g. "w/ 200m float", "200 float", "90s rest", "2min jog"
  const restPatterns = [
    /(?:w\/|with|on|off|\/|\+|,)\s*(\d+(?:\.\d+)?)\s*(km|k|mi|miles?|meters?|mins?|minutes?|secs?|seconds?|m|s|'|")?\s*(float(?:s)?|jog|rec(?:overy)?|rest|walk|easy|off)/i,
    /(\d+(?:\.\d+)?)\s*(km|k|mi|miles?|meters?|mins?|minutes?|secs?|seconds?|m|s|'|")?\s*(float(?:s)?|jog|rec(?:overy)?|rest|walk)/i,
    /(\d+(?:\.\d+)?)s?\s+(?:as\s+|are\s+|should\s+be\s+)?(float(?:s)?|jog|rec(?:overy)?|rest|walk)/i,
  ];
  for (const pat of restPatterns) {
    const m = text.match(pat);
    if (!m) continue;
    const val = Number(m[1]);
    const unit = (m[2] ?? '').trim();
    if (!Number.isFinite(val) || val <= 0) continue;
    if (unit) {
      restDistM = toDistanceMeters(val, unit);
      restDurS = toDurationSeconds(val, unit);
    } else if (val >= 50) {
      // Bare 100/200/400/etc. -> meters unless clearly a common rest seconds (60/90) with no matching meters
      const hasMeterLaps = splits.some((s) => s.distance_m >= val * 0.65 && s.distance_m <= val * 1.35);
      const hasSecLaps = splits.some((s) => s.duration_s >= val * 0.65 && s.duration_s <= val * 1.35);
      if (val >= 100 || (hasMeterLaps && !hasSecLaps)) {
        restDistM = val;
      } else {
        restDurS = val;
      }
    } else {
      restDurS = val * 60;
    }
    break;
  }

  if (workCount === null && workDistM === null && workDurS === null && restDistM === null && restDurS === null) {
    return null;
  }

  return {
    mode: 'interval',
    workCount,
    workDistM,
    workDurS,
    restDistM,
    restDurS,
    isFloat,
  };
}

/**
 * Apply a user-entered workout description (e.g. "6x1000 w/ 200m float") and/or per-lap manual role overrides,
 * then recompute interval summary metrics so Work Rep Pace, splits, debrief, and AI Coach all stay in sync.
 */
export function applyWorkoutOverride(
  detail: NormalizedActivityDetail,
  workoutDescription?: string | null,
  manualRoleOverrides?: Record<number, SplitRole> | null
): NormalizedActivityDetail {
  const splits = detail.splits.map((s) => ({ ...s }));
  const hasManual = Boolean(manualRoleOverrides && Object.keys(manualRoleOverrides).length > 0);
  const parsed = workoutDescription ? parseWorkoutDescription(workoutDescription, splits) : null;

  if (!parsed && !hasManual) return detail;

  if (parsed?.mode === 'continuous') {
    for (const sp of splits) sp.split_role = 'lap';
  } else if (parsed?.mode === 'interval' && splits.length >= 2) {
    const nearDist = (m: number, target: number, tol = 0.32) =>
      m >= target * (1 - tol) && m <= target * (1 + tol);
    const nearDur = (s: number, target: number, tol = 0.32) =>
      s >= target * (1 - tol) && s <= target * (1 + tol);

    const sameDistWorkAndRest =
      parsed.workDistM != null &&
      parsed.restDistM != null &&
      Math.abs(parsed.workDistM - parsed.restDistM) / Math.max(parsed.workDistM, parsed.restDistM) <= 0.22;

    const restIdxSet = new Set<number>();
    if (!sameDistWorkAndRest) {
      for (let i = 0; i < splits.length; i++) {
        const sp = splits[i];
        const matchesRestDist = parsed.restDistM != null && nearDist(sp.distance_m, parsed.restDistM, 0.35);
        const matchesRestDur = parsed.restDurS != null && nearDur(sp.duration_s, parsed.restDurS, 0.35);
        const closerToWork =
          parsed.workDistM != null &&
          parsed.restDistM != null &&
          Math.abs(sp.distance_m - parsed.workDistM) < Math.abs(sp.distance_m - parsed.restDistM);
        if ((matchesRestDist || matchesRestDur) && !closerToWork) {
          restIdxSet.add(i);
        }
      }
    }

    // Score candidate work laps
    type Cand = { idx: number; paceKm: number; fitErr: number };
    const candidates: Cand[] = [];
    for (let i = 0; i < splits.length; i++) {
      if (restIdxSet.has(i)) continue;
      const sp = splits[i];
      if (sp.distance_m < 20 || sp.duration_s < 2.5) continue;
      const paceKm = pacePerKmOf(sp);
      if (paceKm === null || paceKm > 420) continue;
      if (paceKm > 280 && sp.avg_cadence != null && sp.avg_cadence > 0 && sp.avg_cadence < 120) continue;

      let fitErr = 0;
      if (parsed.workDistM != null) {
        if (!nearDist(sp.distance_m, parsed.workDistM, 0.32)) continue;
        fitErr = Math.abs(sp.distance_m - parsed.workDistM) / parsed.workDistM;
      } else if (parsed.workDurS != null) {
        if (!nearDur(sp.duration_s, parsed.workDurS, 0.32)) continue;
        fitErr = Math.abs(sp.duration_s - parsed.workDurS) / parsed.workDurS;
      }
      candidates.push({ idx: i, paceKm, fitErr });
    }

    // If strict target match yielded too few, fall back to all non-rest running laps
    if (candidates.length < 2) {
      candidates.length = 0;
      for (let i = 0; i < splits.length; i++) {
        if (restIdxSet.has(i)) continue;
        const sp = splits[i];
        const paceKm = pacePerKmOf(sp);
        if (sp.distance_m < 20 || sp.duration_s < 2.5 || paceKm === null || paceKm > 390) continue;
        if (paceKm > 280 && sp.avg_cadence != null && sp.avg_cadence > 0 && sp.avg_cadence < 120) continue;
        candidates.push({ idx: i, paceKm, fitErr: 0 });
      }
    }

    let chosenWork = new Set<number>();
    if (sameDistWorkAndRest && candidates.length >= 2) {
      // Alternating fast/float laps of equal distance (e.g. 4x400 w/ 400 float): pick the faster laps
      const targetCount = parsed.workCount ?? Math.ceil(candidates.length / 2);
      const bySpeed = [...candidates].sort((a, b) => a.paceKm - b.paceKm);
      chosenWork = new Set(bySpeed.slice(0, targetCount).map((c) => c.idx));
    } else if (parsed.workCount != null && candidates.length > parsed.workCount) {
      // Pick the N laps that best match work distance/duration (preferring faster reps on ties)
      const ranked = [...candidates].sort((a, b) => {
        if (Math.abs(a.fitErr - b.fitErr) > 0.08) return a.fitErr - b.fitErr;
        return a.paceKm - b.paceKm;
      });
      chosenWork = new Set(ranked.slice(0, parsed.workCount).map((c) => c.idx));
    } else {
      chosenWork = new Set(candidates.map((c) => c.idx));
    }

    const workIndicesSorted = [...chosenWork].sort((a, b) => a - b);
    const firstWork = workIndicesSorted[0] ?? 0;
    const lastWork = workIndicesSorted[workIndicesSorted.length - 1] ?? splits.length - 1;

    for (let i = 0; i < splits.length; i++) {
      if (chosenWork.has(i)) {
        splits[i].split_role = 'work';
      } else if (restIdxSet.has(i)) {
        splits[i].split_role = restOrRecoveryRole(splits[i]);
      } else if (i < firstWork) {
        splits[i].split_role = splits[i].distance_m >= 200 ? 'warmup' : restOrRecoveryRole(splits[i]);
      } else if (i > lastWork) {
        splits[i].split_role = splits[i].distance_m >= 200 ? 'cooldown' : restOrRecoveryRole(splits[i]);
      } else {
        splits[i].split_role = restOrRecoveryRole(splits[i]);
      }
    }
  }

  // Apply explicit per-lap toggles on top
  if (manualRoleOverrides) {
    for (const sp of splits) {
      const ov = manualRoleOverrides[sp.index];
      if (ov) sp.split_role = ov;
    }
  }

  const workSplits = splits.filter((sp) => sp.split_role === 'work' && sp.distance_m >= 20 && sp.duration_s >= 2.5);
  const nonWorkSplits = splits.filter((sp) => sp.split_role !== 'work');

  if (workSplits.length >= 2 && nonWorkSplits.length >= 1) {
    const summary = summarizeWorkIntervals(splits, 'typed_splits');
    return { ...detail, splits, intervals: summary };
  }

  // Single explicitly tagged work rep with warmup/cooldown/rest
  if (workSplits.length === 1 && nonWorkSplits.length >= 1 && (hasManual || parsed?.mode === 'interval')) {
    const w = workSplits[0];
    const restDistM = nonWorkSplits.reduce((a, s) => a + s.distance_m, 0);
    const restDurS = nonWorkSplits.reduce((a, s) => a + s.duration_s, 0);
    const paceKm = pacePerKmOf(w);
    return {
      ...detail,
      splits,
      intervals: {
        work_count: 1,
        work_distance_m: Math.round(w.distance_m),
        work_duration_s: Number(w.duration_s.toFixed(1)),
        work_pace_s_per_km: paceKm !== null ? Number(paceKm.toFixed(1)) : null,
        work_pace_s_per_mi: paceKm !== null ? Number((paceKm * 1.609344).toFixed(1)) : null,
        fastest_rep_pace_s_per_km: paceKm !== null ? Number(paceKm.toFixed(1)) : null,
        fastest_rep_pace_s_per_mi: paceKm !== null ? Number((paceKm * 1.609344).toFixed(1)) : null,
        rest_count: nonWorkSplits.length,
        rest_distance_m: Math.round(restDistM),
        rest_duration_s: Number(restDurS.toFixed(1)),
        source: 'typed_splits',
      },
    };
  }

  return { ...detail, splits, intervals: null };
}
