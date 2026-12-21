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
import { resolveAllowedOrigin, type ResolveOriginOptions } from './garmlinkClient';
import type { NormalizedActivityDetail } from './watchData';

export const GARMIN_DIRECT_COOKIE_NAME = 'racekit_garmin_key_sealed';
const KEY_COOKIE_MAX_AGE_S = 365 * 86400;
const DETAIL_CACHE_TTL_MS = 30 * 60 * 1000;
const SYNC_CACHE_TTL_MS = 12 * 3600 * 1000;

export interface GarminPersonalRouterDeps {
  baseUrl?: string;
  tokenUrl?: string;
  encryptionSecret?: string;
  envApiKey?: string;
  originOptions?: ResolveOriginOptions;
  isOwner?: (req: Request) => boolean;
  fetchImpl?: typeof fetch;
  logger?: Pick<Console, 'log' | 'warn'>;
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
    const rawJson = blob.startsWith('gd_enc_v1:')
      ? Buffer.from(blob.slice('gd_enc_v1:'.length), 'base64url').toString('utf8')
      : Buffer.from(blob, 'base64url').toString('utf8');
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

  const prMap = new Map(older.prs.map((p) => [p.id, p]));
  for (const p of newer.prs) {
    const prev = prMap.get(p.id);
    if (!prev || p.time_s < prev.time_s) prMap.set(p.id, p);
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

  const mergedHealth = newer.health
    ? {
        ...newer.health,
        ...(vo2max_history.length > 0 ? { vo2max_history } : {}),
      }
    : older.health;

  return {
    ...newer,
    activities,
    prs,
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
      logger.warn(`[Garmin Direct] Could not save key to Supabase: ${err instanceof Error ? err.message : String(err)}`);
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
      res.json({
        connected: true,
        source: 'garmin_direct',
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
    const key = await resolveApiKey(req, res);
    const keyHash = key ? sha256Hex(key) : null;
    const cached = keyHash ? syncCache.get(keyHash) : undefined;
    res.json({
      connected: Boolean(key),
      has_key: Boolean(key),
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
      const fresh = await syncGarminPersonalData(key, {
        ...clientOpts(),
        daysBack,
      });
      const finalResult =
        hasWarmYearCache && prev ? mergeSyncResults(prev.result, fresh) : fresh;

      syncCache.set(keyHash, { result: finalResult, cachedAt: Date.now() });
      if (finalResult.hr_zone_floors) {
        hrZonesCache.set(keyHash, finalResult.hr_zone_floors);
      }

      // Clear stale per-activity detail cache on refresh
      for (const dk of detailCache.keys()) {
        if (dk.startsWith(`${keyHash}:`)) detailCache.delete(dk);
      }

      logger.log(
        `[Garmin Direct] Synced ${finalResult.activities.length} activities, ${finalResult.health_history.length} health days (${daysBack}d fetch, ${finalResult.days_synced}d total).`
      );

      res.json({
        activities: finalResult.activities,
        prs: finalResult.prs,
        personal_records: finalResult.prs,
        gear: [],
        health: finalResult.health,
        health_history: finalResult.health_history,
        strength_activities: finalResult.strength_activities,
        strength_history: finalResult.strength_history,
        sync_source: 'garmin_direct',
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
