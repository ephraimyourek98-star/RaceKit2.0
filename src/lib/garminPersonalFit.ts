import zlib from 'node:zlib';
import { Decoder, Stream } from '@garmin/fitsdk';
import {
  downsampleRouteTrack,
  humanizeExerciseName,
  type ActivityDetailSummary,
  type ActivityHrZone,
  type ActivityPowerZone,
  type ActivitySplitRow,
  type ActivityTimeseriesPoint,
  type RouteTrackPoint,
  type StrengthSetEntry,
} from './watchData';

const MAX_FIT_UNZIP_BYTES = 25 * 1024 * 1024; // 25 MiB safety cap
const SEMICIRCLES_TO_DEG = 180 / Math.pow(2, 31);

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function isRawFitBytes(buf: Uint8Array): boolean {
  if (buf.byteLength < 12) return false;
  // Standard FIT header contains ASCII ".FIT" at bytes 8..11
  return buf[8] === 0x2e && buf[9] === 0x46 && buf[10] === 0x49 && buf[11] === 0x54;
}

/**
 * Extract the `.fit` payload from either a raw `.fit` buffer or a ZIP archive
 * returned by Garmin's `/download-service/files/activity/{id}` endpoint.
 * Pure Node.js (`node:zlib`), zero external ZIP dependencies.
 */
export function extractFitFromArchive(raw: Uint8Array): Uint8Array | null {
  if (!raw || raw.byteLength < 12) return null;
  if (isRawFitBytes(raw)) return raw;

  // Must start with ZIP local file header signature PK\x03\x04
  if (raw[0] !== 0x50 || raw[1] !== 0x4b || raw[2] !== 0x03 || raw[3] !== 0x04) {
    return null;
  }

  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);

  // Locate End of Central Directory (PK\x05\x06) scanning backward from end
  const maxScan = Math.min(raw.byteLength, 65_557);
  let eocdOffset = -1;
  for (let i = raw.byteLength - 22; i >= raw.byteLength - maxScan; i--) {
    if (i < 0) break;
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  const tryDecompressEntry = (
    method: number,
    compData: Uint8Array,
    uncompSize: number
  ): Uint8Array | null => {
    if (uncompSize > MAX_FIT_UNZIP_BYTES || compData.byteLength > MAX_FIT_UNZIP_BYTES) {
      return null;
    }
    if (method === 0) {
      return compData;
    }
    if (method === 8) {
      const out = zlib.inflateRawSync(compData, { maxOutputLength: MAX_FIT_UNZIP_BYTES });
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    }
    return null;
  };

  if (eocdOffset >= 0) {
    const cdSize = view.getUint32(eocdOffset + 12, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    let pos = cdOffset;
    const end = Math.min(raw.byteLength, cdOffset + cdSize);

    let fallbackEntry: Uint8Array | null = null;
    while (pos + 46 <= end) {
      if (view.getUint32(pos, true) !== 0x02014b50) break;
      const method = view.getUint16(pos + 10, true);
      const compSize = view.getUint32(pos + 20, true);
      const uncompSize = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const localHeaderOffset = view.getUint32(pos + 42, true);
      const nameBytes = raw.subarray(pos + 46, pos + 46 + nameLen);
      const fileName = Buffer.from(nameBytes).toString('utf8').toLowerCase();

      pos += 46 + nameLen + extraLen + commentLen;

      if (localHeaderOffset + 30 > raw.byteLength) continue;
      if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compSize;
      if (dataEnd > raw.byteLength) continue;

      const compSlice = raw.subarray(dataStart, dataEnd);
      try {
        const extracted = tryDecompressEntry(method, compSlice, uncompSize);
        if (!extracted) continue;
        if (fileName.endsWith('.fit') && isRawFitBytes(extracted)) {
          return extracted;
        }
        if (!fallbackEntry && isRawFitBytes(extracted)) {
          fallbackEntry = extracted;
        }
      } catch {
        // Try next ZIP entry
      }
    }
    if (fallbackEntry) return fallbackEntry;
  }

  // Fallback: single local header without EOCD (non-data-descriptor entry)
  const method = view.getUint16(8, true);
  const compSize = view.getUint32(18, true);
  const uncompSize = view.getUint32(22, true);
  const nameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  const dataStart = 30 + nameLen + extraLen;
  if (compSize > 0 && dataStart + compSize <= raw.byteLength) {
    try {
      const extracted = tryDecompressEntry(method, raw.subarray(dataStart, dataStart + compSize), uncompSize);
      if (extracted && isRawFitBytes(extracted)) return extracted;
    } catch {
      return null;
    }
  }

  return null;
}

function fitCoordDeg(raw: unknown, maxAbs: number): number | null {
  const n = toNum(raw);
  if (n === null) return null;
  const deg = Math.abs(n) > 180 ? n * SEMICIRCLES_TO_DEG : n;
  if (!Number.isFinite(deg) || Math.abs(deg) > maxAbs || Math.abs(deg) < 1e-6) return null;
  return deg;
}

function fitRoleFromIntensity(raw: unknown): ActivitySplitRow['split_role'] {
  const s = String(raw ?? '').toLowerCase().trim();
  if (s === 'active' || s === 'interval') return 'work';
  if (s === 'rest') return 'rest';
  if (s === 'recovery') return 'recovery';
  if (s === 'warmup') return 'warmup';
  if (s === 'cooldown') return 'cooldown';
  return 'lap';
}

export interface DecodedFitActivity {
  splits: ActivitySplitRow[];
  timeseries: ActivityTimeseriesPoint[];
  routeTrack: RouteTrackPoint[];
  hr_zones: ActivityHrZone[];
  power_zones: ActivityPowerZone[];
  strength_sets: StrengthSetEntry[];
  summary_patch: Partial<ActivityDetailSummary>;
}

/**
 * Decode a Garmin `.FIT` file (or `.zip` archive containing `.fit`) using `@garmin/fitsdk`
 * into RaceKit splits, GPS routeTrack, telemetry timeseries, HR zones, and strength sets.
 */
export function decodeFitActivity(
  rawBytes: Uint8Array,
  hrZoneFloors?: number[] | null
): DecodedFitActivity | null {
  const fitBytes = extractFitFromArchive(rawBytes);
  if (!fitBytes) return null;

  const stream = Stream.fromByteArray(fitBytes);
  if (!Decoder.isFIT(stream)) return null;

  const decoder = new Decoder(stream);
  const { messages } = decoder.read({
    applyScaleAndOffset: true,
    expandSubFields: true,
    expandComponents: true,
    convertTypesToStrings: true,
    convertDateTimesToDates: true,
    includeUnknownData: false,
    mergeHeartRates: true,
  });

  const lapMesgs = Array.isArray(messages.lapMesgs) ? messages.lapMesgs : [];
  const recordMesgs = Array.isArray(messages.recordMesgs) ? messages.recordMesgs : [];
  const sessionMesgs = Array.isArray(messages.sessionMesgs) ? messages.sessionMesgs : [];
  const setMesgs = Array.isArray(messages.setMesgs) ? messages.setMesgs : [];
  const timeInZoneMesgs = Array.isArray(messages.timeInZoneMesgs) ? messages.timeInZoneMesgs : [];

  const mToFt = (m: number | null) => (m !== null ? Math.round(m * 3.28084) : null);

  // 1. Laps -> splits
  const splits: ActivitySplitRow[] = lapMesgs.map((l, idx) => {
    const distM = toNum(l.totalDistance) ?? 0;
    const durS = toNum(l.totalTimerTime ?? l.totalElapsedTime) ?? 0;
    const distMi = distM / 1609.344;
    const distKm = distM / 1000;
    const rawAvgSpd = toNum(l.enhancedAvgSpeed ?? l.avgSpeed);
    const calcSpd = distM > 0 && durS > 0 ? distM / durS : null;
    const avgSpd =
      rawAvgSpd !== null &&
      rawAvgSpd > 0.2 &&
      (calcSpd === null || Math.abs(rawAvgSpd - calcSpd) / Math.max(calcSpd, 0.05) <= 0.25)
        ? rawAvgSpd
        : calcSpd;
    const paceMi =
      avgSpd !== null && avgSpd > 0.15
        ? 1609.344 / avgSpd
        : distMi > 0 && durS > 0
          ? durS / distMi
          : null;
    const paceKm =
      avgSpd !== null && avgSpd > 0.15
        ? 1000 / avgSpd
        : distKm > 0 && durS > 0
          ? durS / distKm
          : null;
    const rawCad = toNum(l.avgRunningCadence ?? l.avgCadence);
    const avgCad =
      rawCad !== null && rawCad > 0
        ? Math.round(rawCad < 120 ? rawCad * 2 : rawCad)
        : null;

    return {
      index: idx + 1,
      label: String(idx + 1),
      distance_m: Math.round(distM),
      distance_mi: Number(distMi.toFixed(2)),
      duration_s: Number(durS.toFixed(1)),
      pace_s_per_mi: paceMi !== null ? Number(paceMi.toFixed(1)) : null,
      pace_s_per_km: paceKm !== null ? Number(paceKm.toFixed(1)) : null,
      gap_s_per_mi: null,
      gap_s_per_km: null,
      split_role: fitRoleFromIntensity(l.intensity),
      avg_hr: toNum(l.avgHeartRate),
      max_hr: toNum(l.maxHeartRate),
      elev_gain_ft: mToFt(toNum(l.totalAscent)),
      elev_loss_ft: mToFt(toNum(l.totalDescent)),
      avg_cadence: avgCad,
      avg_power_w: toNum(l.avgPower),
      start_lat: fitCoordDeg(l.startPositionLat, 90),
      start_lng: fitCoordDeg(l.startPositionLong, 180),
    };
  });

  // 2. Records -> full GPS routeTrack + <= 250-point telemetry timeseries + HR zone integration
  const rawTrack: RouteTrackPoint[] = [];
  const hrZoneBuckets = [0, 0, 0, 0, 0];
  const floors =
    Array.isArray(hrZoneFloors) && hrZoneFloors.length >= 5
      ? [...hrZoneFloors].slice(0, 5).sort((a, b) => a - b)
      : null;

  let prevTsMs: number | null = null;
  for (const r of recordMesgs) {
    const lat = fitCoordDeg(r.positionLat, 90);
    const lon = fitCoordDeg(r.positionLong, 180);
    if (lat !== null && lon !== null) {
      const last = rawTrack[rawTrack.length - 1];
      if (!last || last.lat !== lat || last.lon !== lon) {
        rawTrack.push({ lat, lon });
      }
    }

    if (floors) {
      const hr = toNum(r.heartRate);
      const ts = r.timestamp instanceof Date ? r.timestamp.getTime() : null;
      if (hr !== null && hr >= 35 && hr <= 240 && ts !== null) {
        const dtS = prevTsMs !== null ? (ts - prevTsMs) / 1000 : 1;
        if (dtS > 0 && dtS <= 10) {
          let zIdx = 0;
          for (let z = 4; z >= 0; z--) {
            if (hr >= floors[z]) {
              zIdx = z;
              break;
            }
          }
          hrZoneBuckets[zIdx] += dtS;
        }
      }
      if (ts !== null) prevTsMs = ts;
    }
  }

  const routeTrack = rawTrack.length >= 2 ? downsampleRouteTrack(rawTrack, 450) : [];

  const targetPts = 250;
  const step = recordMesgs.length > targetPts ? recordMesgs.length / targetPts : 1;
  const timeseries: ActivityTimeseriesPoint[] = [];
  const totalOut = Math.min(recordMesgs.length, targetPts);
  for (let i = 0; i < totalOut; i++) {
    const recIdx = Math.min(recordMesgs.length - 1, Math.round(i * step));
    const r = recordMesgs[recIdx];
    const lat = fitCoordDeg(r.positionLat, 90);
    const lng = fitCoordDeg(r.positionLong, 180);
    const altM = toNum(r.enhancedAltitude ?? r.altitude);
    const hrRaw = toNum(r.heartRate);
    const spdRaw = toNum(r.enhancedSpeed ?? r.speed);
    const speedMps = spdRaw !== null && spdRaw > 0 && spdRaw < 15 ? spdRaw : null;
    const paceS = speedMps !== null && speedMps >= 1.2 ? 1609.344 / speedMps : null;
    const cadRaw = toNum(r.cadence);
    const cadSpm =
      cadRaw !== null && cadRaw >= 45 && cadRaw <= 260
        ? Math.round(cadRaw < 120 ? cadRaw * 2 : cadRaw)
        : null;
    const pwrRaw = toNum(r.power);
    const powerW = pwrRaw !== null && pwrRaw > 0 && pwrRaw <= 1500 ? Math.round(pwrRaw) : null;
    timeseries.push({
      idx: i,
      frac: totalOut > 1 ? i / (totalOut - 1) : 0,
      lat,
      lng,
      altitude_ft:
        altM !== null && altM > -500 && altM < 9000
          ? Number((altM * 3.28084).toFixed(1))
          : null,
      hr: hrRaw !== null && hrRaw >= 35 && hrRaw <= 240 ? Math.round(hrRaw) : null,
      speed_mps: speedMps !== null ? Number(speedMps.toFixed(3)) : null,
      pace_s_per_mi: paceS !== null ? Number(paceS.toFixed(1)) : null,
      cadence: cadSpm,
      power_w: powerW,
    });
  }

  // 3. HR & Power Zones (prefer FIT timeInZoneMesgs if present, else integrated record buckets)
  let hrZones: ActivityHrZone[] = [];
  let powerZones: ActivityPowerZone[] = [];
  const sessionTz =
    timeInZoneMesgs.find((m) => String(m.referenceMesg ?? '').toLowerCase() === 'session') ??
    timeInZoneMesgs[0];
  if (sessionTz && Array.isArray(sessionTz.timeInHrZone)) {
    const boundaries = Array.isArray(sessionTz.hrZoneHighBoundary)
      ? sessionTz.hrZoneHighBoundary.map((b) => toNum(b) ?? 0)
      : [];
    const arr = sessionTz.timeInHrZone.map((v) => toNum(v) ?? 0);
    // FIT timeInHrZone often has index 0 = below Z1, indices 1..5 = Z1..Z5
    const offset = arr.length >= 6 ? 1 : 0;
    for (let z = 0; z < 5; z++) {
      const secs = arr[z + offset];
      if (secs !== undefined) {
        const lowBpm =
          floors?.[z] ??
          (z === 0 ? Math.round(boundaries[0] ?? 100) : Math.round(boundaries[z] ?? 0));
        hrZones.push({
          zone_number: z + 1,
          low_bpm: lowBpm,
          secs_in_zone: Math.round(secs),
        });
      }
    }
  } else if (floors && hrZoneBuckets.some((s) => s > 0)) {
    hrZones = hrZoneBuckets.map((s, idx) => ({
      zone_number: idx + 1,
      low_bpm: Math.round(floors[idx]),
      secs_in_zone: Math.round(s),
    }));
  }

  if (sessionTz && Array.isArray(sessionTz.timeInPowerZone)) {
    const arr = sessionTz.timeInPowerZone.map((v) => toNum(v) ?? 0);
    const offset = arr.length >= 6 ? 1 : 0;
    for (let z = 0; z < 5; z++) {
      const secs = arr[z + offset];
      if (secs !== undefined && secs >= 0) {
        powerZones.push({ zone_number: z + 1, secs_in_zone: Math.round(secs) });
      }
    }
  }

  // 4. Strength sets (`setMesgs`)
  const strengthSets: StrengthSetEntry[] = [];
  let setNumber = 1;
  for (const s of setMesgs) {
    const st = String(s.setType ?? '').toLowerCase().trim();
    if (st && st !== 'active') continue;
    const catRaw = Array.isArray(s.category) ? s.category[0] : s.category;
    const subRaw = Array.isArray(s.categorySubtype) ? s.categorySubtype[0] : s.categorySubtype;
    const labelRaw =
      subRaw && String(subRaw).toLowerCase() !== 'unknown'
        ? String(subRaw)
        : catRaw
          ? String(catRaw)
          : '';
    const repsRaw = toNum(s.repetitions);
    const durRaw = toNum(s.duration);
    // FIT setMesg weight is scaled in kg (e.g. 22.68 kg -> 50 lb)
    const weightKg = toNum(s.weight);
    const weightLbs = weightKg !== null && weightKg > 0 ? Math.round(weightKg * 2.20462262) : 0;
    strengthSets.push({
      exercise: humanizeExerciseName(labelRaw),
      set_number: setNumber++,
      reps: repsRaw !== null && repsRaw > 0 ? Math.round(repsRaw) : null,
      weight_lbs: weightLbs,
      duration_s: durRaw !== null && durRaw > 0 ? Math.round(durRaw) : null,
    });
  }

  // 5. Session summary patch
  const sess = sessionMesgs[0] ?? {};
  const rawStride = toNum(sess.avgStepLength);
  const strideM =
    rawStride !== null && rawStride > 0
      ? Number((rawStride > 10 ? rawStride / 1000 : rawStride).toFixed(2))
      : null;
  const rawOsc = toNum(sess.avgVerticalOscillation);
  const oscCm =
    rawOsc !== null && rawOsc > 0
      ? Number((rawOsc > 25 ? rawOsc / 10 : rawOsc).toFixed(1))
      : null;
  const rawCad = toNum(sess.avgRunningCadence ?? sess.avgCadence);
  const avgCad =
    rawCad !== null && rawCad > 0 ? Math.round(rawCad < 120 ? rawCad * 2 : rawCad) : null;
  const rawMaxCad = toNum(sess.maxRunningCadence ?? sess.maxCadence);
  const maxCad =
    rawMaxCad !== null && rawMaxCad > 0
      ? Math.round(rawMaxCad < 120 ? rawMaxCad * 2 : rawMaxCad)
      : null;

  const summary_patch: Partial<ActivityDetailSummary> = {
    aerobic_te: toNum(sess.totalTrainingEffect),
    anaerobic_te: toNum(sess.totalAnaerobicTrainingEffect),
    avg_speed_mps: toNum(sess.enhancedAvgSpeed ?? sess.avgSpeed),
    max_speed_mps: toNum(sess.enhancedMaxSpeed ?? sess.maxSpeed),
    duration_s: toNum(sess.totalTimerTime),
    moving_duration_s: toNum(sess.totalMovingTime),
    elapsed_duration_s: toNum(sess.totalElapsedTime),
    avg_power_w: toNum(sess.avgPower),
    norm_power_w: toNum(sess.normalizedPower),
    max_power_w: toNum(sess.maxPower),
    avg_cadence: avgCad,
    max_cadence: maxCad,
    stride_length_m: strideM,
    ground_contact_time_ms: toNum(sess.avgStanceTime),
    vertical_oscillation_cm: oscCm,
    vertical_ratio_pct: toNum(sess.avgVerticalRatio),
    elev_gain_ft: mToFt(toNum(sess.totalAscent)),
    elev_loss_ft: mToFt(toNum(sess.totalDescent)),
    min_elev_ft: mToFt(toNum(sess.enhancedMinAltitude ?? sess.minAltitude)),
    max_elev_ft: mToFt(toNum(sess.enhancedMaxAltitude ?? sess.maxAltitude)),
    calories: toNum(sess.totalCalories),
  };

  return {
    splits,
    timeseries,
    routeTrack,
    hr_zones: hrZones,
    power_zones: powerZones,
    strength_sets: strengthSets,
    summary_patch,
  };
}
