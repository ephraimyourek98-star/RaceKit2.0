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
  runWithConcurrency,
  type ResolveOriginOptions,
} from './garmlinkClient';
import { GARMLINK_AUTH_BASE, GARMLINK_SEALED_COOKIE_NAME } from './garmlinkRouter';
import {
  buildVo2MaxHistory,
  normalizeGarminExtras,
  normalizeGarmlinkGear,
  normalizeGarmlinkHealth,
  normalizeGarmlinkPrs,
  type GarmlinkGearItem,
  type NormalizedActivityDetail,
  type Vo2MaxReading,
} from './watchData';
import type { Effort, HealthSnapshot } from './types';

export const GARMIN_DIRECT_COOKIE_NAME = 'racekit_garmin_key_sealed';
const KEY_COOKIE_MAX_AGE_S = 365 * 86400;
const DETAIL_CACHE_TTL_MS = 30 * 60 * 1000;
const SYNC_CACHE_TTL_MS = 12 * 3600 * 1000;
const SUPPLEMENT_CACHE_TTL_MS = 30 * 60 * 1000;

export type ApiKeySource = 'cookie' | 'supabase' | 'env' | 'none';

export interface GarminPersonalRouterDeps {
  baseUrl?: string;
  tokenUrl?: string;
  mcpUrl?: string;
  garmlinkTokenUrl?: string;
  encryptionSecret?: string;
  /** Additional fallback secrets to try when decrypting cookies/DB rows sealed before a secret change. */
  fallbackSecrets?: string[];
  envApiKey?: string;
  ownerEmail?: string;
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
  health_patch: Partial<HealthSnapshot> & {
    vo2max_display?: number | null;
    vo2max_precise?: number | null;
    vo2max_date?: string | null;
    vo2max_history?: Vo2MaxReading[];
  };
  vo2max_history?: Vo2MaxReading[];
  gear: GarmlinkGearItem[];
  prs: Effort[];
  tools_called: string[];
  error?: string | null;
}

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val, 'utf8').digest('hex');
}

function deriveKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret, 'utf8').digest();
}

function encryptRawJson(plaintext: string, secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: enc.toString('base64'),
  });
}

function encryptText(plaintext: string, secret: string): string {
  return Buffer.from(encryptRawJson(plaintext, secret), 'utf8').toString('base64url');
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

function decryptWithKeyRing(
  blob: string | null | undefined,
  secrets: string[]
): { plaintext: string; usedFallback: boolean } | null {
  if (!blob) return null;
  for (let i = 0; i < secrets.length; i++) {
    const plain = decryptText(blob, secrets[i]);
    if (plain !== null) {
      return { plaintext: plain, usedFallback: i > 0 };
    }
  }
  return null;
}

function unsealGarmlinkBlob(
  blob: string | null | undefined,
  secrets: string[]
): SealedGarmlinkToken | null {
  const dec = decryptWithKeyRing(blob, secrets);
  if (!dec) return null;
  try {
    const parsed = JSON.parse(dec.plaintext) as {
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

const HYBRID_SUPPLEMENT_HEALTH_KEYS: Array<string> = [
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
  'vo2max',
  'vo2max_display',
  'vo2max_precise',
  'vo2max_date',
];

function mergeVo2HistoryLists(a: Vo2MaxReading[], b: Vo2MaxReading[]): Vo2MaxReading[] {
  const byDate = new Map<string, Vo2MaxReading>();
  for (const r of [...a, ...b]) {
    if (!r.date) continue;
    const prev = byDate.get(r.date);
    if (!prev || (prev.precise == null && r.precise != null)) {
      byDate.set(r.date, r);
    }
  }
  return [...byDate.values()].sort((x, y) => (y.date ?? '').localeCompare(x.date ?? ''));
}

/**
 * Merge Garmin-exclusive calculated metrics from Garmlink (Readiness, 4-Week Load Focus,
 * Watch Race Forecast, Lactate Threshold/Power Zones, Gear, Accepted PRs, VO2max history)
 * into a live Garmin Direct sync result while keeping Garmin Direct's 365-day activities,
 * sleep, HRV, and daily vitals authoritative.
 */
export function mergeHybridSupplement(
  direct: GarminPersonalSyncResult,
  supplement: GarmlinkHybridSupplement | null
): GarminPersonalSyncResult {
  if (!supplement) return direct;

  const mergedVo2History = mergeVo2HistoryLists(
    direct.vo2max_history ?? [],
    supplement.vo2max_history ?? supplement.health_patch.vo2max_history ?? []
  );

  let mergedHealth = direct.health;
  if (mergedHealth && (Object.keys(supplement.health_patch).length > 0 || mergedVo2History.length > 0)) {
    const next: Record<string, unknown> = { ...mergedHealth };
    const patchRec = supplement.health_patch as Record<string, unknown>;
    for (const key of HYBRID_SUPPLEMENT_HEALTH_KEYS) {
      const val = patchRec[key];
      if (val === null || val === undefined) continue;
      if (Array.isArray(val) && val.length === 0) continue;
      if (next[key] == null || (Array.isArray(next[key]) && (next[key] as unknown[]).length === 0)) {
        next[key] = val;
      }
    }
    if (mergedVo2History.length > 0) {
      next.vo2max_history = mergedVo2History;
      if (next.vo2max == null) next.vo2max = mergedVo2History[0].precise ?? mergedVo2History[0].value;
      if (next.vo2max_display == null) next.vo2max_display = mergedVo2History[0].value;
      if (next.vo2max_precise == null && mergedVo2History[0].precise != null) {
        next.vo2max_precise = mergedVo2History[0].precise;
      }
    }
    mergedHealth = next as unknown as HealthSnapshot;
  }

  const gear = direct.gear.length > 0 ? direct.gear : supplement.gear;

  // Authoritative Garmin ACCEPTED PRs from Garmlink take priority over raw derived splits
  const prByDist = new Map<string, Effort>();
  for (const p of supplement.prs) {
    if (!Number.isFinite(p.time_s) || p.time_s <= 0) continue;
    const key = String(Math.round(p.distance_m));
    const prev = prByDist.get(key);
    if (!prev || p.time_s < prev.time_s) {
      prByDist.set(key, { ...p, source: 'garmlink_pr' });
    }
  }
  for (const p of direct.prs) {
    if (!Number.isFinite(p.time_s) || p.time_s <= 0) continue;
    const key = String(Math.round(p.distance_m));
    if (!prByDist.has(key)) {
      prByDist.set(key, { ...p, source: 'garmlink_pr' });
    }
  }
  const prs = [...prByDist.values()].sort((a, b) => a.distance_m - b.distance_m);

  return {
    ...direct,
    health: mergedHealth,
    vo2max_history: mergedVo2History,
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

  const vo2max_history = mergeVo2HistoryLists(older.vo2max_history, newer.vo2max_history);

  const strMap = new Map(older.strength_activities.map((s) => [s.activity_id, s]));
  for (const s of newer.strength_activities) strMap.set(s.activity_id, s);
  const strength_activities = [...strMap.values()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 10);

  let mergedHealth = newer.health;
  if (mergedHealth && older.health) {
    const next: Record<string, unknown> = { ...mergedHealth };
    const oldRec = older.health as unknown as Record<string, unknown>;
    for (const key of HYBRID_SUPPLEMENT_HEALTH_KEYS) {
      const oldVal = oldRec[key];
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

  // Key ring: encrypt with primary secret; decrypt trying every candidate secret so adding
  // GARMLINK_SESSION_SECRET or rotating GROQ_API_KEY / GEMINI_API_KEY never invalidates saved keys.
  const secretKeyRing = Array.from(
    new Set(
      [
        deps.encryptionSecret?.trim(),
        process.env.GARMLINK_SESSION_SECRET?.trim(),
        process.env.GROQ_API_KEY?.trim(),
        process.env.GEMINI_API_KEY?.trim(),
        ...(deps.fallbackSecrets ?? []).map((s) => s?.trim()),
        'racekit-local-garmin-personal-secret',
      ].filter((s): s is string => Boolean(s))
    )
  );
  const sealingSecret = secretKeyRing[0];

  const ownerEmail = (deps.ownerEmail ?? process.env.OWNER_EMAIL ?? '').trim().toLowerCase();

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
  const supabaseBackfilledKeys = new Set<string>();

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

  const fetchSupabaseUser = async (jwt: string): Promise<{ id: string; email?: string } | null> => {
    if (!supabaseUrl || !supabaseAnonKey) return null;
    try {
      const uRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
        headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${jwt}` },
      });
      if (!uRes.ok) return null;
      const u = (await uRes.json()) as { id?: string; email?: string };
      if (!u?.id) return null;
      return { id: u.id, email: typeof u.email === 'string' ? u.email : undefined };
    } catch {
      return null;
    }
  };

  const persistRefreshedGarmlinkToken = async (
    req: Request,
    res: Response,
    sess: SealedGarmlinkToken
  ): Promise<void> => {
    const compact = JSON.stringify({
      a: sess.access_token,
      r: sess.refresh_token ?? null,
      e: sess.expires_at,
      c: sess.client_id ?? null,
    });
    const isHttps = isRequestHttps(req, originOpts.envAppUrl ?? originOpts.renderExternalUrl);
    const sameSite = isHttps ? 'SameSite=Lax; Secure' : 'SameSite=Lax';
    const cookieSealed = encryptText(compact, sealingSecret);
    if (cookieSealed.length <= 3800) {
      appendSetCookie(
        res,
        `${GARMLINK_SEALED_COOKIE_NAME}=${encodeURIComponent(cookieSealed)}; Path=/; HttpOnly; Max-Age=${30 * 86400}; ${sameSite}`
      );
    }

    const jwt = getSupabaseJwt(req);
    if (!jwt) return;
    const user = await fetchSupabaseUser(jwt);
    if (!user) return;
    try {
      const encrypted = `rk_enc_v1:${encryptRawJson(compact, sealingSecret)}`;
      await fetchImpl(`${supabaseUrl}/rest/v1/user_garmlink_configs?on_conflict=user_id`, {
        method: 'POST',
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          user_id: user.id,
          access_token: encrypted,
          connected_at: new Date().toISOString(),
        }),
      });
    } catch {
      // non-fatal
    }
  };

  const saveAccountKey = async (
    req: Request,
    apiKey: string
  ): Promise<{ saved: boolean; reason?: string }> => {
    if (!supabaseUrl || !supabaseAnonKey) {
      return { saved: false, reason: 'Supabase not configured on server' };
    }
    const jwt = getSupabaseJwt(req);
    if (!jwt) {
      return { saved: false, reason: 'Not signed into Supabase account' };
    }
    try {
      const user = await fetchSupabaseUser(jwt);
      if (!user) return { saved: false, reason: 'Supabase session expired or invalid' };

      const encrypted = `gd_enc_v1:${encryptText(apiKey, sealingSecret)}`;
      const upsertRes = await fetchImpl(
        `${supabaseUrl}/rest/v1/user_garmlink_configs?on_conflict=user_id`,
        {
          method: 'POST',
          headers: {
            apikey: supabaseAnonKey,
            Authorization: `Bearer ${jwt}`,
            'Content-Type': 'application/json',
            Prefer: 'resolution=merge-duplicates,return=minimal',
          },
          body: JSON.stringify({
            user_id: user.id,
            api_key: encrypted,
            connected_at: new Date().toISOString(),
          }),
        }
      );
      if (!upsertRes.ok) {
        const errBody = await upsertRes.text().catch(() => '');
        const reason = `Supabase HTTP ${upsertRes.status}${errBody ? `: ${errBody.slice(0, 120)}` : ''}`;
        logger.warn(`[Garmin Direct] Could not save key to Supabase: ${reason}`);
        return { saved: false, reason };
      }
      supabaseBackfilledKeys.add(`${user.id}:${sha256Hex(apiKey)}`);
      return { saved: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`[Garmin Direct] Could not save key to Supabase: ${msg}`);
      return { saved: false, reason: msg };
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
      const dec = decryptWithKeyRing(stored, secretKeyRing);
      if (!dec) return null;
      if (dec.usedFallback) {
        // Re-encrypt in Supabase with the current primary secret
        void saveAccountKey(req, dec.plaintext);
      }
      return dec.plaintext;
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
      return unsealGarmlinkBlob(stored, secretKeyRing);
    } catch {
      return null;
    }
  };

  const resolveGarmlinkSession = async (req: Request): Promise<SealedGarmlinkToken | null> => {
    const cookies = parseCookies(req.header('cookie'));
    const fromCookie = unsealGarmlinkBlob(cookies[GARMLINK_SEALED_COOKIE_NAME], secretKeyRing);
    if (fromCookie) return fromCookie;
    return await loadAccountGarmlinkToken(req);
  };

  const getValidGarmlinkAccessToken = async (
    req: Request,
    res: Response,
    sess: SealedGarmlinkToken
  ): Promise<{ accessToken: string | null; error?: string }> => {
    if (Date.now() < sess.expires_at - 60_000) {
      return { accessToken: sess.access_token };
    }
    if (!sess.refresh_token) {
      return { accessToken: null, error: 'Garmlink OAuth token expired (no refresh token). Reconnect Garmlink Companion.' };
    }
    try {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: sess.refresh_token,
        resource: mcpUrl,
      });
      if (sess.client_id) body.set('client_id', sess.client_id);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12_000);
      try {
        const tokenRes = await fetchImpl(garmlinkTokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: body.toString(),
          signal: controller.signal,
        });
        if (!tokenRes.ok) {
          return {
            accessToken: null,
            error: `Garmlink token refresh failed (HTTP ${tokenRes.status}). Reconnect Garmlink Companion.`,
          };
        }
        const data = (await tokenRes.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number | string;
        };
        if (typeof data.access_token !== 'string' || !data.access_token) {
          return { accessToken: null, error: 'Garmlink token refresh returned no access token.' };
        }
        const ttl = Number(data.expires_in);
        const updated: SealedGarmlinkToken = {
          access_token: data.access_token,
          refresh_token: typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : sess.refresh_token,
          expires_at: Date.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 3600) * 1000,
          client_id: sess.client_id,
        };
        await persistRefreshedGarmlinkToken(req, res, updated);
        return { accessToken: updated.access_token };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        accessToken: null,
        error: err instanceof Error ? err.message : 'Garmlink token refresh failed',
      };
    }
  };

  /**
   * Cold-safe read-only Garmlink MCP supplement: NEVER triggers `garmlink_sync_refresh`
   * (zero impact on Garmlink's daily refresh quota). Warms up with ONE tool call using a
   * 45s timeout (Garmlink pauses ~25-40s on its first read after a 30 min gap), then pulls
   * Readiness, 4-Week Load Balance, Race Forecast, LTHR/Power Zones, VO2max history, Gear,
   * and Accepted PRs in parallel to enrich a Garmin Direct sync.
   */
  const fetchGarmlinkHybridSupplement = async (
    req: Request,
    res: Response,
    sess: SealedGarmlinkToken,
    anchorDate: string
  ): Promise<GarmlinkHybridSupplement> => {
    const tokenResult = await getValidGarmlinkAccessToken(req, res, sess);
    if (!tokenResult.accessToken) {
      return {
        health_patch: {},
        vo2max_history: [],
        gear: [],
        prs: [],
        tools_called: [],
        error: tokenResult.error ?? 'Garmlink session unavailable',
      };
    }
    const accessToken = tokenResult.accessToken;

    let mcpSessionId: string | null = null;
    try {
      const opened = await openGarmlinkMcpSession(accessToken, {
        mcpUrl,
        fetchImpl,
        timeoutMs: 25_000,
        maxRetries: 1,
      });
      mcpSessionId = opened.mcpSessionId;
      const tools = opened.tools;
      if (tools.length === 0) {
        return {
          health_patch: {},
          vo2max_history: [],
          gear: [],
          prs: [],
          tools_called: [],
          error: 'Garmlink MCP returned 0 tools',
        };
      }

      const exact = (suffix: string) => pickTool(tools, [new RegExp(`${suffix}$`)]);
      const specs: Array<[string, string | null, Record<string, unknown>]> = [
        ['training', exact('training_status_get')?.name ?? null, { limit: 3 }],
        ['readiness', exact('readiness_get')?.name ?? null, { limit: 7 }],
        ['racePred', exact('race_predictions_get')?.name ?? null, { limit: 3 }],
        ['lactate', exact('lactate_threshold_get')?.name ?? null, { limit: 3 }],
        ['zones', exact('zones_get')?.name ?? null, {}],
        ['gear', (exact('gear_list') ?? pickTool(tools, [/gear_list/, /\bgear\b/]))?.name ?? null, { limit: 25 }],
        ['prs', pickTool(tools, [/personal_record/, /records/, /\bprs\b/])?.name ?? null, { limit: 3 }],
        ['vo2max', exact('vo2max_history')?.name ?? null, { limit: 30 }],
        ['fitnessAge', exact('fitness_age_get')?.name ?? null, { limit: 3 }],
        ['intensity', exact('intensity_minutes_get')?.name ?? null, { limit: 7 }],
        ['respiration', exact('respiration_get')?.name ?? null, { limit: 7 }],
      ];

      const activeSpecs = specs.filter((s): s is [string, string, Record<string, unknown>] => Boolean(s[1]));
      const toolsCalled: string[] = [];
      const results: Record<string, unknown> = {};

      // Phase 1: Warm up with ONE call (45s timeout) so a cold Garmlink refresh doesn't time out all tools
      const [firstSpec, ...restSpecs] = activeSpecs;
      if (firstSpec) {
        try {
          const raw = await callGarmlinkMcpTool(
            accessToken,
            mcpSessionId,
            firstSpec[1],
            firstSpec[2],
            30,
            { mcpUrl, fetchImpl, timeoutMs: 45_000, maxRetries: 0 }
          );
          toolsCalled.push(firstSpec[1]);
          results[firstSpec[0]] = raw;
        } catch (err) {
          logger.warn(
            `[Garmin Hybrid] Warmup tool ${firstSpec[1]} failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      // Phase 2: Fetch remaining supplement endpoints with bounded concurrency (4) and 20s timeout
      if (restSpecs.length > 0) {
        await runWithConcurrency(
          restSpecs.map(([key, toolName, args], idx) => async () => {
            try {
              const raw = await callGarmlinkMcpTool(
                accessToken,
                mcpSessionId,
                toolName,
                args,
                31 + idx,
                { mcpUrl, fetchImpl, timeoutMs: 20_000, maxRetries: 1 }
              );
              toolsCalled.push(toolName);
              results[key] = raw;
            } catch (err) {
              logger.warn(
                `[Garmin Hybrid] Tool ${toolName} skipped: ${err instanceof Error ? err.message : String(err)}`
              );
            }
          }),
          4
        );
      }

      const trainingHealth = results.training
        ? normalizeGarmlinkHealth({ trainingRaw: results.training }, [], anchorDate)
        : null;
      const { vo2max_running, ...extras } = normalizeGarminExtras(
        {
          prRaw: results.prs,
          readinessRaw: results.readiness,
          racePredRaw: results.racePred,
          lactateRaw: results.lactate,
          zonesRaw: results.zones,
          vo2maxRaw: results.vo2max,
          trainingRaw: results.training,
          fitnessAgeRaw: results.fitnessAge,
          intensityRaw: results.intensity,
          respirationRaw: results.respiration,
        },
        anchorDate
      );

      const vo2History = buildVo2MaxHistory({
        trainingRaw: results.training,
        vo2maxRaw: results.vo2max,
      });

      const healthPatch: GarmlinkHybridSupplement['health_patch'] = {
        ...extras,
        ...(vo2max_running != null ? { vo2max: vo2max_running } : {}),
        ...(vo2History.length > 0 ? { vo2max_history: vo2History } : {}),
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
        vo2max_history: vo2History,
        gear: results.gear ? normalizeGarmlinkGear(results.gear) : [],
        prs: results.prs ? normalizeGarmlinkPrs(results.prs) : [],
        tools_called: toolsCalled,
        error: toolsCalled.length === 0 ? 'All Garmlink hybrid supplement calls timed out or failed.' : null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`[Garmin Hybrid] Non-fatal Garmlink supplement skipped: ${msg}`);
      return {
        health_patch: {},
        vo2max_history: [],
        gear: [],
        prs: [],
        tools_called: [],
        error: msg,
      };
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

  const resolveApiKey = async (
    req: Request,
    res?: Response
  ): Promise<{ key: string; source: Exclude<ApiKeySource, 'none'> } | null> => {
    // 1. Sealed HttpOnly browser cookie (supports key-ring decryption across secret rotations)
    const cookies = parseCookies(req.header('cookie'));
    const sealed = cookies[GARMIN_DIRECT_COOKIE_NAME];
    if (sealed) {
      const dec = decryptWithKeyRing(sealed, secretKeyRing);
      if (dec) {
        if (dec.usedFallback && res) {
          setKeyCookie(req, res, dec.plaintext);
        }
        // Auto-backfill cookie key into Supabase if the user signed in after connecting Garmin Direct
        const jwt = getSupabaseJwt(req);
        if (jwt && supabaseUrl && supabaseAnonKey) {
          const backfillMarker = `${sha256Hex(jwt)}:${sha256Hex(dec.plaintext)}`;
          if (!supabaseBackfilledKeys.has(backfillMarker)) {
            supabaseBackfilledKeys.add(backfillMarker);
            void saveAccountKey(req, dec.plaintext);
          }
        }
        return { key: dec.plaintext, source: 'cookie' };
      }
    }

    // 2. Supabase account-linked encrypted key (works across all devices/browsers & deploys)
    const fromAccount = await loadAccountKey(req);
    if (fromAccount) {
      if (res) setKeyCookie(req, res, fromAccount);
      return { key: fromAccount, source: 'supabase' };
    }

    // 3. Server environment variable (GARMIN_PERSONAL_API_KEY) — permanent across deploys & browsers.
    // Because the owner passcode UI was removed, allow envKey whenever explicitly configured unless
    // OWNER_EMAIL is set and a different Supabase user is signed in.
    const envKey = deps.envApiKey?.trim() || process.env.GARMIN_PERSONAL_API_KEY?.trim() || '';
    if (envKey) {
      let envAllowed = true;
      if (ownerEmail) {
        const jwt = getSupabaseJwt(req);
        if (jwt) {
          const user = await fetchSupabaseUser(jwt);
          if (user?.email && user.email.toLowerCase() !== ownerEmail) {
            envAllowed = false;
          }
        }
      }
      if (envAllowed || (deps.isOwner && deps.isOwner(req))) {
        return { key: envKey, source: 'env' };
      }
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
      const sbSave = await saveAccountKey(req, rawKey);
      const garmlinkSess = await resolveGarmlinkSession(req);
      const envConfigured = Boolean(
        deps.envApiKey?.trim() || process.env.GARMIN_PERSONAL_API_KEY?.trim()
      );
      res.json({
        connected: true,
        source: 'garmin_direct',
        sealed_key: `gd_enc_v1:${encryptText(rawKey, sealingSecret)}`,
        key_source: sbSave.saved ? 'supabase' : 'cookie',
        saved_to_supabase: sbSave.saved,
        supabase_save_note: sbSave.reason ?? null,
        env_configured: envConfigured,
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

  router.post('/api/garmin/restore', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOrigin(req, res)) return;
    const sealedKey =
      req.body &&
      typeof req.body === 'object' &&
      typeof (req.body as Record<string, unknown>).sealed_key === 'string'
        ? ((req.body as Record<string, unknown>).sealed_key as string).trim()
        : '';
    if (!sealedKey) {
      res.status(400).json({ error: 'Missing sealed_key.' });
      return;
    }
    const dec = decryptWithKeyRing(sealedKey, secretKeyRing);
    if (!dec) {
      res.status(400).json({
        error: 'Saved Garmin key could not be decrypted. Please reconnect your Garmin key.',
      });
      return;
    }
    setKeyCookie(req, res, dec.plaintext);
    res.json({
      connected: true,
      source: 'garmin_direct',
      resealed_key: dec.usedFallback
        ? `gd_enc_v1:${encryptText(dec.plaintext, sealingSecret)}`
        : null,
    });
  });

  router.post('/api/garmin/seal', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOrigin(req, res)) return;
    const resolved = await resolveApiKey(req, res);
    if (!resolved || resolved.source !== 'cookie') {
      res.json({ sealed_key: null });
      return;
    }
    res.json({
      sealed_key: `gd_enc_v1:${encryptText(resolved.key, sealingSecret)}`,
    });
  });

  router.get('/api/garmin/status', async (req: Request, res: Response) => {
    setNoStore(res);
    const [resolved, garmlinkSess] = await Promise.all([
      resolveApiKey(req, res),
      resolveGarmlinkSession(req),
    ]);
    const keyHash = resolved ? sha256Hex(resolved.key) : null;
    const cached = keyHash ? syncCache.get(keyHash) : undefined;
    const envConfigured = Boolean(
      deps.envApiKey?.trim() || process.env.GARMIN_PERSONAL_API_KEY?.trim()
    );
    res.json({
      connected: Boolean(resolved),
      has_key: Boolean(resolved),
      key_source: resolved?.source ?? 'none',
      env_configured: envConfigured,
      hybrid_garmlink_linked: Boolean(garmlinkSess),
      source: resolved ? 'garmin_direct' : 'none',
      cached_days: cached?.result.days_synced ?? 0,
      last_synced_at: cached?.result.synced_at ?? null,
    });
  });

  router.post('/api/garmin/disconnect', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOrigin(req, res)) return;
    const resolved = await resolveApiKey(req);
    if (resolved) {
      clearBearerTokenCache(resolved.key);
      const h = sha256Hex(resolved.key);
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
    const resolved = await resolveApiKey(req, res);
    if (!resolved) {
      res.status(401).json({
        error: 'Connect your Garmin Personal API key to sync directly with Garmin Connect.',
        session_expired: true,
      });
      return;
    }

    const key = resolved.key;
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
      // (Training Readiness, 4-Week Load Focus, Watch Race Forecast, LTHR/Power Zones, Gear, Accepted PRs)
      const needsHybridFill = Boolean(
        garmlinkSess &&
          (!finalResult.health?.readiness ||
            !finalResult.health?.garmin_race_predictions ||
            finalResult.health?.lthr_bpm == null ||
            finalResult.health?.load_aerobic_low == null ||
            finalResult.gear.length === 0 ||
            finalResult.vo2max_history.length < 3)
      );

      let hybridApplied = false;
      let hybridError: string | null = null;
      let hybridToolsCalled: string[] = [];

      if (garmlinkSess && needsHybridFill) {
        const cachedSupp = supplementCache.get(keyHash);
        let supplement: GarmlinkHybridSupplement | null = null;
        if (
          cachedSupp &&
          !forceFullYear &&
          cachedSupp.supplement.tools_called.length > 0 &&
          Date.now() - cachedSupp.cachedAt < SUPPLEMENT_CACHE_TTL_MS
        ) {
          supplement = cachedSupp.supplement;
        } else {
          supplement = await fetchGarmlinkHybridSupplement(
            req,
            res,
            garmlinkSess,
            finalResult.health?.date ?? new Date().toISOString().slice(0, 10)
          );
          if (supplement.tools_called.length > 0) {
            supplementCache.set(keyHash, { supplement, cachedAt: Date.now() });
          }
        }
        hybridError = supplement.error ?? null;
        hybridToolsCalled = supplement.tools_called;
        if (supplement.tools_called.length > 0) {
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
        `[Garmin Direct${hybridApplied ? '+Garmlink Hybrid' : ''}] Synced ${finalResult.activities.length} activities, ${finalResult.health_history.length} health days, ${finalResult.gear.length} gear, ${finalResult.prs.length} PRs (${daysBack}d fetch, ${finalResult.days_synced}d total, key=${resolved.source}${hybridError ? `, hybrid note: ${hybridError}` : ''}).`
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
        key_source: resolved.source,
        hybrid_garmlink_linked: Boolean(garmlinkSess),
        hybrid_enriched: hybridApplied,
        hybrid_tools_called: hybridToolsCalled,
        hybrid_error: hybridError,
        days_synced: finalResult.days_synced,
        tools_discovered: finalResult.endpoints_called,
        tools_called: finalResult.endpoints_called,
        warnings: finalResult.warnings,
        synced_at: finalResult.synced_at,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Garmin Connect direct sync failed';
      logger.warn(`[Garmin Direct] Sync error: ${msg}`);
      // ONLY clear the saved cookie if Garmin's token-exchange endpoint itself explicitly revoked the key.
      // Never wipe a valid key because of a transient/scoped error on an individual endpoint!
      if (err instanceof GarminPersonalAuthError && err.keyRevoked) {
        clearBearerTokenCache(key);
        if (resolved.source !== 'env') {
          setKeyCookie(req, res, null);
        }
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

    const resolved = await resolveApiKey(req, res);
    if (!resolved) {
      res.status(401).json({ error: 'Connect your Garmin Personal API key to view run details.' });
      return;
    }

    const key = resolved.key;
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
      const hasRichDetail =
        detail.splits.length > 0 || (detail.routeTrack?.length ?? 0) >= 2 || detail.timeseries.length > 0;
      if (hasRichDetail) {
        if (detailCache.size >= 100) {
          const oldest = detailCache.keys().next().value;
          if (oldest) detailCache.delete(oldest);
        }
        detailCache.set(cacheKey, { detail, cachedAt: Date.now() });
      }
      res.json({ ...detail, cached: false });
    } catch (err) {
      if (err instanceof GarminPersonalAuthError && err.keyRevoked) {
        if (resolved.source !== 'env') setKeyCookie(req, res, null);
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
