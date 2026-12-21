import crypto from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import {
  clearBearerTokenCache,
  exchangePersonalApiKey,
  fetchGarminPersonalActivityDetail,
  GarminPersonalApiError,
  GarminPersonalAuthError,
  syncGarminPersonalData,
  type GarminPersonalOptions,
  type GarminPersonalSyncResult,
} from './garminPersonalClient';
import {
  callGarmlinkMcpTool,
  closeGarmlinkMcpSession,
  DEFAULT_GARMLINK_MCP_URL,
  openGarmlinkMcpSession,
  pickTool,
  resolveAllowedOrigin,
  type ResolveOriginOptions,
} from './garmlinkClient';
import { GARMLINK_AUTH_BASE, GARMLINK_SEALED_COOKIE_NAME } from './garmlinkRouter';
import {
  normalizeGarminExtras,
  normalizeGarmlinkGear,
  normalizeGarmlinkHealth,
  normalizeGarmlinkPrs,
  type GarmlinkGearItem,
  type NormalizedActivityDetail,
} from './watchData';
import type { Effort, HealthSnapshot } from './types';

export const GARMIN_DIRECT_COOKIE_NAME = 'racekit_garmin_key_sealed';
const KEY_COOKIE_MAX_AGE_S = 365 * 86400;
const DETAIL_CACHE_TTL_MS = 30 * 60 * 1000;
const SYNC_CACHE_TTL_MS = 12 * 3600 * 1000;
const SUPPLEMENT_CACHE_TTL_MS = 30 * 60 * 1000;

export interface GarminPersonalRouterDeps {
  baseUrl?: string;
  tokenUrl?: string;
  mcpUrl?: string;
  garmlinkTokenUrl?: string;
  encryptionSecret?: string;
  envApiKey?: string;
  originOptions?: ResolveOriginOptions;
  isOwner?: (req: Request) => boolean;
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, 'log' | 'warn'>;
}

interface SealedGarmlinkToken {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  client_id?: string;
}

export interface GarmlinkHybridSupplement {
  health_patch: Partial<HealthSnapshot>;
  gear: GarmlinkGearItem[];
  prs: Effort[];
  tools_called: string[];
}

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val, 'utf8').digest('hex');
}

function deriveKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

function encryptText(plaintext: string, secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.from(
    JSON.stringify({
      v: 1,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: enc.toString('base64'),
    }),
    'utf8'
  ).toString('base64url');
}

function decryptText(blob: string, secret: string): string | null {
  try {
    let rawJson: string;
    if (blob.startsWith('gd_enc_v1:')) {
      rawJson = Buffer.from(blob.slice('gd_enc_v1:'.length), 'base64url').toString('utf8');
    } else if (blob.startsWith('rk_enc_v1:')) {
      rawJson = blob.slice('rk_enc_v1:'.length);
    } else {
      rawJson = Buffer.from(blob, 'base64url').toString('utf8');
    }
    const parsed = JSON.parse(rawJson) as { v?: number; iv?: string; tag?: string; data?: string };
    if (parsed.v !== 1 || !parsed.iv || !parsed.tag || !parsed.data) return null;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveKey(secret),
      Buffer.from(parsed.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(parsed.data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    return null;
  }
}

function unsealGarmlinkBlob(blob: string | null | undefined, secret: string): SealedGarmlinkToken | null {
  if (!blob) return null;
  const plain = decryptText(blob, secret);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as {
      a?: string;
      r?: string | null;
      e?: number;
      c?: string | null;
    };
    if (!parsed || typeof parsed.a !== 'string' || !parsed.a) return null;
    const exp = typeof parsed.e === 'number' && Number.isFinite(parsed.e) ? parsed.e : Date.now() + 3600_000;
    if (!parsed.r && Date.now() > exp) return null;
    return {
      access_token: parsed.a,
      refresh_token: typeof parsed.r === 'string' && parsed.r ? parsed.r : undefined,
      expires_at: exp,
      client_id: typeof parsed.c === 'string' && parsed.c ? parsed.c : undefined,
    };
  } catch {
    return null;
  }
}

function parseCookies(header: string | undefined): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function appendSetCookie(res: Response, cookieStr: string): void {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) res.setHeader('Set-Cookie', cookieStr);
  else if (Array.isArray(prev)) res.setHeader('Set-Cookie', [...prev.map(String), cookieStr]);
  else res.setHeader('Set-Cookie', [String(prev), cookieStr]);
}

function isRequestHttps(req: Request, envAppUrl?: string): boolean {
  if (req.secure) return true;
  const fwd = req.header('x-forwarded-proto');
  if (fwd && fwd.split(',')[0].trim().toLowerCase() === 'https') return true;
  return Boolean(envAppUrl?.startsWith('https://'));
}

const HYBRID_SUPPLEMENT_HEALTH_KEYS: Array<keyof HealthSnapshot> = [
  'readiness',
  'garmin_race_predictions',
  'lthr_bpm',
  'running_ftp_w',
  'running_ftp_wkg',
  'power_zones',
  'hr_zones',
  'training_status_phrase',
  'training_balance_feedback',
  'load_aerobic_low',
  'load_aerobic_low_min',
  'load_aerobic_low_max',
  'load_aerobic_high',
  'load_aerobic_high_min',
  'load_aerobic_high_max',
  'load_anaerobic',
  'load_anaerobic_min',
  'load_anaerobic_max',
  'acute_load',
  'chronic_load',
  'acwr_ratio',
  'acwr_status',
  'fitness_age',
  'vigorous_minutes_avg',
  'intensity_weekly_total',
  'intensity_week_goal',
  'respiration_avg_sleep',
  'respiration_avg_waking',
  'respiration_avg',
];

/**
 * Merge Garmin-exclusive calculated metrics from Garmlink (Readiness, 4-Week Load Focus,
 * Watch Race Forecast, Lactate Threshold/Power Zones, Gear, Accepted PRs) into a live
 * Garmin Direct sync result while keeping Garmin Direct's 365-day activities, sleep, HRV,
 * and daily vitals authoritative.
 */
export function mergeHybridSupplement(
  direct: GarminPersonalSyncResult,
  supplement: GarmlinkHybridSupplement | null
): GarminPersonalSyncResult {
  if (!supplement) return direct;

  let mergedHealth = direct.health;
  if (mergedHealth && Object.keys(supplement.health_patch).length > 0) {
    const next: Record<string, unknown> = { ...mergedHealth };
    for (const key of HYBRID_SUPPLEMENT_HEALTH_KEYS) {
      const val = supplement.health_patch[key];
      if (val === null || val === undefined) continue;
      if (Array.isArray(val) && val.length === 0) continue;
      if (next[key] == null || (Array.isArray(next[key]) && (next[key] as unknown[]).length === 0)) {
        next[key] = val;
      }
    }
    mergedHealth = next as unknown as HealthSnapshot;
  }

  const gear = direct.gear.length > 0 ? direct.gear : supplement.gear;

  const prByDist = new Map<string, Effort>();
  for (const p of [...direct.prs, ...supplement.prs]) {
    if (!Number.isFinite(p.time_s) || p.time_s <= 0) continue;
    const key = String(Math.round(p.distance_m));
    const prev = prByDist.get(key);
    if (!prev || p.time_s < prev.time_s) {
      prByDist.set(key, p);
    }
  }
  const prs = [...prByDist.values()].sort((a, b) => a.distance_m - b.distance_m);

  return {
    ...direct,
    health: mergedHealth,
    gear,
    prs,
    endpoints_called: Array.from(new Set([...direct.endpoints_called, ...supplement.tools_called])),
  };
}

function mergeSyncResults(
  older: GarminPersonalSyncResult,
  newer: GarminPersonalSyncResult
): GarminPersonalSyncResult {
  const actMap = new Map(older.activities.map((a) => [a.id, a]));
  for (const a of newer.activities) actMap.set(a.id, a);
  const activities = [...actMap.values()].sort((a, b) => b.date.localeCompare(a.date));

  const histMap = new Map(older.health_history.map((d) => [d.date, d]));
  for (const d of newer.health_history) histMap.set(d.date, d);
  const health_history = [...histMap.values()].sort((a, b) => b.date.localeCompare(a.date));

  const prMap = new Map(older.prs.map((p) => [String(Math.round(p.distance_m)), p]));
  for (const p of newer.prs) {
    const k = String(Math.round(p.distance_m));
    const prev = prMap.get(k);
    if (!prev || p.time_s < prev.time_s) prMap.set(k, p);
  }
  const prs = [...prMap.values()].sort((a, b) => a.distance_m - b.distance_m);

  const vo2Map = new Map(older.vo2max_history.map((v) => [v.date, v]));
  for (const v of newer.vo2max_history) vo2Map.set(v.date, v);
  const vo2max_history = [...vo2Map.values()].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));

  const strMap = new Map(older.strength_activities.map((s) => [s.activity_id, s]));
  for (const s of newer.strength_activities) strMap.set(s.activity_id, s);
  const strength_activities = [...strMap.values()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 10);

  let mergedHealth = newer.health;
  if (mergedHealth && older.health) {
    const next: Record<string, unknown> = { ...mergedHealth };
    for (const key of HYBRID_SUPPLEMENT_HEALTH_KEYS) {
      const oldVal = older.health[key];
      if (next[key] == null && oldVal != null) {
        next[key] = oldVal;
      }
    }
    if (vo2max_history.length > 0) next.vo2max_history = vo2max_history;
    mergedHealth = next as unknown as HealthSnapshot;
  } else if (!mergedHealth) {
    mergedHealth = older.health;
  }

  return {
    ...newer,
    activities,
    prs,
    gear: newer.gear.length > 0 ? newer.gear : older.gear,
    health: mergedHealth,
    health_history,
    strength_activities,
    strength_history:
      newer.strength_history.length > 0 ? newer.strength_history : older.strength_history,
    vo2max_history,
    hr_zone_floors: newer.hr_zone_floors ?? older.hr_zone_floors,
    days_synced: Math.max(older.days_synced, newer.days_synced),
  };
}

export function createGarminPersonalRouter(deps: GarminPersonalRouterDeps = {}): { router: Router } {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const logger = deps.logger ?? console;
  const mcpUrl = deps.mcpUrl ?? DEFAULT_GARMLINK_MCP_URL;
  const garmlinkTokenUrl = deps.garmlinkTokenUrl ?? `${GARMLINK_AUTH_BASE}/token`;
  const sealingSecret =
    deps.encryptionSecret?.trim() ||
    process.env.GARMLINK_SESSION_SECRET?.trim() ||
    process.env.GROQ_API_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    'racekit-local-garmin-personal-secret';

  const originOpts: ResolveOriginOptions = deps.originOptions ?? {
    envAppUrl: process.env.APP_URL,
    renderExternalUrl: process.env.RENDER_EXTERNAL_URL,
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    fallbackPort: Number(process.env.PORT || 5173),
    allowLocalhost: process.env.NODE_ENV !== 'production',
  };

  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '')
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/+$/, '')
    .trim();
  const supabaseAnonKey = (process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '')
    .replace(/^-[a-zA-Z]-/, '')
    .trim();

  const syncCache = new Map<string, { result: GarminPersonalSyncResult; cachedAt: number }>();
  const supplementCache = new Map<string, { supplement: GarmlinkHybridSupplement; cachedAt: number }>();
  const detailCache = new Map<string, { detail: NormalizedActivityDetail; cachedAt: number }>();
  const hrZonesCache = new Map<string, number[]>();

  const setNoStore = (res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');
  };

  const verifySameOrigin = (req: Request, res: Response): boolean => {
    const originHeader = req.header('origin');
    if (!originHeader) return true;
    const expected = resolveAllowedOrigin(originHeader, originOpts);
    try {
      if (new URL(originHeader).origin === expected) return true;
    } catch {}
    const reqHost = req.get('host');
    if (reqHost) {
      try {
        const parsed = new URL(originHeader);
        const proto = isRequestHttps(req, originOpts.envAppUrl ?? originOpts.renderExternalUrl)
          ? 'https:'
          : 'http:';
        if (parsed.host === reqHost && parsed.protocol === proto) return true;
      } catch {}
    }
    res.status(403).json({ error: 'Cross-origin request rejected.' });
    return false;
  };

  const setKeyCookie = (req: Request, res: Response, apiKey: string | null) => {
    const isHttps = isRequestHttps(req, originOpts.envAppUrl ?? originOpts.renderExternalUrl);
    const sameSite = isHttps ? 'SameSite=Lax; Secure' : 'SameSite=Lax';
    if (apiKey) {
      const sealed = encryptText(apiKey, sealingSecret);
      appendSetCookie(
        res,
        `${GARMIN_DIRECT_COOKIE_NAME}=${encodeURIComponent(sealed)}; Path=/; HttpOnly; Max-Age=${KEY_COOKIE_MAX_AGE_S}; ${sameSite}`
      );
    } else {
      appendSetCookie(
        res,
        `${GARMIN_DIRECT_COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0; ${sameSite}`
      );
    }
  };

  const getSupabaseJwt = (req: Request): string | null => {
    const raw = req.header('x-supabase-token');
    if (!raw) return null;
    const t = raw.trim();
    return t.length > 20 ? t : null;
  };

  const saveAccountKey = async (req: Request, apiKey: string): Promise<void> => {
    if (!supabaseUrl || !supabaseAnonKey) return;
    const jwt = getSupabaseJwt(req);
    if (!jwt) return;
    try {
      const uRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
        headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${jwt}` },
      });
      if (!uRes.ok) return;
      const u = (await uRes.json()) as { id?: string };
      if (!u?.id) return;
      const encrypted = `gd_enc_v1:${encryptText(apiKey, sealingSecret)}`;
      await fetchImpl(`${supabaseUrl}/rest/v1/user_garmlink_configs?on_conflict=user_id`, {
        method: 'POST',
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          user_id: u.id,
          api_key: encrypted,
          connected_at: new Date().toISOString(),
        }),
      });
    } catch (err) {
      logger.warn(
        `[Garmin Direct] Could not save key to Supabase: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const loadAccountKey = async (req: Request): Promise<string | null> => {
    if (!supabaseUrl || !supabaseAnonKey) return null;
    const jwt = getSupabaseJwt(req);
    if (!jwt) return null;
    try {
      const res = await fetchImpl(
        `${supabaseUrl}/rest/v1/user_garmlink_configs?select=api_key&limit=1`,
        { headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${jwt}` } }
      );
      if (!res.ok) return null;
      const rows = (await res.json()) as Array<{ api_key?: string | null }>;
      const stored = Array.isArray(rows) ? rows[0]?.api_key : null;
      if (!stored || !stored.startsWith('gd_enc_v1:')) return null;
      return decryptText(stored, sealingSecret);
    } catch {
      return null;
    }
  };

  const loadAccountGarmlinkToken = async (req: Request): Promise<SealedGarmlinkToken | null> => {
    if (!supabaseUrl || !supabaseAnonKey) return null;
    const jwt = getSupabaseJwt(req);
    if (!jwt) return null;
    try {
      const res = await fetchImpl(
        `${supabaseUrl}/rest/v1/user_garmlink_configs?select=access_token&limit=1`,
        { headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${jwt}` } }
      );
      if (!res.ok) return null;
      const rows = (await res.json()) as Array<{ access_token?: string | null }>;
      const stored = Array.isArray(rows) ? rows[0]?.access_token : null;
      return unsealGarmlinkBlob(stored, sealingSecret);
    } catch {
      return null;
    }
  };

  const resolveGarmlinkSession = async (req: Request): Promise<SealedGarmlinkToken | null> => {
    const cookies = parseCookies(req.header('cookie'));
    const fromCookie = unsealGarmlinkBlob(cookies[GARMLINK_SEALED_COOKIE_NAME], sealingSecret);
    if (fromCookie) return fromCookie;
    return await loadAccountGarmlinkToken(req);
  };

  const getValidGarmlinkAccessToken = async (sess: SealedGarmlinkToken): Promise<string | null> => {
    if (Date.now() < sess.expires_at - 60_000) return sess.access_token;
    if (!sess.refresh_token) return null;
    try {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: sess.refresh_token,
        resource: mcpUrl,
      });
      if (sess.client_id) body.set('client_id', sess.client_id);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8_000);
      try {
        const res = await fetchImpl(garmlinkTokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: body.toString(),
          signal: controller.signal,
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { access_token?: string };
        return typeof data.access_token === 'string' && data.access_token ? data.access_token : null;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return null;
    }
  };

  /**
   * Lightweight read-only Garmlink MCP supplement: NEVER triggers `garmlink_sync_refresh`
   * (zero impact on Garmlink's daily refresh quota), finishes in ~1-3s, and pulls only
   * Garmin's calculated metrics (Readiness, 4-Week Load Balance, Race Forecast, LTHR/Power Zones,
   * Gear, and Accepted PRs) to enrich a Garmin Direct sync.
   */
  const fetchGarmlinkHybridSupplement = async (
    sess: SealedGarmlinkToken,
    anchorDate: string
  ): Promise<GarmlinkHybridSupplement | null> => {
    const accessToken = await getValidGarmlinkAccessToken(sess);
    if (!accessToken) return null;

    let mcpSessionId: string | null = null;
    try {
      const opened = await openGarmlinkMcpSession(accessToken, {
        mcpUrl,
        fetchImpl,
        timeoutMs: 12_000,
        maxRetries: 0,
      });
      mcpSessionId = opened.mcpSessionId;
      const tools = opened.tools;
      if (tools.length === 0) return null;

      const exact = (suffix: string) => pickTool(tools, [new RegExp(`${suffix}$`)]);
      const specs: Array<[string, string | null, Record<string, unknown>]> = [
        ['readiness', exact('readiness_get')?.name ?? null, { limit: 7 }],
        ['training', exact('training_status_get')?.name ?? null, { limit: 3 }],
        ['racePred', exact('race_predictions_get')?.name ?? null, { limit: 3 }],
        ['lactate', exact('lactate_threshold_get')?.name ?? null, { limit: 3 }],
        ['zones', exact('zones_get')?.name ?? null, {}],
        ['gear', (exact('gear_list') ?? pickTool(tools, [/gear_list/, /\bgear\b/]))?.name ?? null, { limit: 25 }],
        ['prs', pickTool(tools, [/personal_record/, /records/, /\bprs\b/])?.name ?? null, { limit: 3 }],
        ['fitnessAge', exact('fitness_age_get')?.name ?? null, { limit: 3 }],
        ['intensity', exact('intensity_minutes_get')?.name ?? null, { limit: 7 }],
        ['respiration', exact('respiration_get')?.name ?? null, { limit: 7 }],
      ];

      const activeSpecs = specs.filter((s): s is [string, string, Record<string, unknown>] => Boolean(s[1]));
      const toolsCalled: string[] = [];
      const results: Record<string, unknown> = {};

      await Promise.allSettled(
        activeSpecs.map(async ([key, toolName, args], idx) => {
          const raw = await callGarmlinkMcpTool(
            accessToken,
            mcpSessionId,
            toolName,
            args,
            30 + idx,
            { mcpUrl, fetchImpl, timeoutMs: 12_000, maxRetries: 0 }
          );
          toolsCalled.push(toolName);
          results[key] = raw;
        })
      );

      const trainingHealth = results.training
        ? normalizeGarmlinkHealth({ trainingRaw: results.training }, [], anchorDate)
        : null;
      const { vo2max_running: _ignoredVo2, ...extras } = normalizeGarminExtras(
        {
          prRaw: results.prs,
          readinessRaw: results.readiness,
          racePredRaw: results.racePred,
          lactateRaw: results.lactate,
          zonesRaw: results.zones,
          fitnessAgeRaw: results.fitnessAge,
          intensityRaw: results.intensity,
          respirationRaw: results.respiration,
        },
        anchorDate
      );

      const healthPatch: Partial<HealthSnapshot> = {
        ...extras,
        ...(trainingHealth?.training_status_phrase ? { training_status_phrase: trainingHealth.training_status_phrase } : {}),
        ...(trainingHealth?.training_balance_feedback ? { training_balance_feedback: trainingHealth.training_balance_feedback } : {}),
        ...(trainingHealth?.load_aerobic_low != null ? { load_aerobic_low: trainingHealth.load_aerobic_low } : {}),
        ...(trainingHealth?.load_aerobic_low_min != null ? { load_aerobic_low_min: trainingHealth.load_aerobic_low_min } : {}),
        ...(trainingHealth?.load_aerobic_low_max != null ? { load_aerobic_low_max: trainingHealth.load_aerobic_low_max } : {}),
        ...(trainingHealth?.load_aerobic_high != null ? { load_aerobic_high: trainingHealth.load_aerobic_high } : {}),
        ...(trainingHealth?.load_aerobic_high_min != null ? { load_aerobic_high_min: trainingHealth.load_aerobic_high_min } : {}),
        ...(trainingHealth?.load_aerobic_high_max != null ? { load_aerobic_high_max: trainingHealth.load_aerobic_high_max } : {}),
        ...(trainingHealth?.load_anaerobic != null ? { load_anaerobic: trainingHealth.load_anaerobic } : {}),
        ...(trainingHealth?.load_anaerobic_min != null ? { load_anaerobic_min: trainingHealth.load_anaerobic_min } : {}),
        ...(trainingHealth?.load_anaerobic_max != null ? { load_anaerobic_max: trainingHealth.load_anaerobic_max } : {}),
        ...(trainingHealth?.acute_load != null ? { acute_load: trainingHealth.acute_load } : {}),
        ...(trainingHealth?.chronic_load != null ? { chronic_load: trainingHealth.chronic_load } : {}),
        ...(trainingHealth?.acwr_ratio != null ? { acwr_ratio: trainingHealth.acwr_ratio } : {}),
        ...(trainingHealth?.acwr_status ? { acwr_status: trainingHealth.acwr_status } : {}),
      };

      return {
        health_patch: healthPatch,
        gear: results.gear ? normalizeGarmlinkGear(results.gear) : [],
        prs: results.prs ? normalizeGarmlinkPrs(results.prs) : [],
        tools_called: toolsCalled,
      };
    } catch (err) {
      logger.warn(
        `[Garmin Hybrid] Non-fatal Garmlink supplement skipped: ${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    } finally {
      if (mcpSessionId) {
        await closeGarmlinkMcpSession(accessToken, mcpSessionId, { mcpUrl, fetchImpl }).catch(() => {});
      }
    }
  };

  const clearAccountKey = async (req: Request): Promise<void> => {
    if (!supabaseUrl || !supabaseAnonKey) return;
    const jwt = getSupabaseJwt(req);
    if (!jwt) return;
    try {
      await fetchImpl(`${supabaseUrl}/rest/v1/user_garmlink_configs?user_id=not.is.null`, {
        method: 'PATCH',
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ api_key: null }),
      });
    } catch {}
  };

  const resolveApiKey = async (req: Request, res?: Response): Promise<string | null> => {
    const cookies = parseCookies(req.header('cookie'));
    const sealed = cookies[GARMIN_DIRECT_COOKIE_NAME];
    if (sealed) {
      const dec = decryptText(sealed, sealingSecret);
      if (dec) return dec;
    }
    const fromAccount = await loadAccountKey(req);
    if (fromAccount) {
      if (res) setKeyCookie(req, res, fromAccount);
      return fromAccount;
    }
    const envKey = deps.envApiKey?.trim() || process.env.GARMIN_PERSONAL_API_KEY?.trim() || '';
    if (envKey && (!deps.isOwner || deps.isOwner(req))) {
      return envKey;
    }
    return null;
  };

  const clientOpts = (): Pick<GarminPersonalOptions, 'baseUrl' | 'tokenUrl' | 'fetchImpl'> => ({
    baseUrl: deps.baseUrl,
    tokenUrl: deps.tokenUrl,
    fetchImpl,
  });

  const router = express.Router();

  router.post('/api/garmin/connect', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOrigin(req, res)) return;
    const rawKey =
      req.body && typeof req.body === 'object' && typeof (req.body as Record<string, unknown>).api_key === 'string'
        ? String((req.body as Record<string, unknown>).api_key).trim()
        : '';
    if (!rawKey || rawKey.length < 12) {
      res.status(400).json({ error: 'Paste a valid Garmin Personal API key from Garmin Connect.' });
      return;
    }
    try {
      const token = await exchangePersonalApiKey(rawKey, { ...clientOpts(), forceRefresh: true });
      setKeyCookie(req, res, rawKey);
      await saveAccountKey(req, rawKey);
      const garmlinkSess = await resolveGarmlinkSession(req);
      res.json({
        connected: true,
        source: 'garmin_direct',
        hybrid_garmlink_linked: Boolean(garmlinkSess),
        token_expires_at: new Date(token.expiresAtMs).toISOString(),
      });
    } catch (err) {
      const status =
        err instanceof GarminPersonalAuthError
          ? err.status
          : err instanceof GarminPersonalApiError && err.status
            ? err.status === 500
              ? 502
              : err.status
            : 502;
      res.status(status).json({
        error: err instanceof Error ? err.message : 'Unable to verify Garmin Personal API key.',
      });
    }
  });

  router.get('/api/garmin/status', async (req: Request, res: Response) => {
    setNoStore(res);
    const [key, garmlinkSess] = await Promise.all([
      resolveApiKey(req, res),
      resolveGarmlinkSession(req),
    ]);
    const keyHash = key ? sha256Hex(key) : null;
    const cached = keyHash ? syncCache.get(keyHash) : undefined;
    res.json({
      connected: Boolean(key),
      has_key: Boolean(key),
      hybrid_garmlink_linked: Boolean(garmlinkSess),
      source: key ? 'garmin_direct' : 'none',
      cached_days: cached?.result.days_synced ?? 0,
      last_synced_at: cached?.result.synced_at ?? null,
    });
  });

  router.post('/api/garmin/disconnect', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOrigin(req, res)) return;
    const key = await resolveApiKey(req);
    if (key) {
      clearBearerTokenCache(key);
      const h = sha256Hex(key);
      syncCache.delete(h);
      supplementCache.delete(h);
      hrZonesCache.delete(h);
      for (const dk of detailCache.keys()) {
        if (dk.startsWith(`${h}:`)) detailCache.delete(dk);
      }
    }
    setKeyCookie(req, res, null);
    await clearAccountKey(req);
    res.json({ ok: true });
  });

  router.post('/api/garmin/sync', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOrigin(req, res)) return;
    const key = await resolveApiKey(req, res);
    if (!key) {
      res.status(401).json({
        error: 'Connect your Garmin Personal API key to sync directly with Garmin Connect.',
        session_expired: true,
      });
      return;
    }

    const keyHash = sha256Hex(key);
    const forceFullYear = Boolean(
      req.body && typeof req.body === 'object' && (req.body as Record<string, unknown>).full_year
    );
    const prev = syncCache.get(keyHash);
    const hasWarmYearCache = Boolean(
      prev && !forceFullYear && prev.result.days_synced >= 300 && Date.now() - prev.cachedAt < SYNC_CACHE_TTL_MS
    );
    const daysBack = hasWarmYearCache ? 14 : 365;

    try {
      const [fresh, garmlinkSess] = await Promise.all([
        syncGarminPersonalData(key, {
          ...clientOpts(),
          daysBack,
        }),
        resolveGarmlinkSession(req),
      ]);

      let finalResult =
        hasWarmYearCache && prev ? mergeSyncResults(prev.result, fresh) : fresh;

      // Hybrid Sync: when Garmlink is also linked, fill Garmin-exclusive calculated cards
      // (Training Readiness, 4-Week Load Focus, Watch Race Forecast, LTHR/Power Zones, Gear)
      const needsHybridFill = Boolean(
        garmlinkSess &&
          (!finalResult.health?.readiness ||
            !finalResult.health?.garmin_race_predictions ||
            finalResult.health?.lthr_bpm == null ||
            finalResult.health?.load_aerobic_low == null ||
            finalResult.gear.length === 0)
      );

      let hybridApplied = false;
      if (garmlinkSess && needsHybridFill) {
        const cachedSupp = supplementCache.get(keyHash);
        let supplement: GarmlinkHybridSupplement | null = null;
        if (cachedSupp && !forceFullYear && Date.now() - cachedSupp.cachedAt < SUPPLEMENT_CACHE_TTL_MS) {
          supplement = cachedSupp.supplement;
        } else {
          supplement = await fetchGarmlinkHybridSupplement(
            garmlinkSess,
            finalResult.health?.date ?? new Date().toISOString().slice(0, 10)
          );
          if (supplement) {
            supplementCache.set(keyHash, { supplement, cachedAt: Date.now() });
          }
        }
        if (supplement) {
          finalResult = mergeHybridSupplement(finalResult, supplement);
          hybridApplied = true;
        }
      }

      syncCache.set(keyHash, { result: finalResult, cachedAt: Date.now() });
      if (finalResult.hr_zone_floors) {
        hrZonesCache.set(keyHash, finalResult.hr_zone_floors);
      }

      // Clear stale per-activity detail cache on refresh
      for (const dk of detailCache.keys()) {
        if (dk.startsWith(`${keyHash}:`)) detailCache.delete(dk);
      }

      logger.log(
        `[Garmin Direct${hybridApplied ? '+Garmlink Hybrid' : ''}] Synced ${finalResult.activities.length} activities, ${finalResult.health_history.length} health days, ${finalResult.gear.length} gear (${daysBack}d fetch, ${finalResult.days_synced}d total).`
      );

      res.json({
        activities: finalResult.activities,
        prs: finalResult.prs,
        personal_records: finalResult.prs,
        gear: finalResult.gear,
        health: finalResult.health,
        health_history: finalResult.health_history,
        strength_activities: finalResult.strength_activities,
        strength_history: finalResult.strength_history,
        sync_source: 'garmin_direct',
        hybrid_garmlink_linked: Boolean(garmlinkSess),
        hybrid_enriched: hybridApplied,
        days_synced: finalResult.days_synced,
        tools_discovered: finalResult.endpoints_called,
        tools_called: finalResult.endpoints_called,
        warnings: finalResult.warnings,
        synced_at: finalResult.synced_at,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Garmin Connect direct sync failed';
      logger.warn(`[Garmin Direct] Sync error: ${msg}`);
      if (err instanceof GarminPersonalAuthError) {
        clearBearerTokenCache(key);
        setKeyCookie(req, res, null);
        res.status(401).json({ error: msg, session_expired: true });
        return;
      }
      res.status(502).json({ error: msg, retryable: true });
    }
  });

  router.get('/api/garmin/activity/:id/detail', async (req: Request, res: Response) => {
    setNoStore(res);
    const rawId = String(req.params.id ?? '').replace(/^garmin-/, '').trim();
    if (!rawId || !/^[A-Za-z0-9_-]+$/.test(rawId)) {
      res.status(400).json({ error: 'Invalid activity ID' });
      return;
    }

    const key = await resolveApiKey(req, res);
    if (!key) {
      res.status(401).json({ error: 'Connect your Garmin Personal API key to view run details.' });
      return;
    }

    const keyHash = sha256Hex(key);
    const cacheKey = `${keyHash}:${rawId}`;
    const cached = detailCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < DETAIL_CACHE_TTL_MS) {
      res.json({ ...cached.detail, cached: true });
      return;
    }

    try {
      const floors = hrZonesCache.get(keyHash) ?? null;
      const detail = await fetchGarminPersonalActivityDetail(key, rawId, floors, clientOpts());
      if (detailCache.size >= 100) {
        const oldest = detailCache.keys().next().value;
        if (oldest) detailCache.delete(oldest);
      }
      detailCache.set(cacheKey, { detail, cachedAt: Date.now() });
      res.json({ ...detail, cached: false });
    } catch (err) {
      if (err instanceof GarminPersonalAuthError) {
        res.status(401).json({ error: err.message, session_expired: true });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to load activity details from Garmin Connect.',
      });
    }
  });

  return { router };
}
