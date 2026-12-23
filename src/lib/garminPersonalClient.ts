import crypto from 'node:crypto';
import {
  buildGarmlinkHealthHistory,
  isRunningActivityType,
  normalizeGarminExtras,
  normalizeGarmlinkActivities,
  downsampleRouteTrack,
  normalizeGarmlinkActivityDetail,
  type ActivityHrZone,
  type ActivitySplitRow,
  type ActivityTimeseriesPoint,
  type RouteTrackPoint,
  normalizeGarmlinkGear,
  normalizeGarmlinkHealth,
  normalizeGarmlinkPrs,
  summarizeStrengthHistory,
  type GarmlinkGearItem,
  type GarmlinkHistoryDay,
  type NormalizedActivityDetail,
  type StrengthActivitySummary,
  type Vo2MaxReading,
} from './watchData';
import { refineActivityDetailIntervals } from './intervalDetection';
import { decodeFitActivity } from './garminPersonalFit';
import type { Effort, GarminZone, HealthSnapshot, WatchActivity } from './types';

export const GARMIN_PERSONAL_API_BASE = 'https://personal.connectapi.garmin.com';
export const GARMIN_PERSONAL_TOKEN_URL = `${GARMIN_PERSONAL_API_BASE}/personalapitoken-service/personal-api/personal-api-key/token`;

export class GarminPersonalAuthError extends Error {
  readonly status: number;
  /** True ONLY when Garmin's token-exchange endpoint itself rejected the API key (invalid/expired/revoked). */
  readonly keyRevoked: boolean;
  constructor(message: string, status = 401, keyRevoked = false) {
    super(message);
    this.name = 'GarminPersonalAuthError';
    this.status = status;
    this.keyRevoked = keyRevoked;
  }
}

export class GarminPersonalApiError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'GarminPersonalApiError';
    this.status = status;
  }
}

export interface GarminBearerToken {
  accessToken: string;
  expiresAtMs: number;
}

export interface GarminPersonalOptions {
  baseUrl?: string;
  tokenUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  concurrency?: number;
  todayStr?: string;
  daysBack?: number;
  maxActivityPages?: number;
  fetchStrengthFits?: boolean;
}

interface CachedBearer {
  accessToken: string;
  expiresAtMs: number;
}

const bearerCache = new Map<string, CachedBearer>();
const inFlightTokenRequests = new Map<string, Promise<GarminBearerToken>>();

function sha256(v: string): string {
  return crypto.createHash('sha256').update(v, 'utf8').digest('hex');
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Decode JWT `exp` claim (seconds since epoch) without verifying signature. */
export function parseJwtExpiryMs(jwt: string): number | null {
  const parts = jwt.trim().split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(json) as { exp?: unknown };
    const expSec = toNum(payload.exp);
    if (expSec !== null && expSec > 1_600_000_000) {
      return Math.round(expSec * 1000);
    }
  } catch {
    // Non-JWT or malformed payload
  }
  return null;
}

/**
 * Exchange a Garmin Connect Personal API Key (`GCDC_...`) for a 24-hour Bearer JWT.
 * Handles Garmin's plain-text JWT body as well as JSON `{ access_token }` / `{ token }`.
 */
export async function exchangePersonalApiKey(
  apiKey: string,
  options: Pick<GarminPersonalOptions, 'tokenUrl' | 'fetchImpl' | 'timeoutMs'> & {
    forceRefresh?: boolean;
  } = {}
): Promise<GarminBearerToken> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new GarminPersonalAuthError('Missing Garmin Personal API key.', 400, false);
  }

  const tokenUrl = options.tokenUrl ?? GARMIN_PERSONAL_TOKEN_URL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const cacheKey = `${tokenUrl}:${sha256(trimmedKey)}`;

  if (!options.forceRefresh) {
    const cached = bearerCache.get(cacheKey);
    if (cached && Date.now() < cached.expiresAtMs - 120_000) {
      return cached;
    }
  }

  const inflight = inFlightTokenRequests.get(cacheKey);
  if (inflight) return inflight;

  const promise = (async (): Promise<GarminBearerToken> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(tokenUrl, {
        method: 'POST',
        headers: {
          Authorization: `ApiKey ${trimmedKey}`,
          Accept: 'text/plain, application/json, */*',
        },
        signal: controller.signal,
      });

      const rawText = (await res.text().catch(() => '')).trim();
      if (res.status === 401 || res.status === 403) {
        bearerCache.delete(cacheKey);
        throw new GarminPersonalAuthError(
          'Garmin rejected this Personal API key (invalid, expired, or revoked). Create a fresh key in Garmin Connect → Settings → Personal API Key.',
          res.status,
          true
        );
      }
      if (res.status === 500 && !rawText) {
        throw new GarminPersonalApiError(
          'Garmin’s Personal API token endpoint returned HTTP 500 from this cloud server IP. Try again in a moment, or check Garmin Developer status.',
          500
        );
      }
      if (!res.ok) {
        throw new GarminPersonalApiError(
          `Garmin Personal API token exchange failed (HTTP ${res.status})${rawText ? `: ${rawText.slice(0, 160)}` : ''}`,
          res.status
        );
      }

      let accessToken = '';
      let expiresInSec: number | null = null;

      if (rawText.startsWith('{')) {
        try {
          const parsed = JSON.parse(rawText) as {
            access_token?: string;
            accessToken?: string;
            token?: string;
            expires_in?: number | string;
            expiresIn?: number | string;
          };
          accessToken = String(
            parsed.access_token ?? parsed.accessToken ?? parsed.token ?? ''
          ).trim();
          expiresInSec = toNum(parsed.expires_in ?? parsed.expiresIn);
        } catch {
          accessToken = '';
        }
      } else {
        // Garmin's official Personal API returns the JWT directly as plain text (occasionally quoted)
        accessToken = rawText.replace(/^["']|["']$/g, '').trim();
      }

      if (!accessToken) {
        throw new GarminPersonalApiError('Garmin Personal API returned an empty access token.', 502);
      }

      const jwtExpMs = parseJwtExpiryMs(accessToken);
      const expiresAtMs =
        jwtExpMs ??
        Date.now() + (expiresInSec && expiresInSec > 60 ? expiresInSec * 1000 : 23 * 3600 * 1000);

      const result: GarminBearerToken = { accessToken, expiresAtMs };
      bearerCache.set(cacheKey, result);
      return result;
    } catch (err) {
      if (err instanceof GarminPersonalAuthError || err instanceof GarminPersonalApiError) {
        throw err;
      }
      throw new GarminPersonalApiError(
        err instanceof Error ? err.message : 'Failed to connect to Garmin Personal API.'
      );
    } finally {
      clearTimeout(timer);
      inFlightTokenRequests.delete(cacheKey);
    }
  })();

  inFlightTokenRequests.set(cacheKey, promise);
  return promise;
}

export function clearBearerTokenCache(apiKey?: string): void {
  if (!apiKey) {
    bearerCache.clear();
    return;
  }
  const suffix = `:${sha256(apiKey.trim())}`;
  for (const key of bearerCache.keys()) {
    if (key.endsWith(suffix)) bearerCache.delete(key);
  }
}

export interface DateWindow {
  start: string;
  end: string;
}

/** Shift an ISO YYYY-MM-DD date string by deltaDays (UTC-safe). */
export function shiftIsoDate(dateStr: string, deltaDays: number): string {
  const ms = Date.parse(`${dateStr.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(ms)) return dateStr;
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Split `[startDate, endDate]` (inclusive) into contiguous chunks of at most `maxSpanDays`
 * (newest chunk first so recent data is always prioritized).
 */
export function splitDateRange(
  startDate: string,
  endDate: string,
  maxSpanDays = 28
): DateWindow[] {
  const startMs = Date.parse(`${startDate.slice(0, 10)}T12:00:00Z`);
  const endMs = Date.parse(`${endDate.slice(0, 10)}T12:00:00Z`);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs) return [];

  const stepDays = Math.max(1, Math.floor(maxSpanDays));
  const windows: DateWindow[] = [];
  let cursorEndMs = endMs;
  while (cursorEndMs >= startMs) {
    const cursorStartMs = Math.max(startMs, cursorEndMs - (stepDays - 1) * 86_400_000);
    windows.push({
      start: new Date(cursorStartMs).toISOString().slice(0, 10),
      end: new Date(cursorEndMs).toISOString().slice(0, 10),
    });
    cursorEndMs = cursorStartMs - 86_400_000;
  }
  return windows;
}

async function runPool<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  const out = new Array<T>(tasks.length);
  const workers = Math.max(1, Math.min(concurrency, tasks.length));
  let idx = 0;
  const runWorker = async () => {
    while (true) {
      const i = idx++;
      if (i >= tasks.length) return;
      out[i] = await tasks[i]();
    }
  };
  await Promise.all(Array.from({ length: workers }, () => runWorker()));
  return out;
}

async function garminPersonalGetJson(
  apiKey: string,
  endpointPath: string,
  options: Pick<GarminPersonalOptions, 'baseUrl' | 'tokenUrl' | 'fetchImpl' | 'timeoutMs'> & {
    optional?: boolean;
  } = {}
): Promise<unknown> {
  const baseUrl = (options.baseUrl ?? GARMIN_PERSONAL_API_BASE).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const url = `${baseUrl}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`;
  const isOptional = Boolean(options.optional);

  let retriedAuth = false;
  for (let attempt = 0; attempt < (isOptional ? 2 : 3); attempt++) {
    // If the key itself was revoked, forceRefresh inside exchangePersonalApiKey throws GarminPersonalAuthError(..., keyRevoked=true)
    const tok = await exchangePersonalApiKey(apiKey, {
      ...options,
      forceRefresh: retriedAuth,
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let res = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tok.accessToken}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });

      // Some Garmin endpoints reject Accept: application/json with 406; retry with */*
      if (res.status === 406) {
        res = await fetchImpl(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${tok.accessToken}`,
            Accept: '*/*',
          },
          signal: controller.signal,
        });
      }

      if (res.status === 204 || res.status === 404) return null;

      if (res.status === 401 && !retriedAuth) {
        retriedAuth = true;
        continue;
      }
      // If token exchange already succeeded, a 401/403 on a specific data endpoint means that endpoint
      // is outside Personal API scope or temporarily restricted — NEVER mark the user's API key as revoked!
      if (res.status === 401 || res.status === 403) {
        if (isOptional) return null;
        throw new GarminPersonalApiError(
          `Garmin endpoint ${endpointPath.split('?')[0]} returned HTTP ${res.status} (not permitted for this key scope).`,
          res.status
        );
      }
      if (isOptional && (res.status === 400 || res.status === 405 || res.status === 406 || res.status === 501)) {
        return null;
      }
      if (res.status === 429) {
        const body = await res.text().catch(() => '');
        let retrySec = toNum(res.headers.get('retry-after'));
        if (retrySec === null && body) {
          try {
            const parsed = JSON.parse(body) as Record<string, unknown>;
            retrySec = toNum(parsed.retryInSeconds ?? parsed.retryAfter);
          } catch {
            // ignore non-JSON body
          }
        }
        if (!isOptional && attempt < 1 && retrySec !== null && retrySec > 0 && retrySec <= 8) {
          await delay(Math.max(400, retrySec * 1000));
          continue;
        }
        if (isOptional) return null;
        throw new GarminPersonalApiError(
          `Garmin API ${endpointPath} failed (HTTP 429)${body ? `: ${body.slice(0, 140)}` : ''}`,
          429
        );
      }
      if (
        (res.status === 502 || res.status === 503 || res.status === 504) &&
        attempt < (isOptional ? 1 : 2)
      ) {
        const retryAfter = toNum(res.headers.get('retry-after'));
        const waitMs =
          retryAfter !== null
            ? Math.min(8000, Math.max(400, retryAfter * 1000))
            : 600 * Math.pow(2, attempt);
        await delay(waitMs);
        continue;
      }
      if (!res.ok) {
        if (isOptional) return null;
        const body = await res.text().catch(() => '');
        throw new GarminPersonalApiError(
          `Garmin API ${endpointPath} failed (HTTP ${res.status})${body ? `: ${body.slice(0, 140)}` : ''}`,
          res.status
        );
      }

      const txt = await res.text();
      if (!txt.trim()) return null;
      try {
        return JSON.parse(txt);
      } catch {
        return null;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function garminPersonalGetBytes(
  apiKey: string,
  endpointPath: string,
  options: Pick<GarminPersonalOptions, 'baseUrl' | 'tokenUrl' | 'fetchImpl' | 'timeoutMs'> = {}
): Promise<Uint8Array | null> {
  const baseUrl = (options.baseUrl ?? GARMIN_PERSONAL_API_BASE).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const url = `${baseUrl}${endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`}`;

  let retriedAuth = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const tok = await exchangePersonalApiKey(apiKey, { ...options, forceRefresh: retriedAuth });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${tok.accessToken}`,
          Accept: '*/*',
        },
        signal: controller.signal,
      });
      if (res.status === 204 || res.status === 404) return null;
      if (res.status === 401 && !retriedAuth) {
        retriedAuth = true;
        continue;
      }
      // Endpoint-level 401/403 after valid token exchange should not wipe the saved key cookie
      if (!res.ok) return null;
      const ab = await res.arrayBuffer();
      if (!ab || ab.byteLength === 0) return null;
      return new Uint8Array(ab);
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function asArrayOfObjects(raw: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(raw)) {
    return raw.filter((r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r));
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const k of ['hrvSummaries', 'dailySleepDTOs', 'sleepSummaries', 'dailySummaries', 'activities', 'items', 'data', 'values']) {
      if (Array.isArray(obj[k])) {
        return (obj[k] as unknown[]).filter(
          (r): r is Record<string, unknown> => Boolean(r) && typeof r === 'object' && !Array.isArray(r)
        );
      }
    }
  }
  return [];
}

/**
 * Parse Garmin's `/wellness-service/wellness/bodyBattery/reports/daily` payload
 * into per-day Body Battery high/low/latest/charged/drained readings.
 */
export function extractBodyBatteryByDay(
  raw: unknown
): Map<string, { bb_highest: number | null; bb_lowest: number | null; body_battery: number | null; bb_charged: number | null; bb_drained: number | null }> {
  const out = new Map<
    string,
    { bb_highest: number | null; bb_lowest: number | null; body_battery: number | null; bb_charged: number | null; bb_drained: number | null }
  >();
  for (const row of asArrayOfObjects(raw)) {
    const day = String(row.date ?? row.calendarDate ?? row.day ?? '').slice(0, 10);
    if (!day) continue;
    const charged = toNum(row.charged ?? row.bodyBatteryChargedValue);
    const drained = toNum(row.drained ?? row.bodyBatteryDrainedValue);
    let highest = toNum(row.highest ?? row.bodyBatteryHighestValue);
    let lowest = toNum(row.lowest ?? row.bodyBatteryLowestValue);
    let latest = toNum(row.bodyBatteryMostRecentValue ?? row.mostRecent);

    const arr = Array.isArray(row.bodyBatteryValuesArray) ? row.bodyBatteryValuesArray : [];
    if (arr.length > 0) {
      let minVal: number | null = null;
      let maxVal: number | null = null;
      let lastVal: number | null = null;
      for (const entry of arr) {
        if (!Array.isArray(entry) || entry.length < 2) continue;
        const level = toNum(entry[1]);
        if (level === null || level < 0 || level > 100) continue;
        if (minVal === null || level < minVal) minVal = level;
        if (maxVal === null || level > maxVal) maxVal = level;
        lastVal = level;
      }
      if (highest === null && maxVal !== null) highest = maxVal;
      if (lowest === null && minVal !== null) lowest = minVal;
      if (latest === null && lastVal !== null) latest = lastVal;
    }

    if (highest !== null || lowest !== null || latest !== null || charged !== null || drained !== null) {
      out.set(day, {
        bb_highest: highest !== null ? Math.round(highest) : null,
        bb_lowest: lowest !== null ? Math.round(lowest) : null,
        body_battery: latest !== null ? Math.round(latest) : highest !== null ? Math.round(highest) : null,
        bb_charged: charged !== null ? Math.round(charged) : null,
        bb_drained: drained !== null ? Math.round(drained) : null,
      });
    }
  }
  return out;
}

/**
 * Derive genuine personal-best running efforts (1K, 1 Mile, 5K, 10K) directly from
 * raw Garmin activity summaries (`fastestSplit_*` + full-distance runs) within the
 * 180-day predictor window so RaceKit's Race Predictor stays accurate without requiring
 * a separate PR endpoint. Tagged `garmlink_pr` so PredictionEngine + App accept them.
 */
export function derivePrsFromRawActivities(
  rawActivities: Array<Record<string, unknown>>,
  anchorDate?: string
): Effort[] {
  const bests = new Map<string, Effort>();
  const cutoffDate = anchorDate ? shiftIsoDate(anchorDate, -179) : null;

  const recordBest = (key: string, label: string, distM: number, timeS: number, date: string) => {
    if (!Number.isFinite(timeS) || timeS < 90) return;
    if (distM === 1000 && timeS < 130) return;
    if (Math.abs(distM - 1609.344) < 5 && timeS < 220) return;
    if (distM === 5000 && timeS < 750) return;
    if (distM === 10000 && timeS < 1570) return;
    const prev = bests.get(key);
    if (!prev || timeS < prev.time_s) {
      bests.set(key, {
        id: `gm-pr-${key}`,
        distance_m: distM,
        time_s: Number(timeS.toFixed(2)),
        label,
        date,
        source: 'garmlink_pr',
      });
    }
  };

  for (const r of rawActivities) {
    const actTypeObj =
      r.activityType && typeof r.activityType === 'object'
        ? (r.activityType as Record<string, unknown>)
        : {};
    const typeKey = String(actTypeObj.typeKey ?? r.activityType ?? r.activity_type ?? '');
    if (!isRunningActivityType(typeKey)) continue;

    const dateRaw = String(
      r.startTimeLocal ?? r.startTimeGMT ?? r.local_date ?? r.date ?? ''
    ).slice(0, 10);
    if (!dateRaw) continue;
    // Keep derived PRs inside the 180-day predictor window so older splits don't shadow recent PRs
    if (cutoffDate && dateRaw < cutoffDate) continue;

    const f1k = toNum(r.fastestSplit_1000);
    const f1mi = toNum(r.fastestSplit_1609);
    const f5k = toNum(r.fastestSplit_5000);
    const f10k = toNum(r.fastestSplit_10000);
    if (f1k !== null) recordBest('1k', '1K', 1000, f1k, dateRaw);
    if (f1mi !== null) recordBest('1-mile', '1 Mile', 1609.344, f1mi, dateRaw);
    if (f5k !== null) recordBest('5k', '5K', 5000, f5k, dateRaw);
    if (f10k !== null) recordBest('10k', '10K', 10000, f10k, dateRaw);

    const distM = toNum(r.distance) ?? 0;
    const durS = toNum(r.duration ?? r.movingDuration) ?? 0;
    if (distM >= 1580 && distM <= 1650 && durS > 220) {
      recordBest('1-mile', '1 Mile', 1609.344, (durS / distM) * 1609.344, dateRaw);
    } else if (distM >= 4920 && distM <= 5150 && durS > 750) {
      recordBest('5k', '5K', 5000, (durS / distM) * 5000, dateRaw);
    } else if (distM >= 9850 && distM <= 10250 && durS > 1570) {
      recordBest('10k', '10K', 10000, (durS / distM) * 10000, dateRaw);
    }
  }

  return [...bests.values()].sort((a, b) => a.distance_m - b.distance_m);
}

/** Extract dated running VO2max history from Garmin's `/metrics-service/metrics/maxmet/daily` rows. */
export function extractPersonalVo2MaxHistory(rawRows: Array<Record<string, unknown>>): Vo2MaxReading[] {
  const byDate = new Map<string, Vo2MaxReading>();
  for (const row of rawRows) {
    const gen =
      row.generic && typeof row.generic === 'object'
        ? (row.generic as Record<string, unknown>)
        : row;
    const sport = String(gen.sport ?? row.sport ?? 'RUNNING').toUpperCase();
    if (/CYCL|BIK/.test(sport)) continue;
    const date = String(gen.calendarDate ?? row.calendarDate ?? row.date ?? '').slice(0, 10);
    const precise = toNum(gen.vo2MaxPreciseValue ?? gen.vo2MaxValue);
    const rounded = toNum(gen.vo2MaxValue ?? gen.vo2MaxPreciseValue);
    if (!date || precise === null || precise < 20 || precise > 90) continue;
    byDate.set(date, {
      value: Math.round(rounded ?? precise),
      precise: Number(precise.toFixed(1)),
      date,
      source: 'max_metrics',
    });
  }
  return [...byDate.values()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
}

/** Compute 7-day Acute Load, 28-day Chronic Load, and ACWR from Garmin activityTrainingLoad. */
function computeTrainingLoadFromActivities(
  rawActivities: Array<Record<string, unknown>>,
  anchorDate: string
): { acuteLoad: number | null; chronicLoad: number | null; acwrRatio: number | null; acwrStatus: string | null } {
  const anchorMs = Date.parse(`${anchorDate}T12:00:00Z`);
  if (!Number.isFinite(anchorMs)) {
    return { acuteLoad: null, chronicLoad: null, acwrRatio: null, acwrStatus: null };
  }
  let load7d = 0;
  let load28d = 0;
  let countWithLoad = 0;

  for (const r of rawActivities) {
    const load = toNum(r.activityTrainingLoad);
    if (load === null || load <= 0) continue;
    const dStr = String(r.startTimeLocal ?? r.startTimeGMT ?? '').slice(0, 10);
    const ms = Date.parse(`${dStr}T12:00:00Z`);
    if (!Number.isFinite(ms)) continue;
    const ageDays = (anchorMs - ms) / 86_400_000;
    if (ageDays < -1 || ageDays > 28) continue;
    countWithLoad += 1;
    load28d += load;
    if (ageDays <= 7) load7d += load;
  }

  if (countWithLoad === 0 || load28d <= 0) {
    return { acuteLoad: null, chronicLoad: null, acwrRatio: null, acwrStatus: null };
  }
  const acute = Math.round(load7d);
  const chronic = Math.round(load28d / 4);
  const ratio = chronic > 0 ? Number((acute / chronic).toFixed(2)) : null;
  const status =
    ratio === null
      ? null
      : ratio < 0.8
        ? 'LOW'
        : ratio <= 1.3
          ? 'OPTIMAL'
          : ratio <= 1.5
            ? 'HIGH'
            : 'VERY_HIGH';

  return { acuteLoad: acute, chronicLoad: chronic, acwrRatio: ratio, acwrStatus: status };
}

/**
 * Compute real 7-day rolling intensity minutes (`moderate + 2 * vigorous`) and
 * 28-day daily average vigorous minutes directly from Garmin's daily summaries.
 */
function computeIntensityStatsFromSummaries(
  summaryRows: Array<Record<string, unknown>>,
  anchorDate: string
): { weeklyTotal: number | null; weekGoal: number | null; vigorousAvg: number | null } {
  const anchorMs = Date.parse(`${anchorDate}T12:00:00Z`);
  if (!Number.isFinite(anchorMs)) {
    return { weeklyTotal: null, weekGoal: null, vigorousAvg: null };
  }

  let sum7d = 0;
  let days7d = 0;
  let vigSum28d = 0;
  let vigDays28d = 0;
  let goal: number | null = null;

  for (const row of summaryRows) {
    const day = String(row.day ?? row.calendarDate ?? '').slice(0, 10);
    const ms = Date.parse(`${day}T12:00:00Z`);
    if (!Number.isFinite(ms)) continue;
    const ageDays = (anchorMs - ms) / 86_400_000;
    if (ageDays < -1 || ageDays > 28) continue;

    const rowGoal = toNum(row.intensity_minutes_goal ?? row.intensityMinutesGoal);
    if (goal === null && rowGoal !== null && rowGoal > 0) goal = Math.round(rowGoal);

    const mod = toNum(row.moderate_min ?? row.moderateIntensityMinutes);
    const vig = toNum(row.vigorous_min ?? row.vigorousIntensityMinutes);
    if (mod !== null || vig !== null) {
      if (ageDays <= 6.5) {
        sum7d += Math.max(0, mod ?? 0) + Math.max(0, vig ?? 0) * 2;
        days7d += 1;
      }
      if (vig !== null) {
        vigSum28d += Math.max(0, vig);
        vigDays28d += 1;
      }
    }
  }

  return {
    weeklyTotal: days7d > 0 ? Math.round(sum7d) : null,
    weekGoal: goal,
    vigorousAvg: vigDays28d > 0 ? Math.round(vigSum28d / vigDays28d) : null,
  };
}

/**
 * Prefer authoritative `primary` PRs (Garmin's accepted PR records) per distance bucket;
 * fill any missing distances from `secondary` (raw activity splits).
 */
function mergeEffortsByDistance(primary: Effort[], secondary: Effort[]): Effort[] {
  const byDist = new Map<string, Effort>();
  const keyFor = (e: Effort) => `${Math.round(e.distance_m)}`;
  for (const e of primary) {
    if (!Number.isFinite(e.time_s) || e.time_s <= 0) continue;
    const k = keyFor(e);
    const prev = byDist.get(k);
    if (!prev || e.time_s < prev.time_s) {
      byDist.set(k, { ...e, source: 'garmlink_pr' });
    }
  }
  for (const e of secondary) {
    if (!Number.isFinite(e.time_s) || e.time_s <= 0) continue;
    const k = keyFor(e);
    if (!byDist.has(k)) {
      byDist.set(k, { ...e, source: 'garmlink_pr' });
    }
  }
  return [...byDist.values()].sort((a, b) => a.distance_m - b.distance_m);
}

export interface GarminPersonalSyncResult {
  activities: WatchActivity[];
  prs: Effort[];
  gear: GarmlinkGearItem[];
  health: HealthSnapshot | null;
  health_history: GarmlinkHistoryDay[];
  strength_activities: StrengthActivitySummary[];
  strength_history: ReturnType<typeof summarizeStrengthHistory>;
  vo2max_history: Vo2MaxReading[];
  hr_zone_floors: number[] | null;
  days_synced: number;
  endpoints_called: string[];
  warnings: string[];
  synced_at: string;
}

/**
 * Full direct sync straight against Garmin Connect's official Personal API (`personal.connectapi.garmin.com`).
 * Pulls up to 365 days of activities, sleep, HRV, daily summaries, VO2max, Body Battery, HR zones, SpO2,
 * fitness age, optional readiness/status/threshold/PR/gear endpoints, and recent strength workout `.FIT` sets
 * with NO 1-sync-per-day cap.
 */
export async function syncGarminPersonalData(
  apiKey: string,
  options: GarminPersonalOptions = {}
): Promise<GarminPersonalSyncResult> {
  const todayStr = options.todayStr ?? new Date().toISOString().slice(0, 10);
  const daysBack = Math.max(7, Math.min(365, options.daysBack ?? 365));
  const startDate = shiftIsoDate(todayStr, -(daysBack - 1));
  const yesterdayStr = shiftIsoDate(todayStr, -1);
  const recent28Start = shiftIsoDate(todayStr, -27);
  const concurrency = options.concurrency ?? 4;
  const maxActivityPages = options.maxActivityPages ?? 12;

  const endpointsCalled: string[] = [];
  const warnings: string[] = [];

  // Validate key & warm 24h Bearer token once before fanning out
  await exchangePersonalApiKey(apiKey, options);

  const safeGet = async (label: string, ep: string): Promise<unknown> => {
    endpointsCalled.push(ep.split('?')[0]);
    try {
      return await garminPersonalGetJson(apiKey, ep, options);
    } catch (err) {
      if (err instanceof GarminPersonalAuthError && err.keyRevoked) throw err;
      warnings.push(`${label}: ${err instanceof Error ? err.message : 'failed'}`);
      return null;
    }
  };

  // Optional Garmin endpoints: silently ignore 400/403/404/501 so unsupported endpoints never warn or revoke cookies
  const safeOptionalGet = async (ep: string): Promise<unknown> => {
    try {
      const data = await garminPersonalGetJson(apiKey, ep, {
        ...options,
        timeoutMs: Math.min(options.timeoutMs ?? 12_000, 12_000),
        optional: true,
      });
      if (data !== null) endpointsCalled.push(ep.split('?')[0]);
      return data;
    } catch (err) {
      if (err instanceof GarminPersonalAuthError && err.keyRevoked) throw err;
      return null;
    }
  };

  // 1. Paginate ALL activities across the requested window (up to 365 days)
  const rawActivities: Array<Record<string, unknown>> = [];
  const seenActivityIds = new Set<string>();
  const pageSize = 50;
  for (let page = 0; page < maxActivityPages; page++) {
    const startIdx = page * pageSize;
    const ep = `/activitylist-service/activities/search/activities?start=${startIdx}&limit=${pageSize}&startDate=${startDate}&endDate=${todayStr}`;
    const res = await safeGet(`Activities p${page + 1}`, ep);
    const rows = asArrayOfObjects(res);
    if (rows.length === 0) break;
    for (const r of rows) {
      const id = String(r.activityId ?? r.id ?? '');
      if (id && seenActivityIds.has(id)) continue;
      if (id) seenActivityIds.add(id);
      rawActivities.push(r);
    }
    if (rows.length < pageSize) break;
  }

  // 2. Chunked historical health fetches + optional extended Garmin metrics
  // Cap daily sleep/summary to 35d and HRV to 60d (Health tab renders 30d) while keeping full 365d activities & VO2max
  // so a full sync stays well under Garmin Personal API's 100 req/min rate limit.
  const wellnessDays = Math.min(daysBack, 35);
  const hrvDays = Math.min(daysBack, 60);
  const wellnessStart = shiftIsoDate(todayStr, -(wellnessDays - 1));
  const hrvStart = shiftIsoDate(todayStr, -(hrvDays - 1));
  const sleepWindows = splitDateRange(wellnessStart, todayStr, 28);
  const summaryWindows = splitDateRange(wellnessStart, todayStr, 28);
  const hrvWindows = splitDateRange(hrvStart, todayStr, 90);
  const vo2Windows = splitDateRange(startDate, todayStr, 90);

  const tasks: Array<() => Promise<{ kind: string; data: unknown }>> = [
    ...sleepWindows.map((w) => async () => ({
      kind: 'sleep_range',
      data: await safeGet(
        `Sleep ${w.start}..${w.end}`,
        `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${w.start}&endDate=${w.end}`
      ),
    })),
    ...summaryWindows.map((w) => async () => ({
      kind: 'summary_range',
      data: await safeGet(
        `Daily Summary ${w.start}..${w.end}`,
        `/usersummary-service/v2/dailysummaries?startDate=${w.start}&endDate=${w.end}`
      ),
    })),
    ...hrvWindows.map((w) => async () => ({
      kind: 'hrv_range',
      data: await safeGet(
        `HRV ${w.start}..${w.end}`,
        `/hrv-service/hrv/daily/${w.start}/${w.end}`
      ),
    })),
    ...vo2Windows.map((w) => async () => ({
      kind: 'vo2_range',
      data: await safeGet(
        `VO2max ${w.start}..${w.end}`,
        `/metrics-service/metrics/maxmet/daily/${w.start}/${w.end}`
      ),
    })),
    async () => ({
      kind: 'sleep_today',
      data: await safeGet('Sleep Today', `/sleep-service/sleep/dailySleep?date=${todayStr}`),
    }),
    async () => ({
      kind: 'sleep_yesterday',
      data: await safeGet('Sleep Yesterday', `/sleep-service/sleep/dailySleep?date=${yesterdayStr}`),
    }),
    async () => ({
      kind: 'hrv_today',
      data: await safeGet('HRV Today', `/hrv-service/hrv/${todayStr}`),
    }),
    async () => ({
      kind: 'body_battery',
      data: await safeGet(
        'Body Battery',
        `/wellness-service/wellness/bodyBattery/reports/daily?startDate=${recent28Start}&endDate=${todayStr}`
      ),
    }),
    async () => ({
      kind: 'steps',
      data: await safeGet('Steps', `/usersummary-service/stats/steps/daily/${recent28Start}/${todayStr}`),
    }),
    async () => ({
      kind: 'stress',
      data: await safeGet('Stress', `/usersummary-service/stats/stress/daily/${recent28Start}/${todayStr}`),
    }),
    async () => ({
      kind: 'hr_zones',
      data: await safeGet('HR Zones', '/biometric-service/heartRateZones/v2'),
    }),
    async () => ({
      kind: 'spo2_today',
      data: await safeGet('SpO2 Today', `/wellness-service/wellness/daily/spo2acclimation/${todayStr}`),
    }),
    async () => ({
      kind: 'spo2_yesterday',
      data: await safeGet('SpO2 Yesterday', `/wellness-service/wellness/daily/spo2acclimation/${yesterdayStr}`),
    }),
    async () => ({
      kind: 'fitness_age',
      data: await safeGet('Fitness Age', `/fitnessage-service/fitnessage/v2/${todayStr}`),
    }),
    async () => ({
      kind: 'daily_hr_today',
      data: await safeGet('Daily HR Today', `/wellness-service/wellness/dailyHeartRate?date=${todayStr}`),
    }),
    // Optional extended Garmin endpoints (non-fatal, silent on 403/404)
    async () => ({
      kind: 'readiness_today',
      data: await safeOptionalGet(`/metrics-service/metrics/trainingreadiness/${todayStr}`),
    }),
    async () => ({
      kind: 'readiness_yesterday',
      data: await safeOptionalGet(`/metrics-service/metrics/trainingreadiness/${yesterdayStr}`),
    }),
    async () => ({
      kind: 'training_status',
      data: await safeOptionalGet(`/metrics-service/metrics/trainingstatus/aggregated/${todayStr}`),
    }),
    async () => ({
      kind: 'race_predictions',
      data: await safeOptionalGet('/metrics-service/metrics/racepredictions/latest/0'),
    }),
    async () => ({
      kind: 'lactate_threshold',
      data: await safeOptionalGet('/biometric-service/biometric/latestLactateThreshold'),
    }),
    async () => ({
      kind: 'respiration_today',
      data: await safeOptionalGet(`/wellness-service/wellness/daily/respiration/${todayStr}`),
    }),
    async () => ({
      kind: 'personal_records',
      data: await safeOptionalGet('/personalrecord-service/personalrecord/prs'),
    }),
    async () => ({
      kind: 'gear',
      data: await safeOptionalGet('/gear-service/gear'),
    }),
  ];

  const fetched = await runPool(tasks, concurrency);

  const sleepRows: Array<Record<string, unknown>> = [];
  const summaryRows: Array<Record<string, unknown>> = [];
  const hrvRows: Array<Record<string, unknown>> = [];
  const vo2Rows: Array<Record<string, unknown>> = [];
  let bodyBatteryRaw: unknown = null;
  let stepsRaw: unknown = null;
  let stressRaw: unknown = null;
  let hrZonesRaw: unknown = null;
  const spo2Rows: Array<Record<string, unknown>> = [];
  let fitnessAgeRaw: unknown = null;
  let dailyHrToday: Record<string, unknown> | null = null;
  const readinessRows: Array<Record<string, unknown>> = [];
  let trainingStatusRaw: unknown = null;
  let racePredRaw: unknown = null;
  let lactateRaw: unknown = null;
  const respirationRows: Array<Record<string, unknown>> = [];
  let prRaw: unknown = null;
  let gearRaw: unknown = null;

  for (const item of fetched) {
    if (!item.data) continue;
    if (item.kind === 'sleep_range') {
      sleepRows.push(...asArrayOfObjects(item.data));
    } else if (item.kind === 'sleep_today' || item.kind === 'sleep_yesterday') {
      const obj = item.data as Record<string, unknown>;
      const dto =
        obj.dailySleepDTO && typeof obj.dailySleepDTO === 'object'
          ? (obj.dailySleepDTO as Record<string, unknown>)
          : obj;
      if (dto && typeof dto === 'object' && Object.keys(dto).length > 0) {
        const merged = {
          ...dto,
          restingHeartRate: obj.restingHeartRate ?? dto.restingHeartRate,
          avgOvernightHrv: obj.avgOvernightHrv ?? dto.avgOvernightHrv,
          hrvStatus: obj.hrvStatus ?? dto.hrvStatus,
          bodyBatteryChange: obj.bodyBatteryChange ?? dto.bodyBatteryChange,
        };
        sleepRows.push(merged);
      }
    } else if (item.kind === 'summary_range') {
      summaryRows.push(...asArrayOfObjects(item.data));
    } else if (item.kind === 'hrv_range') {
      hrvRows.push(...asArrayOfObjects(item.data));
    } else if (item.kind === 'hrv_today') {
      const obj = item.data as Record<string, unknown>;
      const sum =
        obj.hrvSummary && typeof obj.hrvSummary === 'object'
          ? (obj.hrvSummary as Record<string, unknown>)
          : obj;
      if (sum && typeof sum === 'object') hrvRows.push(sum);
    } else if (item.kind === 'vo2_range') {
      vo2Rows.push(...asArrayOfObjects(item.data));
    } else if (item.kind === 'body_battery') {
      bodyBatteryRaw = item.data;
    } else if (item.kind === 'steps') {
      stepsRaw = item.data;
    } else if (item.kind === 'stress') {
      stressRaw = item.data;
    } else if (item.kind === 'hr_zones') {
      hrZonesRaw = item.data;
    } else if (item.kind === 'spo2_today' || item.kind === 'spo2_yesterday') {
      if (typeof item.data === 'object' && !Array.isArray(item.data)) {
        spo2Rows.push(item.data as Record<string, unknown>);
      }
    } else if (item.kind === 'fitness_age') {
      fitnessAgeRaw = item.data;
    } else if (item.kind === 'daily_hr_today' && typeof item.data === 'object' && !Array.isArray(item.data)) {
      dailyHrToday = item.data as Record<string, unknown>;
    } else if (item.kind === 'readiness_today' || item.kind === 'readiness_yesterday') {
      readinessRows.push(...asArrayOfObjects(item.data));
      if (!Array.isArray(item.data) && typeof item.data === 'object') {
        readinessRows.push(item.data as Record<string, unknown>);
      }
    } else if (item.kind === 'training_status') {
      trainingStatusRaw = item.data;
    } else if (item.kind === 'race_predictions') {
      racePredRaw = item.data;
    } else if (item.kind === 'lactate_threshold') {
      lactateRaw = item.data;
    } else if (item.kind === 'respiration_today' && typeof item.data === 'object' && !Array.isArray(item.data)) {
      respirationRows.push(item.data as Record<string, unknown>);
    } else if (item.kind === 'personal_records') {
      prRaw = item.data;
    } else if (item.kind === 'gear') {
      gearRaw = item.data;
    }
  }

  // Merge duplicate sleep rows for the same day so richer `sleep_today` fields never get shadowed by sparse range rows
  const sleepByDay = new Map<string, Record<string, unknown>>();
  for (const s of sleepRows) {
    const day = String(s.calendarDate ?? s.day ?? s.date ?? '').slice(0, 10);
    if (!day) continue;
    const scores =
      s.sleepScores && typeof s.sleepScores === 'object'
        ? (s.sleepScores as Record<string, unknown>)
        : {};
    const overall =
      scores.overall && typeof scores.overall === 'object'
        ? (scores.overall as Record<string, unknown>)
        : {};
    const sleepSec = toNum(s.sleepTimeSeconds ?? s.totalSleepSeconds);
    const norm: Record<string, unknown> = {
      ...s,
      day,
      sleepScore: toNum(s.sleepScore ?? overall.value ?? s.overallScore),
      total_min: sleepSec !== null && sleepSec > 0 ? Math.round(sleepSec / 60) : toNum(s.total_min),
      deep_min: toNum(s.deepSleepSeconds) !== null ? Math.round(toNum(s.deepSleepSeconds)! / 60) : toNum(s.deep_min),
      light_min: toNum(s.lightSleepSeconds) !== null ? Math.round(toNum(s.lightSleepSeconds)! / 60) : toNum(s.light_min),
      rem_min: toNum(s.remSleepSeconds) !== null ? Math.round(toNum(s.remSleepSeconds)! / 60) : toNum(s.rem_min),
      awake_min: toNum(s.awakeSleepSeconds) !== null ? Math.round(toNum(s.awakeSleepSeconds)! / 60) : toNum(s.awake_min),
      avg_spo2: toNum(s.averageSpO2Value ?? s.avg_spo2),
      avg_respiration: toNum(s.averageRespirationValue ?? s.avgSleepRespirationValue ?? s.avg_respiration),
      resting_hr: toNum(s.restingHeartRate ?? s.resting_hr),
      overnight_hrv: toNum(s.avgOvernightHrv ?? s.overnight_hrv),
    };
    const prev = sleepByDay.get(day);
    if (!prev) {
      sleepByDay.set(day, norm);
    } else {
      const combined = { ...prev };
      for (const [k, v] of Object.entries(norm)) {
        if (v !== null && v !== undefined) combined[k] = v;
      }
      sleepByDay.set(day, combined);
    }
  }
  const normalizedSleepRows = [...sleepByDay.values()].sort((a, b) =>
    String(b.day ?? '').localeCompare(String(a.day ?? ''))
  );

  // Merge duplicate HRV rows per day
  const hrvByDay = new Map<string, Record<string, unknown>>();
  for (const h of hrvRows) {
    const day = String(h.calendarDate ?? h.day ?? h.date ?? '').slice(0, 10);
    if (!day) continue;
    const base =
      h.baseline && typeof h.baseline === 'object'
        ? (h.baseline as Record<string, unknown>)
        : {};
    const norm: Record<string, unknown> = {
      ...h,
      day,
      last_night_avg: toNum(h.lastNightAvg ?? h.last_night_avg),
      weekly_avg: toNum(h.weeklyAvg ?? h.weekly_avg),
      baseline_low: toNum(h.balancedLow ?? base.balancedLow ?? h.baseline_low),
      baseline_high: toNum(h.balancedUpper ?? base.balancedUpper ?? h.baseline_high),
      status: h.status ?? h.hrvStatus,
    };
    const prev = hrvByDay.get(day);
    if (!prev) {
      hrvByDay.set(day, norm);
    } else {
      const combined = { ...prev };
      for (const [k, v] of Object.entries(norm)) {
        if (v !== null && v !== undefined) combined[k] = v;
      }
      hrvByDay.set(day, combined);
    }
  }
  const normalizedHrvRows = [...hrvByDay.values()].sort((a, b) =>
    String(b.day ?? '').localeCompare(String(a.day ?? ''))
  );

  const bbByDay = extractBodyBatteryByDay(bodyBatteryRaw);

  const summaryByDay = new Map<string, Record<string, unknown>>();
  for (const d of summaryRows) {
    const day = String(d.calendarDate ?? d.day ?? d.date ?? '').slice(0, 10);
    if (!day) continue;
    const bb = bbByDay.get(day);
    const norm: Record<string, unknown> = {
      ...d,
      day,
      steps: toNum(d.totalSteps ?? d.steps),
      step_goal: toNum(d.dailyStepGoal ?? d.step_goal),
      calories: toNum(d.totalKilocalories ?? d.calories),
      bmr_calories: toNum(d.bmrKilocalories ?? d.bmr_calories),
      active_calories: toNum(d.activeKilocalories ?? d.active_calories),
      floors: toNum(d.floorsAscended ?? d.floors),
      stress_avg: toNum(d.averageStressLevel ?? d.stress_avg),
      stress_max: toNum(d.maxStressLevel ?? d.stress_max),
      resting_hr: toNum(d.restingHeartRate ?? d.resting_hr),
      resting_hr_avg_7d: toNum(d.lastSevenDaysAvgRestingHeartRate ?? d.resting_hr_avg_7d),
      bb_highest: toNum(d.bodyBatteryHighestValue ?? d.bb_highest) ?? bb?.bb_highest ?? null,
      bb_lowest: toNum(d.bodyBatteryLowestValue ?? d.bb_lowest) ?? bb?.bb_lowest ?? null,
      bb_at_wake: toNum(d.bodyBatteryAtWakeTime ?? d.bb_at_wake),
      bb_charged: toNum(d.bodyBatteryChargedValue ?? d.bb_charged) ?? bb?.bb_charged ?? null,
      bb_drained: toNum(d.bodyBatteryDrainedValue ?? d.bb_drained) ?? bb?.bb_drained ?? null,
      body_battery:
        toNum(d.bodyBatteryMostRecentValue ?? d.bodyBatteryHighestValue ?? d.body_battery) ??
        bb?.body_battery ??
        null,
      intensity_minutes_goal: toNum(d.intensityMinutesGoal ?? d.intensity_minutes_goal),
      moderate_min: toNum(d.moderateIntensityMinutes ?? d.moderate_min),
      vigorous_min: toNum(d.vigorousIntensityMinutes ?? d.vigorous_min),
      avg_sleep_respiration: toNum(d.avgSleepRespirationValue ?? d.avg_sleep_respiration),
      avg_waking_respiration: toNum(d.avgWakingRespirationValue ?? d.avg_waking_respiration),
      avg_spo2: toNum(d.averageSpo2 ?? d.averageSpO2Value ?? d.avg_spo2),
      latest_spo2: toNum(d.latestSpo2 ?? d.latest_spo2),
    };
    const prev = summaryByDay.get(day);
    if (!prev) {
      summaryByDay.set(day, norm);
    } else {
      const combined = { ...prev };
      for (const [k, v] of Object.entries(norm)) {
        if (v !== null && v !== undefined) combined[k] = v;
      }
      summaryByDay.set(day, combined);
    }
  }

  // Ensure days that only appeared in Body Battery reports still contribute BB metrics
  for (const [day, bb] of bbByDay.entries()) {
    if (!summaryByDay.has(day)) {
      summaryByDay.set(day, { day, ...bb });
    }
  }

  if (dailyHrToday) {
    const hrDay = String(
      dailyHrToday.calendarDate ?? dailyHrToday.day ?? dailyHrToday.date ?? todayStr
    ).slice(0, 10);
    const rhr = toNum(dailyHrToday.restingHeartRate);
    const rhr7 = toNum(dailyHrToday.lastSevenDaysAvgRestingHeartRate);
    const existing = summaryByDay.get(hrDay);
    if (existing) {
      if (existing.resting_hr == null && rhr !== null && rhr > 0) existing.resting_hr = rhr;
      if (existing.resting_hr_avg_7d == null && rhr7 !== null && rhr7 > 0) existing.resting_hr_avg_7d = rhr7;
    } else if (rhr !== null && rhr > 0) {
      summaryByDay.set(hrDay, {
        day: hrDay,
        resting_hr: rhr,
        resting_hr_avg_7d: rhr7,
      });
    }
  }

  const normalizedSummaryRows = [...summaryByDay.values()].sort((a, b) =>
    String(b.day ?? '').localeCompare(String(a.day ?? ''))
  );

  // Build synthetic respiration rows from sleep/summary when dedicated respiration endpoint isn't returned
  const combinedRespirationRows: Array<Record<string, unknown>> = [...respirationRows];
  if (combinedRespirationRows.length === 0) {
    for (const s of normalizedSleepRows.slice(0, 7)) {
      const day = String(s.day ?? '');
      const sleepResp = toNum(s.avg_respiration);
      const sumDay = summaryByDay.get(day);
      const wakeResp = sumDay ? toNum(sumDay.avg_waking_respiration) : null;
      if (day && (sleepResp !== null || wakeResp !== null)) {
        combinedRespirationRows.push({
          day,
          avg_sleep: sleepResp,
          avg_waking: wakeResp,
        });
      }
    }
  }

  // Map raw aerobic/anaerobic TE by activityId so we never lose Training Effect on Personal API rows
  const teById = new Map<string, { aero?: number; anaero?: number }>();
  for (const r of rawActivities) {
    const id = String(r.activityId ?? r.id ?? '').replace(/^garmin-/, '');
    if (!id) continue;
    const aero = toNum(r.aerobicTrainingEffect);
    const anaero = toNum(r.anaerobicTrainingEffect);
    if (aero !== null || anaero !== null) {
      teById.set(id, {
        ...(aero !== null ? { aero: Number(aero.toFixed(1)) } : {}),
        ...(anaero !== null ? { anaero: Number(anaero.toFixed(1)) } : {}),
      });
    }
  }

  // Normalize activities & tag as garmin_direct
  const activities = normalizeGarmlinkActivities(rawActivities).map((a) => {
    const rawId = a.id.replace(/^garmin-/, '');
    const te = teById.get(rawId);
    return {
      ...a,
      ...(a.aerobic_te == null && te?.aero != null ? { aerobic_te: te.aero } : {}),
      ...(a.anaerobic_te == null && te?.anaero != null ? { anaerobic_te: te.anaero } : {}),
      source: 'garmin_direct' as WatchActivity['source'],
      source_label: 'Garmin Connect Direct',
    };
  });

  const derivedPrs = derivePrsFromRawActivities(rawActivities, todayStr);
  const officialPrs = prRaw ? normalizeGarmlinkPrs(prRaw) : [];
  const prs = mergeEffortsByDistance(officialPrs, derivedPrs);
  const gear = gearRaw ? normalizeGarmlinkGear(gearRaw) : [];
  const vo2maxHistory = extractPersonalVo2MaxHistory(vo2Rows);

  const normalizedBatteryRows = [...bbByDay.entries()]
    .filter(([, bb]) =>
      (bb.body_battery !== null && bb.body_battery > 0) ||
      (bb.bb_highest !== null && bb.bb_highest > 0) ||
      (bb.bb_charged !== null && bb.bb_charged > 0) ||
      (bb.bb_drained !== null && bb.bb_drained > 0)
    )
    .map(([day, bb]) => ({
      day,
      ...bb,
      charged: bb.bb_charged,
      drained: bb.bb_drained,
    }))
    .sort((a, b) => b.day.localeCompare(a.day));

  const coreHealth = normalizeGarmlinkHealth(
    {
      hrvRaw: normalizedHrvRows,
      sleepRaw: normalizedSleepRows,
      batteryRaw: normalizedBatteryRows,
      summaryRaw: normalizedSummaryRows,
      trainingRaw: trainingStatusRaw,
    },
    activities,
    todayStr
  );

  // Extract HR zones from `/biometric-service/heartRateZones/v2`
  let parsedHrZones: GarminZone[] | null = null;
  let hrZoneFloors: number[] | null = null;
  if (hrZonesRaw) {
    const arr = Array.isArray(hrZonesRaw) ? hrZonesRaw : [hrZonesRaw];
    const runningSet =
      arr.find((z) => z && typeof z === 'object' && /RUNNING/i.test(String((z as Record<string, unknown>).sport ?? ''))) ??
      arr.find((z) => z && typeof z === 'object' && /DEFAULT/i.test(String((z as Record<string, unknown>).sport ?? ''))) ??
      arr[0];
    if (runningSet && typeof runningSet === 'object') {
      const zObj = runningSet as Record<string, unknown>;
      const f1 = toNum(zObj.zone1Floor);
      const f2 = toNum(zObj.zone2Floor);
      const f3 = toNum(zObj.zone3Floor);
      const f4 = toNum(zObj.zone4Floor);
      const f5 = toNum(zObj.zone5Floor);
      const maxHr = toNum(zObj.maxHeartRateUsed ?? zObj.maxHr);
      if (f1 !== null && f2 !== null && f3 !== null && f4 !== null && f5 !== null) {
        hrZoneFloors = [f1, f2, f3, f4, f5];
        parsedHrZones = [
          { zone: 1, low: Math.round(f1), high: Math.round(f2 - 1) },
          { zone: 2, low: Math.round(f2), high: Math.round(f3 - 1) },
          { zone: 3, low: Math.round(f3), high: Math.round(f4 - 1) },
          { zone: 4, low: Math.round(f4), high: Math.round(f5 - 1) },
          { zone: 5, low: Math.round(f5), high: maxHr !== null ? Math.round(maxHr) : null },
        ];
      }
    }
  }

  const anchorHealthDate = coreHealth?.date ?? todayStr;
  const { vo2max_running, ...extras } = normalizeGarminExtras(
    {
      prRaw,
      sleepRaw: normalizedSleepRows,
      summaryRaw: normalizedSummaryRows,
      readinessRaw: readinessRows.length > 0 ? readinessRows : undefined,
      racePredRaw,
      vo2maxRaw: vo2Rows,
      spo2Raw: spo2Rows,
      stressRaw,
      respirationRaw: combinedRespirationRows.length > 0 ? combinedRespirationRows : undefined,
      stepsRaw,
      lactateRaw,
      fitnessAgeRaw,
    },
    anchorHealthDate
  );

  const loadStats = computeTrainingLoadFromActivities(rawActivities, anchorHealthDate);
  const intensityStats = computeIntensityStatsFromSummaries(normalizedSummaryRows, anchorHealthDate);

  let health: HealthSnapshot | null = coreHealth;
  if (!health && (Object.keys(extras).length > 0 || vo2maxHistory.length > 0 || parsedHrZones)) {
    health = {
      date: todayStr,
      vo2max: vo2maxHistory[0]?.precise ?? null,
      hrv_last_night: null,
      hrv_weekly_avg: null,
      hrv_status: 'BALANCED',
      hrv_baseline_low: null,
      hrv_baseline_high: null,
      sleep_score: null,
      sleep_hours: null,
      body_battery: null,
      resting_hr: null,
      stress_avg: null,
      load_anaerobic: null,
      load_aerobic_low: null,
      load_aerobic_high: null,
      consecutive_run_days: 0,
      source: 'garmin_direct' as HealthSnapshot['source'],
      synced_at: new Date().toISOString(),
    };
  }
  if (health) {
    const merged: Record<string, unknown> = { ...health, source: 'garmin_direct' };
    for (const [k, v] of Object.entries(extras)) {
      if (v === null || v === undefined) continue;
      const gapFillOnly = k.startsWith('sleep_') || k.endsWith('_min');
      if (gapFillOnly && merged[k] != null) continue;
      merged[k] = v;
    }
    const latestVo2Entry = vo2maxHistory[0] ?? null;
    const latestVo2 = latestVo2Entry?.precise ?? latestVo2Entry?.value ?? vo2max_running ?? null;
    if (latestVo2 !== null) {
      merged.vo2max = latestVo2;
      merged.vo2max_precise = latestVo2Entry?.precise ?? Number(latestVo2.toFixed(1));
      merged.vo2max_display = latestVo2Entry?.value ?? Math.round(latestVo2);
      if (latestVo2Entry?.date) merged.vo2max_date = latestVo2Entry.date;
    }
    if (parsedHrZones) merged.hr_zones = parsedHrZones;
    if (vo2maxHistory.length > 0) merged.vo2max_history = vo2maxHistory;
    if (merged.acute_load == null && loadStats.acuteLoad !== null) merged.acute_load = loadStats.acuteLoad;
    if (merged.chronic_load == null && loadStats.chronicLoad !== null) merged.chronic_load = loadStats.chronicLoad;
    if (merged.acwr_ratio == null && loadStats.acwrRatio !== null) merged.acwr_ratio = loadStats.acwrRatio;
    if (merged.acwr_status == null && loadStats.acwrStatus !== null) merged.acwr_status = loadStats.acwrStatus;
    if (merged.intensity_weekly_total == null && intensityStats.weeklyTotal !== null) {
      merged.intensity_weekly_total = intensityStats.weeklyTotal;
    }
    if (merged.intensity_week_goal == null && intensityStats.weekGoal !== null) {
      merged.intensity_week_goal = intensityStats.weekGoal;
    }
    if (merged.vigorous_minutes_avg == null && intensityStats.vigorousAvg !== null) {
      merged.vigorous_minutes_avg = intensityStats.vigorousAvg;
    }
    health = merged as unknown as HealthSnapshot;
  }

  const healthHistory = buildGarmlinkHealthHistory({
    sleepRaw: normalizedSleepRows,
    hrvRaw: normalizedHrvRows,
    summaryRaw: normalizedSummaryRows,
  });

  // 3. Optional: decode `.FIT` files for the 5 most recent strength workouts to populate Strength History
  const strengthActivities: StrengthActivitySummary[] = [];
  if (options.fetchStrengthFits !== false) {
    const recentStrength = activities
      .filter((a) => /strength|weight|lift|resistance/i.test(`${a.activity_type} ${a.name}`))
      .slice(0, 5);

    const fitTasks = recentStrength.map((act) => async () => {
      const rawId = act.id.replace(/^garmin-/, '');
      try {
        const bytes = await garminPersonalGetBytes(
          apiKey,
          `/download-service/files/activity/${encodeURIComponent(rawId)}`,
          options
        );
        if (!bytes) return null;
        const decoded = decodeFitActivity(bytes, hrZoneFloors);
        if (!decoded) return null;
        return {
          activity_id: rawId,
          name: act.name,
          date: act.date,
          duration_s: act.duration_s,
          sets: decoded.strength_sets,
        } as StrengthActivitySummary;
      } catch {
        return null;
      }
    });
    const decodedStrength = await runPool(fitTasks, 3);
    for (const s of decodedStrength) {
      if (s) strengthActivities.push(s);
    }
  }

  return {
    activities,
    prs,
    gear,
    health,
    health_history: healthHistory,
    strength_activities: strengthActivities,
    strength_history: summarizeStrengthHistory(strengthActivities),
    vo2max_history: vo2maxHistory,
    hr_zone_floors: hrZoneFloors,
    days_synced: daysBack,
    endpoints_called: Array.from(new Set(endpointsCalled)),
    warnings,
    synced_at: new Date().toISOString(),
  };
}

/**
 * Fetch full activity detail directly from Garmin Personal API:
 * `/activity-service/activity/{id}` + official `.FIT` download decoded via `@garmin/fitsdk`.
 */
function mapGarminSplitRole(raw: unknown): ActivitySplitRow['split_role'] {
  const s = String(raw ?? '').toUpperCase().trim();
  if (s === 'INTERVAL_ACTIVE' || s === 'ACTIVE' || s === 'INTERVAL' || s === 'RWD_RUN') return 'work';
  if (s === 'INTERVAL_REST' || s === 'REST' || s === 'RWD_STAND') return 'rest';
  if (s === 'INTERVAL_RECOVERY' || s === 'RECOVERY' || s === 'RWD_WALK') return 'recovery';
  if (s === 'INTERVAL_WARMUP' || s === 'WARMUP') return 'warmup';
  if (s === 'INTERVAL_COOLDOWN' || s === 'COOLDOWN') return 'cooldown';
  return 'lap';
}

function parseGarminSplitsJson(raw: unknown): ActivitySplitRow[] {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const arr = Array.isArray(raw)
    ? raw
    : Array.isArray(obj?.lapDTOs)
      ? obj.lapDTOs
      : Array.isArray(obj?.splits)
        ? obj.splits
        : [];
  const mToFt = (m: number | null) => (m !== null ? Math.round(m * 3.28084) : null);

  return arr
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
    .map((l, idx) => {
      const distM = toNum(l.distance ?? l.totalDistance) ?? 0;
      const durS = toNum(l.duration ?? l.movingDuration ?? l.elapsedDuration ?? l.totalTimerTime) ?? 0;
      const distMi = distM / 1609.344;
      const distKm = distM / 1000;
      const rawSpd = toNum(l.averageSpeed ?? l.averageMovingSpeed);
      const calcSpd = distM > 0 && durS > 0 ? distM / durS : null;
      const avgSpd =
        rawSpd !== null && rawSpd > 0.2 && (calcSpd === null || Math.abs(rawSpd - calcSpd) / Math.max(calcSpd, 0.05) <= 0.25)
          ? rawSpd
          : calcSpd;
      const paceMi = avgSpd !== null && avgSpd > 0.15 ? 1609.344 / avgSpd : distMi > 0 && durS > 0 ? durS / distMi : null;
      const paceKm = avgSpd !== null && avgSpd > 0.15 ? 1000 / avgSpd : distKm > 0 && durS > 0 ? durS / distKm : null;
      const gapSpd = toNum(l.avgGradeAdjustedSpeed ?? l.averageGradeAdjustedSpeed);
      const gapMi = gapSpd !== null && gapSpd > 0.15 ? 1609.344 / gapSpd : null;
      const gapKm = gapSpd !== null && gapSpd > 0.15 ? 1000 / gapSpd : null;
      const rawCad = toNum(l.averageRunCadence ?? l.averageRunningCadenceInStepsPerMinute ?? l.averageCadence);
      const avgCad = rawCad !== null && rawCad > 0 ? Math.round(rawCad < 120 ? rawCad * 2 : rawCad) : null;
      const startLat = toNum(l.startLatitude ?? l.startLat);
      const startLng = toNum(l.startLongitude ?? l.startLng ?? l.startLon);

      return {
        index: toNum(l.lapIndex) ?? idx + 1,
        label: String(toNum(l.lapIndex) ?? idx + 1),
        distance_m: Math.round(distM),
        distance_mi: Number(distMi.toFixed(2)),
        duration_s: Number(durS.toFixed(1)),
        pace_s_per_mi: paceMi !== null ? Number(paceMi.toFixed(1)) : null,
        pace_s_per_km: paceKm !== null ? Number(paceKm.toFixed(1)) : null,
        gap_s_per_mi: gapMi !== null ? Number(gapMi.toFixed(1)) : null,
        gap_s_per_km: gapKm !== null ? Number(gapKm.toFixed(1)) : null,
        split_role: mapGarminSplitRole(l.intensityType ?? l.type ?? l.intensity),
        avg_hr: toNum(l.averageHR ?? l.avgHr),
        max_hr: toNum(l.maxHR ?? l.maxHr),
        elev_gain_ft: mToFt(toNum(l.elevationGain ?? l.totalAscent)),
        elev_loss_ft: mToFt(toNum(l.elevationLoss ?? l.totalDescent)),
        avg_cadence: avgCad,
        avg_power_w: toNum(l.averagePower ?? l.avgPower),
        start_lat: startLat !== null && Math.abs(startLat) <= 90 && Math.abs(startLat) > 1e-6 ? startLat : null,
        start_lng: startLng !== null && Math.abs(startLng) <= 180 && Math.abs(startLng) > 1e-6 ? startLng : null,
      };
    });
}

function parseGarminDetailsJson(raw: unknown): {
  routeTrack: RouteTrackPoint[];
  timeseries: ActivityTimeseriesPoint[];
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { routeTrack: [], timeseries: [] };
  }
  const obj = raw as Record<string, unknown>;
  const rawTrack: RouteTrackPoint[] = [];

  const geo =
    obj.geoPolylineDTO && typeof obj.geoPolylineDTO === 'object'
      ? (obj.geoPolylineDTO as Record<string, unknown>)
      : null;
  const poly = Array.isArray(geo?.polyline)
    ? geo.polyline
    : Array.isArray(obj.polyline)
      ? obj.polyline
      : [];
  for (const pt of poly) {
    if (!pt || typeof pt !== 'object') continue;
    const p = pt as Record<string, unknown>;
    const lat = toNum(p.lat ?? p.latitude);
    const lon = toNum(p.lon ?? p.lng ?? p.longitude);
    if (lat !== null && lon !== null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (Math.abs(lat) > 1e-6 || Math.abs(lon) > 1e-6)) {
      const last = rawTrack[rawTrack.length - 1];
      if (!last || last.lat !== lat || last.lon !== lon) {
        rawTrack.push({ lat, lon });
      }
    }
  }

  const descriptors = Array.isArray(obj.metricDescriptors) ? obj.metricDescriptors : [];
  const keyToIdx = new Map<string, number>();
  for (const d of descriptors) {
    if (!d || typeof d !== 'object') continue;
    const rec = d as Record<string, unknown>;
    const key = String(rec.key ?? '').trim();
    const idx = toNum(rec.metricsIndex);
    if (key && idx !== null) keyToIdx.set(key, idx);
  }

  const pickMetric = (arr: unknown[], keys: string[]): number | null => {
    for (const k of keys) {
      const idx = keyToIdx.get(k);
      if (idx !== undefined && idx >= 0 && idx < arr.length) {
        const n = toNum(arr[idx]);
        if (n !== null) return n;
      }
    }
    return null;
  };

  const metricsRows = Array.isArray(obj.activityDetailMetrics) ? obj.activityDetailMetrics : [];
  const targetPts = 250;
  const step = metricsRows.length > targetPts ? metricsRows.length / targetPts : 1;
  const totalOut = Math.min(metricsRows.length, targetPts);
  const timeseries: ActivityTimeseriesPoint[] = [];
  const trackFromMetrics: RouteTrackPoint[] = [];

  for (let i = 0; i < totalOut; i++) {
    const row = metricsRows[Math.min(metricsRows.length - 1, Math.round(i * step))];
    if (!row || typeof row !== 'object') continue;
    const arr = Array.isArray((row as Record<string, unknown>).metrics)
      ? ((row as Record<string, unknown>).metrics as unknown[])
      : [];
    const lat = pickMetric(arr, ['directLatitude', 'latitude']);
    const lng = pickMetric(arr, ['directLongitude', 'longitude']);
    const validLat = lat !== null && Math.abs(lat) <= 90 && Math.abs(lat) > 1e-6 ? lat : null;
    const validLng = lng !== null && Math.abs(lng) <= 180 && Math.abs(lng) > 1e-6 ? lng : null;
    if (validLat !== null && validLng !== null) {
      trackFromMetrics.push({ lat: validLat, lon: validLng });
    }
    const altM = pickMetric(arr, ['directElevation', 'directCorrectedElevation', 'directAltitude', 'altitude']);
    const hrRaw = pickMetric(arr, ['directHeartRate', 'heartRate']);
    const spdRaw = pickMetric(arr, ['directSpeed', 'speed']);
    const speedMps = spdRaw !== null && spdRaw > 0 && spdRaw < 15 ? spdRaw : null;
    const paceS = speedMps !== null && speedMps >= 1.2 ? 1609.344 / speedMps : null;
    const cadRaw = pickMetric(arr, ['directRunCadence', 'directDoubleCadence', 'directCadence', 'cadence']);
    const cadSpm = cadRaw !== null && cadRaw >= 45 && cadRaw <= 260 ? Math.round(cadRaw < 120 ? cadRaw * 2 : cadRaw) : null;
    const pwrRaw = pickMetric(arr, ['directPower', 'power']);
    const powerW = pwrRaw !== null && pwrRaw > 0 && pwrRaw <= 1500 ? Math.round(pwrRaw) : null;

    timeseries.push({
      idx: i,
      frac: totalOut > 1 ? i / (totalOut - 1) : 0,
      lat: validLat,
      lng: validLng,
      altitude_ft: altM !== null && altM > -500 && altM < 9000 ? Number((altM * 3.28084).toFixed(1)) : null,
      hr: hrRaw !== null && hrRaw >= 35 && hrRaw <= 240 ? Math.round(hrRaw) : null,
      speed_mps: speedMps !== null ? Number(speedMps.toFixed(3)) : null,
      pace_s_per_mi: paceS !== null ? Number(paceS.toFixed(1)) : null,
      cadence: cadSpm,
      power_w: powerW,
    });
  }

  const chosenTrack = rawTrack.length >= 2 ? rawTrack : trackFromMetrics;
  const routeTrack = chosenTrack.length >= 2 ? downsampleRouteTrack(chosenTrack, 450) : [];
  return { routeTrack, timeseries };
}

function parseGarminHrZonesJson(raw: unknown): ActivityHrZone[] {
  const arr = Array.isArray(raw) ? raw : [];
  const out: ActivityHrZone[] = [];
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    const z = item as Record<string, unknown>;
    const zoneNum = toNum(z.zoneNumber ?? z.zone_number);
    const secs = toNum(z.secsInZone ?? z.secs_in_zone);
    const low = toNum(z.zoneLowBoundary ?? z.low_bpm) ?? 0;
    if (zoneNum !== null && secs !== null && secs >= 0) {
      out.push({
        zone_number: Math.round(zoneNum),
        low_bpm: Math.round(low),
        secs_in_zone: Math.round(secs),
      });
    }
  }
  return out.sort((a, b) => a.zone_number - b.zone_number);
}

export async function fetchGarminPersonalActivityDetail(
  apiKey: string,
  activityId: string,
  hrZoneFloors?: number[] | null,
  options: Pick<GarminPersonalOptions, 'baseUrl' | 'tokenUrl' | 'fetchImpl' | 'timeoutMs'> = {}
): Promise<NormalizedActivityDetail> {
  const cleanId = activityId.replace(/^garmin-/, '').trim();
  const encId = encodeURIComponent(cleanId);
  let rateLimited = false;

  const optJson = (ep: string) =>
    garminPersonalGetJson(apiKey, ep, { ...options, optional: true }).catch((err) => {
      if (err instanceof GarminPersonalAuthError && err.keyRevoked) throw err;
      if (err instanceof GarminPersonalApiError && err.status === 429) rateLimited = true;
      return null;
    });

  const [actJson, fitBytes, typedSplitsRaw] = await Promise.all([
    garminPersonalGetJson(apiKey, `/activity-service/activity/${encId}`, options).catch((err) => {
      if (err instanceof GarminPersonalAuthError && err.keyRevoked) throw err;
      if (err instanceof GarminPersonalApiError && err.status === 429) rateLimited = true;
      return null;
    }),
    garminPersonalGetBytes(apiKey, `/download-service/files/activity/${encId}`, options).catch((err) => {
      if (err instanceof GarminPersonalAuthError && err.keyRevoked) throw err;
      return null;
    }),
    optJson(`/activity-service/activity/${encId}/typedsplits`),
  ]);

  const decoded = fitBytes ? decodeFitActivity(fitBytes, hrZoneFloors) : null;
  const needSplits = !decoded || decoded.splits.length === 0;
  const needDetails = !decoded || (decoded.routeTrack.length < 2 && decoded.timeseries.length === 0);
  const needHrZones = !decoded || decoded.hr_zones.length === 0;

  const [splitsRaw, detailsRaw, hrZonesRaw] = await Promise.all([
    needSplits ? optJson(`/activity-service/activity/${encId}/splits`) : Promise.resolve(null),
    needDetails
      ? optJson(`/activity-service/activity/${encId}/details?maxChartSize=250&maxPolySize=450`)
      : Promise.resolve(null),
    needHrZones ? optJson(`/activity-service/activity/${encId}/hrTimeInZones`) : Promise.resolve(null),
  ]);

  if (!actJson && !fitBytes && !splitsRaw && !typedSplitsRaw && !detailsRaw) {
    if (rateLimited) {
      throw new GarminPersonalApiError(
        'Garmin Connect rate limit reached — wait ~40 seconds and tap Retry.',
        429
      );
    }
    throw new GarminPersonalApiError('No activity detail or FIT file returned from Garmin Connect.', 404);
  }

  const typedSplitsArr =
    typedSplitsRaw && typeof typedSplitsRaw === 'object' && !Array.isArray(typedSplitsRaw)
      ? ((typedSplitsRaw as Record<string, unknown>).splits ?? typedSplitsRaw)
      : typedSplitsRaw;

  const enrichedActRaw: Record<string, unknown> = {
    ...(actJson && typeof actJson === 'object' && !Array.isArray(actJson)
      ? (actJson as Record<string, unknown>)
      : {}),
    ...(typedSplitsArr ? { typed_splits: typedSplitsArr } : {}),
  };

  const baseDetail = normalizeGarmlinkActivityDetail(enrichedActRaw, null, cleanId);
  const jsonSplits = splitsRaw
    ? parseGarminSplitsJson(splitsRaw)
    : typedSplitsArr
      ? parseGarminSplitsJson(typedSplitsArr)
      : [];
  const jsonDetails = detailsRaw ? parseGarminDetailsJson(detailsRaw) : { routeTrack: [], timeseries: [] };
  const jsonHrZones = hrZonesRaw ? parseGarminHrZonesJson(hrZonesRaw) : [];

  const mergedSummary = { ...baseDetail.summary };
  if (decoded) {
    for (const [k, v] of Object.entries(decoded.summary_patch)) {
      if (v !== null && v !== undefined && mergedSummary[k as keyof typeof mergedSummary] == null) {
        (mergedSummary as Record<string, unknown>)[k] = v;
      }
    }
  }

  const combined: NormalizedActivityDetail = {
    ...baseDetail,
    summary: mergedSummary,
    splits:
      decoded && decoded.splits.length > 0
        ? decoded.splits
        : jsonSplits.length > 0
          ? jsonSplits
          : baseDetail.splits,
    timeseries:
      decoded && decoded.timeseries.length > 0
        ? decoded.timeseries
        : jsonDetails.timeseries.length > 0
          ? jsonDetails.timeseries
          : baseDetail.timeseries,
    routeTrack:
      decoded && decoded.routeTrack.length >= 2
        ? decoded.routeTrack
        : jsonDetails.routeTrack.length >= 2
          ? jsonDetails.routeTrack
          : baseDetail.routeTrack,
    hr_zones:
      decoded && decoded.hr_zones.length > 0
        ? decoded.hr_zones
        : jsonHrZones.length > 0
          ? jsonHrZones
          : baseDetail.hr_zones,
    power_zones:
      decoded && decoded.power_zones.length > 0 ? decoded.power_zones : baseDetail.power_zones,
  };

  return refineActivityDetailIntervals(enrichedActRaw, combined);
}
