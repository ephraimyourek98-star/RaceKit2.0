import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import express, { type Request, type Response, type Router } from 'express';
import {
  DEFAULT_GARMLINK_MCP_URL,
  GarmlinkAuthError,
  GarmlinkRpcError,
  callGarmlinkMcpTool,
  closeGarmlinkMcpSession,
  fetchGarmlinkRefreshStatus,
  openGarmlinkMcpSession,
  resolveAllowedOrigin,
  syncGarmlinkLiveData,
  type McpToolDescriptor,
  type ResolveOriginOptions,
  type SyncGarmlinkOptions,
} from './garmlinkClient';
import {
  extractGpxDownloadUrl,
  normalizeGarmlinkActivityDetail,
  parseGarmlinkExerciseSets,
  parseGpxRouteTrack,
  summarizeStrengthHistory,
  type NormalizedActivityDetail,
  type StrengthActivitySummary,
} from './watchData';
import { refineActivityDetailIntervals } from './intervalDetection';

export const GARMLINK_AUTH_BASE = 'https://api.garmlink.ai/api/auth/oauth2';
export const GARMLINK_COOKIE_NAME = 'racekit_garmlink_sid';
export const GARMLINK_SEALED_COOKIE_NAME = 'racekit_garmlink_sealed';
export const GARMLINK_OAUTH_STATE_COOKIE = 'racekit_garmlink_oauth_state';
export const SESSION_TTL_MS = 30 * 86400 * 1000; // 30 days (aligned with cookie Max-Age)
export const SESSION_MAX_AGE_S = Math.floor(SESSION_TTL_MS / 1000);
const PENDING_STATE_TTL_MS = 15 * 60 * 1000;
const COMPLETED_FLOW_TTL_MS = 3 * 60 * 1000;
const MAX_SESSIONS = 500;
const MAX_PENDING_STATES = 200;
const MAX_COMPLETED_FLOWS = 200;
const MAX_REGISTERED_CLIENTS = 50;

export interface GarmlinkSession {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  client_id?: string;
  tools_discovered: McpToolDescriptor[];
  created_at: number;
}

interface RegisteredOAuthClient {
  client_id: string;
  redirect_uri: string;
}

interface PendingOAuthState {
  code_verifier: string;
  client_id: string;
  redirect_uri: string;
  poll_token_hash: string;
  created_at: number;
}

interface CompletedOAuthFlow {
  poll_token_hash: string;
  status: 'completed' | 'error';
  sessionToken?: string;
  error?: string;
  completed_at: number;
}

export interface GarmlinkRouterDeps {
  mcpUrl?: string;
  registerUrl?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  sessionsFilePath?: string;
  sessionEncryptionSecret?: string;
  envAccessToken?: string;
  originOptions?: ResolveOriginOptions;
  isOwner: (req: Request) => boolean;
  getLocalBridgeData?: (kind: 'sync' | 'activities' | 'health' | 'prs' | 'gear') => any;
  discoverLocalMcpTools?: () => McpToolDescriptor[];
  hasLocalDb?: () => boolean;
  fetchImpl?: typeof fetch;
  syncOptions?: Pick<SyncGarmlinkOptions, 'warmupTimeoutMs' | 'timeoutMs' | 'deadlineMs' | 'concurrency'>;
  logger?: Pick<Console, 'log' | 'warn'>;
}

export interface GarmlinkSessionAccess {
  session: GarmlinkSession | null;
  accessToken: string | null;
  sessionKeyHash: string | null;
}

export interface GarmlinkRouterHandle {
  router: Router;
  getActiveAccessToken: (req: Request) => GarmlinkSessionAccess;
  refreshSessionIfNeeded: (
    session: GarmlinkSession,
    sessionKeyHash?: string | null,
    force?: boolean
  ) => Promise<string>;
  deleteSessionByHash: (sessionKeyHash: string | null) => void;
  stop: () => void;
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function timingSafeEqualSecret(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  return timingSafeEqualSecret(a, b);
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function isSafeGpxDownloadUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.local')) return false;
    if (
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:')
    ) {
      return false;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function isRequestHttps(req: Request, envAppUrl?: string): boolean {
  if (req.secure) return true;
  const fwdProto = req.header('x-forwarded-proto');
  if (fwdProto) {
    const firstHop = fwdProto.split(',')[0].trim().toLowerCase();
    if (firstHop === 'https') return true;
  }
  if (envAppUrl?.startsWith('https://')) return true;
  return false;
}

function appendSetCookie(res: Response, cookieStr: string): void {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(prev)) {
    res.setHeader('Set-Cookie', [...prev.map(String), cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(prev), cookieStr]);
  }
}

function setNoStore(res: Response): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
}

function enforceMapCap<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function deriveAesKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

function encryptPayload(plaintext: string, secret: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveAesKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  });
}

function decryptPayload(raw: string, secret: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { v?: number; iv?: string; tag?: string; data?: string };
    if (parsed.v !== 1 || !parsed.iv || !parsed.tag || !parsed.data) return null;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      deriveAesKey(secret),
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

function getRawSessionToken(req: Request): string | null {
  const header = req.header('authorization') ?? '';
  if (header.startsWith('Bearer ')) {
    const token = header.slice(7).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.header('cookie'));
  const cookieToken = cookies[GARMLINK_COOKIE_NAME]?.trim();
  return cookieToken || null;
}

const REVOKED_OAUTH_ERRORS = new Set([
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
  'invalid_token',
]);

export function createGarmlinkRouter(deps: GarmlinkRouterDeps): GarmlinkRouterHandle {
  const mcpUrl = deps.mcpUrl ?? DEFAULT_GARMLINK_MCP_URL;
  const registerUrl = deps.registerUrl ?? `${GARMLINK_AUTH_BASE}/register`;
  const authorizeUrl = deps.authorizeUrl ?? `${GARMLINK_AUTH_BASE}/authorize`;
  const tokenUrl = deps.tokenUrl ?? `${GARMLINK_AUTH_BASE}/token`;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const logger = deps.logger ?? console;
  const sessionsFile = deps.sessionsFilePath ?? path.resolve(process.cwd(), '.garmlink-sessions.json');
  const explicitSecret = deps.sessionEncryptionSecret?.trim() || undefined;
  const isProd = process.env.NODE_ENV === 'production';
  const disableDiskPersist = isProd && !explicitSecret;
  if (disableDiskPersist) {
    logger.warn(
      '[Garmlink MCP] GARMLINK_SESSION_SECRET is not set in production — keeping OAuth sessions in memory only (avoiding plaintext tokens on disk).'
    );
  }
  const encryptionSecret = explicitSecret;
  const sealingSecret =
    explicitSecret ||
    process.env.GARMLINK_SESSION_SECRET?.trim() ||
    process.env.GROQ_API_KEY?.trim() ||
    process.env.GEMINI_API_KEY?.trim() ||
    null;
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '')
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/+$/, '')
    .trim();
  const supabaseAnonKey = (process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '')
    .replace(/^-[a-zA-Z]-/, '')
    .trim();

  const sealGarmlinkSession = (sess: GarmlinkSession): string | null => {
    if (!sealingSecret || !sess?.access_token) return null;
    try {
      const compact = JSON.stringify({
        a: sess.access_token,
        r: sess.refresh_token ?? null,
        e: sess.expires_at,
        c: sess.client_id ?? null,
      });
      const enc = encryptPayload(compact, sealingSecret);
      return Buffer.from(enc, 'utf-8').toString('base64url');
    } catch {
      return null;
    }
  };

  const unsealGarmlinkSession = (blob: string | null | undefined): GarmlinkSession | null => {
    if (!sealingSecret || !blob) return null;
    try {
      const rawJson = blob.startsWith('rk_enc_v1:')
        ? decryptPayload(blob.slice('rk_enc_v1:'.length), sealingSecret)
        : decryptPayload(Buffer.from(blob, 'base64url').toString('utf-8'), sealingSecret);
      if (!rawJson) return null;
      const parsed = JSON.parse(rawJson) as {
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
        tools_discovered: [],
        created_at: Date.now(),
      };
    } catch {
      return null;
    }
  };

  const getSupabaseJwt = (req: Request): string | null => {
    const raw = req.header('x-supabase-token');
    if (!raw) return null;
    const t = raw.trim();
    return t.length > 20 ? t : null;
  };

  const saveAccountGarmlinkSession = async (req: Request, sess: GarmlinkSession): Promise<void> => {
    if (!supabaseUrl || !supabaseAnonKey || !sealingSecret) return;
    const jwt = getSupabaseJwt(req);
    if (!jwt) return;
    try {
      const userRes = await fetchImpl(`${supabaseUrl}/auth/v1/user`, {
        headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${jwt}` },
      });
      if (!userRes.ok) return;
      const userObj = (await userRes.json()) as { id?: string };
      if (!userObj?.id) return;
      const compact = JSON.stringify({
        a: sess.access_token,
        r: sess.refresh_token ?? null,
        e: sess.expires_at,
        c: sess.client_id ?? null,
      });
      const encrypted = `rk_enc_v1:${encryptPayload(compact, sealingSecret)}`;
      await fetchImpl(`${supabaseUrl}/rest/v1/user_garmlink_configs?on_conflict=user_id`, {
        method: 'POST',
        headers: {
          apikey: supabaseAnonKey,
          Authorization: `Bearer ${jwt}`,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          user_id: userObj.id,
          access_token: encrypted,
          connected_at: new Date().toISOString(),
        }),
      });
    } catch (err) {
      logger.warn(
        `[Garmlink MCP] Could not persist account link to Supabase: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const loadAccountGarmlinkSession = async (req: Request): Promise<GarmlinkSession | null> => {
    if (!supabaseUrl || !supabaseAnonKey || !sealingSecret) return null;
    const jwt = getSupabaseJwt(req);
    if (!jwt) return null;
    try {
      const res = await fetchImpl(
        `${supabaseUrl}/rest/v1/user_garmlink_configs?select=access_token&limit=1`,
        {
          headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${jwt}` },
        }
      );
      if (!res.ok) return null;
      const rows = (await res.json()) as Array<{ access_token?: string | null }>;
      const stored = Array.isArray(rows) ? rows[0]?.access_token : null;
      return unsealGarmlinkSession(stored);
    } catch {
      return null;
    }
  };

  const deleteAccountGarmlinkSession = async (req: Request): Promise<void> => {
    if (!supabaseUrl || !supabaseAnonKey) return;
    const jwt = getSupabaseJwt(req);
    if (!jwt) return;
    try {
      await fetchImpl(`${supabaseUrl}/rest/v1/user_garmlink_configs?user_id=not.is.null`, {
        method: 'DELETE',
        headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${jwt}` },
      });
    } catch {
      // ignore
    }
  };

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

  // Session Map keys are SHA-256 hashes of session tokens (raw bearer/cookie tokens never stored in Map or disk)
  const registeredClientsByRedirect = new Map<string, RegisteredOAuthClient>();
  const pendingOAuthStates = new Map<string, PendingOAuthState>();
  const completedOAuthFlows = new Map<string, CompletedOAuthFlow>();
  const garmlinkSessions = new Map<string, GarmlinkSession>();
  const inFlightTokenRefreshes = new Map<string, Promise<string>>();
  const inFlightSyncs = new Map<string, Promise<Awaited<ReturnType<typeof syncGarmlinkLiveData>>>>();
  const activityDetailCache = new Map<string, { detail: NormalizedActivityDetail; cachedAt: number }>();
  const ACTIVITY_DETAIL_TTL_MS = 30 * 60 * 1000;

  const clearDetailCacheForScope = (scope: string) => {
    const prefix = `v2:${scope}:`;
    for (const key of activityDetailCache.keys()) {
      if (key.startsWith(prefix)) activityDetailCache.delete(key);
    }
  };

  const persistSessions = () => {
    if (disableDiskPersist) return;
    try {
      const json = JSON.stringify([...garmlinkSessions.entries()]);
      const body = encryptionSecret ? encryptPayload(json, encryptionSecret) : json;
      const tmpPath = `${sessionsFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmpPath, body, { encoding: 'utf-8', mode: 0o600 });
      fs.renameSync(tmpPath, sessionsFile);
    } catch (err) {
      logger.warn('[Garmlink MCP] Could not persist sessions:', err instanceof Error ? err.message : err);
    }
  };

  const loadPersistedSessions = () => {
    if (disableDiskPersist) return;
    try {
      if (!fs.existsSync(sessionsFile)) return;
      const raw = fs.readFileSync(sessionsFile, 'utf-8');
      let decoded: string;
      if (encryptionSecret) {
        const dec = decryptPayload(raw, encryptionSecret);
        if (dec === null) {
          logger.warn('[Garmlink MCP] Ignoring unreadable or unencrypted session file.');
          return;
        }
        decoded = dec;
      } else {
        decoded = raw;
      }
      const entries = JSON.parse(decoded) as Array<[string, GarmlinkSession]>;
      if (!Array.isArray(entries)) return;
      const now = Date.now();
      for (const [keyHash, sess] of entries) {
        if (!keyHash || !sess?.access_token) continue;
        if (now - (sess.created_at ?? 0) > SESSION_TTL_MS) continue;
        if (!sess.refresh_token && now > sess.expires_at) continue;
        garmlinkSessions.set(keyHash, { ...sess, tools_discovered: sess.tools_discovered ?? [] });
      }
      enforceMapCap(garmlinkSessions, MAX_SESSIONS);
      if (garmlinkSessions.size > 0) {
        logger.log(`[Garmlink MCP] Restored ${garmlinkSessions.size} persisted OAuth session(s).`);
      }
    } catch (err) {
      logger.warn('[Garmlink MCP] Could not restore sessions:', err instanceof Error ? err.message : err);
    }
  };
  loadPersistedSessions();

  const sweepExpired = () => {
    const now = Date.now();
    for (const [k, v] of pendingOAuthStates.entries()) {
      if (now - v.created_at > PENDING_STATE_TTL_MS) pendingOAuthStates.delete(k);
    }
    for (const [k, v] of completedOAuthFlows.entries()) {
      if (now - v.completed_at > COMPLETED_FLOW_TTL_MS) completedOAuthFlows.delete(k);
    }
    let droppedSessions = false;
    for (const [k, v] of garmlinkSessions.entries()) {
      if (now - (v.created_at ?? 0) > SESSION_TTL_MS || (!v.refresh_token && now > v.expires_at)) {
        garmlinkSessions.delete(k);
        droppedSessions = true;
      }
    }
    if (droppedSessions) persistSessions();
  };

  const sweepTimer = setInterval(sweepExpired, 5 * 60 * 1000);
  if (typeof sweepTimer.unref === 'function') sweepTimer.unref();

  const setSessionCookie = (
    req: Request,
    res: Response,
    rawToken: string | null,
    sessionToSeal?: GarmlinkSession | null
  ) => {
    const isHttps = isRequestHttps(req, originOpts.envAppUrl ?? originOpts.renderExternalUrl);
    const sameSite = isHttps ? 'SameSite=Lax; Secure' : 'SameSite=Lax';
    const attrs = [
      `${GARMLINK_COOKIE_NAME}=${rawToken ? encodeURIComponent(rawToken) : ''}`,
      'Path=/',
      'HttpOnly',
      rawToken ? `Max-Age=${SESSION_MAX_AGE_S}` : 'Max-Age=0',
      sameSite,
    ];
    appendSetCookie(res, attrs.join('; '));
    if (rawToken) {
      const sealed = sessionToSeal ? sealGarmlinkSession(sessionToSeal) : null;
      if (sealed && sealed.length <= 3800) {
        appendSetCookie(
          res,
          `${GARMLINK_SEALED_COOKIE_NAME}=${encodeURIComponent(sealed)}; Path=/; HttpOnly; Max-Age=${SESSION_MAX_AGE_S}; ${sameSite}`
        );
      }
    } else {
      appendSetCookie(
        res,
        `${GARMLINK_SEALED_COOKIE_NAME}=; Path=/; HttpOnly; Max-Age=0; ${sameSite}`
      );
    }
  };

  const setOAuthStateCookie = (req: Request, res: Response, stateHash: string | null) => {
    const isHttps = isRequestHttps(req, originOpts.envAppUrl ?? originOpts.renderExternalUrl);
    const attrs = [
      `${GARMLINK_OAUTH_STATE_COOKIE}=${stateHash ? encodeURIComponent(stateHash) : ''}`,
      'Path=/api/garmlink/oauth',
      'HttpOnly',
      stateHash ? 'Max-Age=900' : 'Max-Age=0',
      isHttps ? 'SameSite=Lax; Secure' : 'SameSite=Lax',
    ];
    appendSetCookie(res, attrs.join('; '));
  };

  const verifySameOriginCsrf = (req: Request, res: Response): boolean => {
    const originHeader = req.header('origin');
    if (!originHeader) return true; // Non-browser / same-origin clients that omit Origin
    const expected = resolveAllowedOrigin(originHeader, originOpts);
    try {
      const incoming = new URL(originHeader).origin;
      if (incoming === expected) return true;
    } catch {
      // Fall through to reject
    }
    // Also permit exact host + protocol match for same-origin requests
    const reqHost = req.get('host');
    if (reqHost) {
      try {
        const parsedOrigin = new URL(originHeader);
        const expectedProto = isRequestHttps(req, originOpts.envAppUrl ?? originOpts.renderExternalUrl)
          ? 'https:'
          : 'http:';
        if (parsedOrigin.host === reqHost && parsedOrigin.protocol === expectedProto) return true;
      } catch {
        // Reject
      }
    }
    res.status(403).json({ error: 'Cross-origin request rejected.' });
    return false;
  };

  const getActiveAccessToken = (req: Request): GarmlinkSessionAccess => {
    const rawToken = getRawSessionToken(req);
    if (rawToken) {
      const keyHash = sha256Hex(rawToken);
      const session = garmlinkSessions.get(keyHash);
      if (session) {
        return { session, accessToken: session.access_token, sessionKeyHash: keyHash };
      }
      // Restore seamlessly from encrypted HttpOnly cookie if server RAM was wiped by a Render deploy
      const cookies = parseCookies(req.header('cookie'));
      const sealedVal = cookies[GARMLINK_SEALED_COOKIE_NAME];
      if (sealedVal) {
        const restored = unsealGarmlinkSession(sealedVal);
        if (restored) {
          garmlinkSessions.set(keyHash, restored);
          enforceMapCap(garmlinkSessions, MAX_SESSIONS);
          persistSessions();
          return { session: restored, accessToken: restored.access_token, sessionKeyHash: keyHash };
        }
      }
    } else {
      const cookies = parseCookies(req.header('cookie'));
      const sealedVal = cookies[GARMLINK_SEALED_COOKIE_NAME];
      if (sealedVal) {
        const restored = unsealGarmlinkSession(sealedVal);
        if (restored) {
          const keyHash = sha256Hex(sealedVal);
          garmlinkSessions.set(keyHash, restored);
          enforceMapCap(garmlinkSessions, MAX_SESSIONS);
          persistSessions();
          return { session: restored, accessToken: restored.access_token, sessionKeyHash: keyHash };
        }
      }
    }
    // Never expose the server owner's env token to non-owner callers!
    if (deps.isOwner(req)) {
      const envToken = deps.envAccessToken?.trim();
      if (envToken) {
        return { session: null, accessToken: envToken, sessionKeyHash: null };
      }
    }
    return { session: null, accessToken: null, sessionKeyHash: null };
  };

  const resolveActiveAccessWithAccount = async (
    req: Request,
    res: Response
  ): Promise<GarmlinkSessionAccess> => {
    const existing = getActiveAccessToken(req);
    if (existing.accessToken) return existing;
    const fromAccount = await loadAccountGarmlinkSession(req);
    if (!fromAccount) return existing;
    const rawSid = getRawSessionToken(req) || crypto.randomBytes(32).toString('hex');
    const keyHash = sha256Hex(rawSid);
    garmlinkSessions.set(keyHash, fromAccount);
    enforceMapCap(garmlinkSessions, MAX_SESSIONS);
    persistSessions();
    setSessionCookie(req, res, rawSid, fromAccount);
    return { session: fromAccount, accessToken: fromAccount.access_token, sessionKeyHash: keyHash };
  };

  const deleteSessionByHash = (sessionKeyHash: string | null) => {
    if (sessionKeyHash && garmlinkSessions.delete(sessionKeyHash)) {
      persistSessions();
    }
  };

  const refreshSessionIfNeeded = async (
    session: GarmlinkSession,
    sessionKeyHash?: string | null,
    force = false
  ): Promise<string> => {
    if (!force && Date.now() < session.expires_at - 60_000) {
      return session.access_token;
    }
    if (!session.refresh_token) {
      if (force || Date.now() >= session.expires_at) {
        deleteSessionByHash(sessionKeyHash ?? null);
        throw new GarmlinkAuthError('Your Garmlink session expired. Please reconnect Garmlink.');
      }
      return session.access_token;
    }

    const dedupeKey = sessionKeyHash || sha256Hex(session.refresh_token);
    const existing = inFlightTokenRefreshes.get(dedupeKey);
    if (existing) return existing;

    const refreshPromise = (async () => {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: session.refresh_token!,
        resource: mcpUrl,
      });
      if (session.client_id) body.set('client_id', session.client_id);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10_000);
      try {
        const res = await fetchImpl(tokenUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: body.toString(),
          signal: controller.signal,
        });

        const rawText = await res.text().catch(() => '');
        let parsed: {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number | string;
          error?: string;
        } = {};
        try {
          parsed = rawText.trim() ? (JSON.parse(rawText) as typeof parsed) : {};
        } catch {
          parsed = {};
        }

        if (!res.ok) {
          const isExplicitRevocation =
            res.status === 401 ||
            (typeof parsed.error === 'string' && REVOKED_OAUTH_ERRORS.has(parsed.error));
          if (isExplicitRevocation) {
            deleteSessionByHash(sessionKeyHash ?? null);
            throw new GarmlinkAuthError('Your Garmlink authorization expired. Please reconnect Garmlink.');
          }
          if (force || Date.now() >= session.expires_at) {
            throw new GarmlinkRpcError(
              `Garmlink token refresh temporarily failed (HTTP ${res.status}). Please try syncing again.`
            );
          }
          return session.access_token;
        }

        if (!parsed.access_token) {
          if (force || Date.now() >= session.expires_at) {
            throw new GarmlinkAuthError('Garmlink token refresh returned no access token. Please reconnect.');
          }
          return session.access_token;
        }

        const rawTtl = Number(parsed.expires_in);
        const safeTtlSec =
          Number.isFinite(rawTtl) && rawTtl > 0 ? Math.min(rawTtl, 365 * 86400) : 3600;
        session.access_token = parsed.access_token;
        if (parsed.refresh_token) session.refresh_token = parsed.refresh_token;
        session.expires_at = Date.now() + safeTtlSec * 1000;
        if (!sessionKeyHash || garmlinkSessions.has(sessionKeyHash)) {
          persistSessions();
        }
        return session.access_token;
      } catch (err) {
        if (err instanceof GarmlinkAuthError || err instanceof GarmlinkRpcError) throw err;
        if (force || Date.now() >= session.expires_at) {
          throw new GarmlinkRpcError('Could not reach Garmlink to refresh your session. Please try again.');
        }
        return session.access_token;
      } finally {
        clearTimeout(timer);
        inFlightTokenRefreshes.delete(dedupeKey);
      }
    })();

    inFlightTokenRefreshes.set(dedupeKey, refreshPromise);
    return refreshPromise;
  };

  const router = express.Router();

  router.post('/api/garmlink/oauth/start', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOriginCsrf(req, res)) return;
    try {
      const clientOrigin =
        typeof (req.body as Record<string, unknown>)?.origin === 'string'
          ? String((req.body as Record<string, unknown>).origin)
          : undefined;
      const baseOrigin = resolveAllowedOrigin(clientOrigin, originOpts);
      const redirectUri = `${baseOrigin}/api/garmlink/oauth/callback`;

      sweepExpired();

      let client = registeredClientsByRedirect.get(redirectUri);
      if (!client) {
        const regController = new AbortController();
        const regTimer = setTimeout(() => regController.abort(), 10_000);
        let regRes: globalThis.Response;
        try {
          regRes = await fetchImpl(registerUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              client_name: 'RaceKit Running Coach',
              redirect_uris: [redirectUri],
              grant_types: ['authorization_code', 'refresh_token'],
              response_types: ['code'],
              token_endpoint_auth_method: 'none',
              scope: 'openid profile email offline_access',
            }),
            signal: regController.signal,
          });
        } finally {
          clearTimeout(regTimer);
        }
        if (!regRes.ok) {
          const errText = await regRes.text().catch(() => '');
          res.status(502).json({
            error: `Garmlink OAuth registration failed (HTTP ${regRes.status}): ${errText.slice(0, 180)}`,
          });
          return;
        }
        const rawRegText = await regRes.text().catch(() => '');
        let regData: { client_id?: string } = {};
        try {
          regData = rawRegText.trim() ? (JSON.parse(rawRegText) as { client_id?: string }) : {};
        } catch {
          res.status(502).json({ error: 'Garmlink OAuth registration returned invalid JSON.' });
          return;
        }
        if (!regData.client_id) {
          res.status(502).json({ error: 'Garmlink OAuth registration did not return a client_id.' });
          return;
        }
        client = { client_id: regData.client_id, redirect_uri: redirectUri };
        registeredClientsByRedirect.set(redirectUri, client);
        enforceMapCap(registeredClientsByRedirect, MAX_REGISTERED_CLIENTS);
      }

      const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
      const codeChallenge = base64UrlEncode(
        crypto.createHash('sha256').update(codeVerifier).digest()
      );
      const state = crypto.randomBytes(24).toString('hex');
      const pollToken = crypto.randomBytes(32).toString('hex');

      pendingOAuthStates.set(state, {
        code_verifier: codeVerifier,
        client_id: client.client_id,
        redirect_uri: redirectUri,
        poll_token_hash: sha256Hex(pollToken),
        created_at: Date.now(),
      });
      enforceMapCap(pendingOAuthStates, MAX_PENDING_STATES);

      // Bind OAuth state to this browser via an HttpOnly cookie (prevents login CSRF)
      setOAuthStateCookie(req, res, sha256Hex(state));

      const params = new URLSearchParams({
        response_type: 'code',
        client_id: client.client_id,
        redirect_uri: redirectUri,
        scope: 'openid profile email offline_access',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        resource: mcpUrl,
      });

      res.json({
        auth_url: `${authorizeUrl}?${params.toString()}`,
        redirect_uri: redirectUri,
        state,
        poll_token: pollToken,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to initialize Garmlink OAuth',
      });
    }
  });

  const handleCallback = async (req: Request, res: Response) => {
    setNoStore(res);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';
    const oauthErrorDesc =
      typeof req.query.error_description === 'string' ? req.query.error_description : '';

    const renderPopupResult = (
      payload: Record<string, unknown>,
      heading: string,
      bodyText: string,
      targetOrigin: string | null
    ) => {
      const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
      const safeTargetOrigin = JSON.stringify(targetOrigin).replace(/</g, '\\u003c');
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(`<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>RaceKit · Garmlink MCP</title></head>
  <body style="font-family:system-ui,-apple-system,sans-serif;background:#0B0F17;color:#F8FAFC;padding:40px 24px;text-align:center;">
    <div style="max-width:420px;margin:0 auto;background:#18202E;border:1px solid rgba(255,255,255,0.11);border-radius:16px;padding:28px 24px;">
      <h2 style="margin:0 0 10px;font-size:18px;font-weight:600;">${escapeHtml(heading)}</h2>
      <p style="margin:0 0 20px;color:#CBD5E1;font-size:14px;line-height:1.5;">${escapeHtml(bodyText)}</p>
      <button type="button" onclick="window.close()" style="background:#1A9FFF;color:#0B0F17;border:none;border-radius:999px;padding:10px 20px;font-size:13px;font-weight:600;cursor:pointer;">
        Close Window &amp; Return to RaceKit
      </button>
    </div>
    <script>
      (function () {
        var msg = ${safeJson};
        var targetOrigin = ${safeTargetOrigin};
        try {
          if (targetOrigin && window.opener && !window.opener.closed) {
            window.opener.postMessage(msg, targetOrigin);
          }
        } catch (e) {}
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            var bc = new BroadcastChannel('racekit_garmlink_oauth');
            bc.postMessage(msg);
            setTimeout(function () { try { bc.close(); } catch (e) {} }, 300);
          }
        } catch (e) {}
        setTimeout(function () { try { window.close(); } catch (e) {} }, 450);
      })();
    </script>
  </body>
</html>`);
    };

    const cookies = parseCookies(req.header('cookie'));
    const boundStateHash = cookies[GARMLINK_OAUTH_STATE_COOKIE] ?? '';
    setOAuthStateCookie(req, res, null);

    const pending = state ? pendingOAuthStates.get(state) : undefined;
    let callbackOrigin: string | null = null;
    if (pending) {
      try {
        callbackOrigin = new URL(pending.redirect_uri).origin;
      } catch {
        callbackOrigin = null;
      }
    }

    if (oauthError) {
      if (pending && boundStateHash && timingSafeHexEqual(boundStateHash, sha256Hex(state))) {
        pendingOAuthStates.delete(state);
        completedOAuthFlows.set(state, {
          poll_token_hash: pending.poll_token_hash,
          status: 'error',
          error: oauthErrorDesc || oauthError,
          completed_at: Date.now(),
        });
        enforceMapCap(completedOAuthFlows, MAX_COMPLETED_FLOWS);
      }
      renderPopupResult(
        { type: 'GARMLINK_OAUTH_ERROR', error: oauthErrorDesc || oauthError },
        'Garmlink Connection Cancelled',
        oauthErrorDesc || oauthError,
        callbackOrigin
      );
      return;
    }

    if (!code || !state || !pending) {
      renderPopupResult(
        { type: 'GARMLINK_OAUTH_ERROR', error: 'Invalid or expired OAuth state. Please try connecting again.' },
        'Session Expired',
        'Invalid or expired OAuth state. Close this window and click Connect Garmin again.',
        callbackOrigin
      );
      return;
    }

    // Verify browser state binding cookie (prevents OAuth login CSRF attacks)
    if (!boundStateHash || !timingSafeHexEqual(boundStateHash, sha256Hex(state))) {
      pendingOAuthStates.delete(state);
      completedOAuthFlows.set(state, {
        poll_token_hash: pending.poll_token_hash,
        status: 'error',
        error: 'OAuth state verification failed. Please retry from RaceKit.',
        completed_at: Date.now(),
      });
      enforceMapCap(completedOAuthFlows, MAX_COMPLETED_FLOWS);
      renderPopupResult(
        { type: 'GARMLINK_OAUTH_ERROR', error: 'OAuth state verification failed. Please retry from RaceKit.' },
        'Verification Failed',
        'This sign-in link did not match your RaceKit browser session. Close this window and click Connect Garmin again.',
        callbackOrigin
      );
      return;
    }

    pendingOAuthStates.delete(state);

    try {
      const tokenBody = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: pending.redirect_uri,
        client_id: pending.client_id,
        code_verifier: pending.code_verifier,
        resource: mcpUrl,
      });

      const tokenController = new AbortController();
      const tokenTimer = setTimeout(() => tokenController.abort(), 10_000);
      let tokenRes: globalThis.Response;
      let rawTokenText = '';
      try {
        tokenRes = await fetchImpl(tokenUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Accept: 'application/json',
          },
          body: tokenBody.toString(),
          signal: tokenController.signal,
        });
        rawTokenText = await tokenRes.text();
      } finally {
        clearTimeout(tokenTimer);
      }

      let tokenData: {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number | string;
        error?: string;
        error_description?: string;
      } = {};
      try {
        tokenData = rawTokenText.trim() ? (JSON.parse(rawTokenText) as typeof tokenData) : {};
      } catch {
        tokenData = {
          error: `HTTP ${tokenRes.status}`,
          error_description: rawTokenText.slice(0, 160) || 'Invalid response from Garmlink token endpoint.',
        };
      }

      if (!tokenRes.ok || !tokenData.access_token) {
        if (tokenData.error === 'invalid_client') {
          registeredClientsByRedirect.delete(pending.redirect_uri);
        }
        const errMsg = tokenData.error_description || tokenData.error || 'Token exchange failed.';
        completedOAuthFlows.set(state, {
          poll_token_hash: pending.poll_token_hash,
          status: 'error',
          error: errMsg,
          completed_at: Date.now(),
        });
        enforceMapCap(completedOAuthFlows, MAX_COMPLETED_FLOWS);
        renderPopupResult(
          { type: 'GARMLINK_OAUTH_ERROR', error: errMsg },
          'Garmlink Authorization Failed',
          errMsg,
          callbackOrigin
        );
        return;
      }

      const rawTtl = Number(tokenData.expires_in);
      const safeTtlSec =
        Number.isFinite(rawTtl) && rawTtl > 0 ? Math.min(rawTtl, 365 * 86400) : 3600;
      const sessionToken = crypto.randomBytes(32).toString('hex');
      const sessionHash = sha256Hex(sessionToken);

      garmlinkSessions.set(sessionHash, {
        access_token: tokenData.access_token,
        refresh_token: tokenData.refresh_token,
        expires_at: Date.now() + safeTtlSec * 1000,
        client_id: pending.client_id,
        tools_discovered: [],
        created_at: Date.now(),
      });
      enforceMapCap(garmlinkSessions, MAX_SESSIONS);
      persistSessions();

      completedOAuthFlows.set(state, {
        poll_token_hash: pending.poll_token_hash,
        status: 'completed',
        sessionToken,
        completed_at: Date.now(),
      });
      enforceMapCap(completedOAuthFlows, MAX_COMPLETED_FLOWS);

      const createdSess = garmlinkSessions.get(sessionHash);
      setSessionCookie(req, res, sessionToken, createdSess);

      // Signal success + unique flowId only — raw sessionToken stays inside the HttpOnly cookie!
      renderPopupResult(
        { type: 'GARMLINK_OAUTH_SUCCESS', flowId: sha256Hex(state).slice(0, 16) },
        'Garmlink Connected',
        'Authorization succeeded! RaceKit is automatically syncing your watch data now. You can close this window if it does not close automatically.',
        callbackOrigin
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : 'OAuth callback error';
      completedOAuthFlows.set(state, {
        poll_token_hash: pending.poll_token_hash,
        status: 'error',
        error: message,
        completed_at: Date.now(),
      });
      enforceMapCap(completedOAuthFlows, MAX_COMPLETED_FLOWS);
      renderPopupResult(
        { type: 'GARMLINK_OAUTH_ERROR', error: message },
        'Connection Error',
        message,
        callbackOrigin
      );
    }
  };

  router.get(['/api/garmlink/oauth/callback', '/api/garmlink/oauth/callback/'], handleCallback);

  router.post('/api/garmlink/oauth/poll', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOriginCsrf(req, res)) return;

    const { state, poll_token } = req.body as { state?: string; poll_token?: string };
    if (!state || typeof state !== 'string' || !poll_token || typeof poll_token !== 'string') {
      res.status(400).json({ status: 'error', error: 'Missing state or poll_token.' });
      return;
    }

    const presentedHash = sha256Hex(poll_token);
    const completed = completedOAuthFlows.get(state);
    if (completed) {
      if (!timingSafeHexEqual(completed.poll_token_hash, presentedHash)) {
        res.status(403).json({ status: 'error', error: 'Invalid poll token.' });
        return;
      }
      completedOAuthFlows.delete(state);
      if (completed.status === 'completed' && completed.sessionToken) {
        const polledSess = garmlinkSessions.get(sha256Hex(completed.sessionToken));
        setSessionCookie(req, res, completed.sessionToken, polledSess);
        if (polledSess) await saveAccountGarmlinkSession(req, polledSess);
        res.json({ status: 'completed', flowId: sha256Hex(state).slice(0, 16) });
        return;
      }
      res.json({ status: 'error', error: completed.error || 'Garmlink authorization failed.' });
      return;
    }

    const pending = pendingOAuthStates.get(state);
    if (pending) {
      if (!timingSafeHexEqual(pending.poll_token_hash, presentedHash)) {
        res.status(403).json({ status: 'error', error: 'Invalid poll token.' });
        return;
      }
      res.json({ status: 'pending' });
      return;
    }

    res.json({ status: 'expired' });
  });

  router.get('/api/garmlink/status', async (req: Request, res: Response) => {
    setNoStore(res);
    const { session, accessToken } = await resolveActiveAccessWithAccount(req, res);
    const isOwn = deps.isOwner(req);
    const localTools = isOwn ? (deps.discoverLocalMcpTools?.() ?? []) : [];
    const hasLocalDb = isOwn && Boolean(deps.hasLocalDb?.());
    const isConnected = Boolean(accessToken || hasLocalDb);

    const discoveredToolNames =
      session?.tools_discovered && session.tools_discovered.length > 0
        ? session.tools_discovered.map((t) => t.name)
        : isConnected
          ? localTools.map((t) => t.name)
          : [];

    res.json({
      connected: Boolean(accessToken) || (isConnected && discoveredToolNames.length > 0),
      has_session: Boolean(accessToken),
      expires_at: session?.expires_at ?? null,
      is_owner: isOwn,
      endpoint: mcpUrl,
      tools_count: discoveredToolNames.length,
      tools_discovered: discoveredToolNames,
    });
  });

  router.get('/api/garmlink/refresh-status', async (req: Request, res: Response) => {
    setNoStore(res);
    const { session, accessToken, sessionKeyHash } = await resolveActiveAccessWithAccount(req, res);
    if (!accessToken) {
      res.status(401).json({ error: 'Not connected to Garmlink.', session_expired: true });
      return;
    }
    const runStatus = async (forceRefresh: boolean) => {
      const validToken = session
        ? await refreshSessionIfNeeded(session, sessionKeyHash, forceRefresh)
        : accessToken;
      return await fetchGarmlinkRefreshStatus(validToken, { mcpUrl, fetchImpl });
    };
    try {
      let st;
      try {
        st = await runStatus(false);
      } catch (err) {
        if (err instanceof GarmlinkAuthError && session?.refresh_token) {
          st = await runStatus(true);
        } else {
          throw err;
        }
      }
      res.json(st);
    } catch (err) {
      if (err instanceof GarmlinkAuthError) {
        res.status(401).json({ error: 'Garmlink session expired.', session_expired: true });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to check Garmlink sync status.',
      });
    }
  });

  router.post('/api/garmlink/disconnect', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOriginCsrf(req, res)) return;
    const rawToken = getRawSessionToken(req);
    if (rawToken) {
      deleteSessionByHash(sha256Hex(rawToken));
    }
    setSessionCookie(req, res, null);
    await deleteAccountGarmlinkSession(req);
    res.json({ ok: true });
  });

  router.post('/api/garmlink/sync', async (req: Request, res: Response) => {
    setNoStore(res);
    if (!verifySameOriginCsrf(req, res)) return;

    const isOwn = deps.isOwner(req);
    const { session, accessToken, sessionKeyHash } = await resolveActiveAccessWithAccount(req, res);
    try {
      logger.log(`[Garmlink MCP] /api/garmlink/sync called. isOwn: ${isOwn}, hasToken: ${Boolean(accessToken)}`);

      if (!accessToken) {
        const staleSession = Boolean(getRawSessionToken(req));
        const liveOnlyWarning =
          (staleSession ? 'Your live Garmlink session expired. ' : 'Garmlink is not connected live. ') +
          'This sync came from the local Garmin cache. Click Connect Garmin to pull live data.';
        if (isOwn && deps.getLocalBridgeData) {
          const localData = deps.getLocalBridgeData('sync');
          if (localData) {
            const tools =
              localData.tools_discovered && localData.tools_discovered.length > 0
                ? localData.tools_discovered
                : (deps.discoverLocalMcpTools?.() ?? []).map((t) => t.name);
            res.json({
              activities: localData.activities,
              prs: localData.prs,
              personal_records: localData.prs,
              gear: localData.gear,
              health: localData.health,
              health_history: localData.health_history,
              strength_activities: localData.strength_activities ?? [],
              strength_history: localData.strength_history ?? [],
              device: localData.device,
              tools_discovered: tools,
              tools_called: localData.tools_called,
              warnings: [liveOnlyWarning],
              sync_source: 'local_bridge',
              session_expired: staleSession,
              synced_at: new Date().toISOString(),
            });
            return;
          }
        }

        res.json({
          activities: [],
          prs: [],
          personal_records: [],
          gear: [],
          health: null,
          health_history: [],
          strength_activities: [],
          strength_history: [],
          device: null,
          tools_discovered: [],
          tools_called: [],
          warnings: isOwn ? [] : ['Connect your Garmin account to sync runs, sleep, HRV, and gear.'],
          sync_source: 'none',
          session_expired: staleSession,
          synced_at: new Date().toISOString(),
        });
        return;
      }

      // Default to triggering Garmlink -> Garmin Connect sync unless caller explicitly passes trigger_refresh: false
      const rawTrigger =
        req.body && typeof req.body === 'object'
          ? (req.body as Record<string, unknown>).trigger_refresh
          : undefined;
      const triggerRefresh = rawTrigger === false ? false : true;

      const runLiveSync = async (forceRefresh: boolean) => {
        const validToken = session
          ? await refreshSessionIfNeeded(session, sessionKeyHash, forceRefresh)
          : accessToken;
        return await syncGarmlinkLiveData(validToken, {
          mcpUrl,
          fetchImpl,
          triggerRefresh,
          ...deps.syncOptions,
          onWarning: (msg) => {
            logger.warn(`[Garmlink MCP] Warning: ${msg}`);
          },
        });
      };

      const dedupeKey = sessionKeyHash ?? 'env';
      let syncPromise = inFlightSyncs.get(dedupeKey);
      if (!syncPromise) {
        syncPromise = (async () => {
          try {
            return await runLiveSync(false);
          } catch (err) {
            // Reactive single refresh-and-retry on unexpected 401 before wiping a valid refresh_token
            if (err instanceof GarmlinkAuthError && session?.refresh_token) {
              return await runLiveSync(true);
            }
            throw err;
          }
        })().finally(() => {
          inFlightSyncs.delete(dedupeKey);
        });
        inFlightSyncs.set(dedupeKey, syncPromise);
      }

      const syncResult = await syncPromise;

      if (session && (!sessionKeyHash || garmlinkSessions.has(sessionKeyHash))) {
        session.tools_discovered = syncResult.tools_discovered;
        persistSessions();
        const rawSid = getRawSessionToken(req);
        if (rawSid) setSessionCookie(req, res, rawSid, session);
        void saveAccountGarmlinkSession(req, session);
      }

      // Clear cached activity details for this user so freshly synced splits/intervals always render
      clearDetailCacheForScope(dedupeKey);

      const toolNames = syncResult.tools_discovered.map((t) => t.name);
      logger.log(
        `[Garmlink MCP] Live sync: ${syncResult.activities.length} activities, ${syncResult.gear.length} gear, ` +
          `${syncResult.health_history.length} history days, ${syncResult.tools_called.length} tools called, ` +
          `${syncResult.warnings.length} warnings.`
      );

      if (syncResult.all_failed) {
        const firstReason = syncResult.warnings[0] || 'All Garmlink endpoints failed to respond.';
        res.status(502).json({
          error: `Connected to Garmlink, but every data endpoint failed (${firstReason}). Try syncing again in a moment.`,
          sync_failed: true,
          retryable: true,
          tools_discovered: toolNames,
          tools_called: syncResult.tools_called,
          warnings: syncResult.warnings,
        });
        return;
      }

      // Fetch exercise sets for the 5 most recent strength_training activities in parallel
      let strengthActivities: StrengthActivitySummary[] = [];
      const hasSetsTool = syncResult.tools_discovered.some(
        (t) => t.name === 'garmlink_exercise_sets_get'
      );
      if (hasSetsTool && Array.isArray(syncResult.activities)) {
        const recentStrength = [...syncResult.activities]
          .filter((a) => /strength|weight|lift|resistance/i.test(`${a.activity_type ?? ''} ${a.name ?? ''}`))
          .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
          .slice(0, 5);

        if (recentStrength.length > 0) {
          let mcpSession: Awaited<ReturnType<typeof openGarmlinkMcpSession>> | null = null;
          try {
            const validToken = session
              ? await refreshSessionIfNeeded(session, sessionKeyHash, false)
              : accessToken;
            mcpSession = await openGarmlinkMcpSession(validToken, { mcpUrl, fetchImpl });
            const toolDesc = mcpSession.tools.find((t) => t.name === 'garmlink_exercise_sets_get');
            const props =
              toolDesc?.inputSchema &&
              typeof toolDesc.inputSchema === 'object' &&
              'properties' in toolDesc.inputSchema &&
              toolDesc.inputSchema.properties &&
              typeof toolDesc.inputSchema.properties === 'object'
                ? Object.keys(toolDesc.inputSchema.properties as Record<string, unknown>)
                : [];
            const idKey = props.find((k) => /activity.*id/i.test(k)) ?? 'activity_id';

            const collected: StrengthActivitySummary[] = [];
            const setResults = await Promise.allSettled(
              recentStrength.map(async (act, idx) => {
                const rawId = String(act.id ?? '').replace(/^garmin-/, '');
                if (!rawId) return null;
                const argVal = /^\d+$/.test(rawId) ? Number(rawId) : rawId;
                const rawSets = await callGarmlinkMcpTool(
                  validToken,
                  mcpSession!.mcpSessionId,
                  'garmlink_exercise_sets_get',
                  { [idKey]: argVal },
                  100 + idx,
                  { mcpUrl, fetchImpl, timeoutMs: 12_000, maxRetries: 0 }
                );
                const sets = parseGarmlinkExerciseSets(rawSets);
                return {
                  activity_id: rawId,
                  name: act.name,
                  date: act.date,
                  duration_s: act.duration_s,
                  sets,
                } as StrengthActivitySummary;
              })
            );
            for (const r of setResults) {
              if (r.status === 'fulfilled' && r.value) {
                collected.push(r.value);
              } else if (r.status === 'rejected') {
                logger.warn(
                  `[Garmlink MCP] Strength sets fetch failed: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`
                );
              }
            }
            strengthActivities = collected;
          } catch (err) {
            logger.warn(
              `[Garmlink MCP] Strength session error: ${err instanceof Error ? err.message : String(err)}`
            );
          } finally {
            if (mcpSession?.mcpSessionId) {
              const closeToken = session?.access_token ?? accessToken;
              await closeGarmlinkMcpSession(closeToken, mcpSession.mcpSessionId, { mcpUrl, fetchImpl }).catch(() => {});
            }
          }
        }
      }
      const strengthHistory = summarizeStrengthHistory(strengthActivities);

      res.json({
        activities: syncResult.activities,
        prs: syncResult.prs,
        personal_records: syncResult.prs,
        gear: syncResult.gear,
        health: syncResult.health,
        health_history: syncResult.health_history,
        strength_activities: strengthActivities,
        strength_history: strengthHistory,
        sync_source: 'garmlink_live',
        refresh_in_progress: syncResult.refresh_in_progress,
        refresh_trigger_status: syncResult.refresh_trigger_status ?? null,
        garmin_last_sync_at: syncResult.garmin_last_sync_at ?? null,
        tools_discovered: toolNames,
        tools_called: syncResult.tools_called,
        warnings: syncResult.warnings,
        synced_at: syncResult.synced_at,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Garmlink MCP sync failed';
      logger.warn(`[Garmlink MCP] Sync error: ${message}`);
      if (err instanceof GarmlinkAuthError) {
        deleteSessionByHash(sessionKeyHash);
        setSessionCookie(req, res, null);
        res.status(401).json({ error: message, session_expired: true });
        return;
      }
      res.status(502).json({ error: message, retryable: true });
    }
  });

  // On-demand full activity detail + timeseries + GPX route track (cached per activity_id)
  router.get('/api/garmlink/activity/:id/detail', async (req: Request, res: Response) => {
    setNoStore(res);
    const rawId = String(req.params.id ?? '').replace(/^garmin-/, '').trim();
    if (!rawId || !/^[A-Za-z0-9_-]+$/.test(rawId)) {
      res.status(400).json({ error: 'Invalid activity ID' });
      return;
    }

    const { session, accessToken, sessionKeyHash } = await resolveActiveAccessWithAccount(req, res);
    if (!accessToken) {
      res.status(401).json({ error: 'Connect Garmlink to load full activity details.' });
      return;
    }

    const cacheKey = `v2:${sessionKeyHash ?? 'env'}:${rawId}`;
    const cached = activityDetailCache.get(cacheKey);
    if (cached && Date.now() - cached.cachedAt < ACTIVITY_DETAIL_TTL_MS) {
      res.json({ ...cached.detail, cached: true });
      return;
    }

    const fetchDetail = async (forceRefresh: boolean): Promise<NormalizedActivityDetail> => {
      const validToken = session
        ? await refreshSessionIfNeeded(session, sessionKeyHash, forceRefresh)
        : accessToken;
      let mcpSession: Awaited<ReturnType<typeof openGarmlinkMcpSession>> | null = null;
      try {
        mcpSession = await openGarmlinkMcpSession(validToken, { mcpUrl, fetchImpl });
        const getKey = (toolName: string, regex: RegExp, fallback: string) => {
          const td = mcpSession?.tools.find((t) => t.name === toolName);
          const props =
            td?.inputSchema &&
            typeof td.inputSchema === 'object' &&
            'properties' in td.inputSchema &&
            td.inputSchema.properties &&
            typeof td.inputSchema.properties === 'object'
              ? Object.keys(td.inputSchema.properties as Record<string, unknown>)
              : [];
          return props.find((k) => regex.test(k)) ?? fallback;
        };

        const idArg = /^\d+$/.test(rawId) ? Number(rawId) : rawId;
        const actIdKey = getKey('garmlink_activity_get', /activity.*id/i, 'activity_id');
        const tsIdKey = getKey('garmlink_activity_timeseries', /activity.*id/i, 'activity_id');
        const gpxIdKey = getKey('garmlink_activity_gpx', /activity.*id/i, 'activity_id');
        const shouldFetchGpx =
          mcpSession.tools.length === 0 ||
          mcpSession.tools.some((t) => t.name === 'garmlink_activity_gpx');

        const [actRes, tsRes, gpxRes] = await Promise.allSettled([
          callGarmlinkMcpTool(
            validToken,
            mcpSession.mcpSessionId,
            'garmlink_activity_get',
            {
              [actIdKey]: idArg,
              include: ['splits', 'typed_splits', 'hr_zones', 'weather'],
            },
            1,
            { mcpUrl, fetchImpl, timeoutMs: 25_000 }
          ),
          callGarmlinkMcpTool(
            validToken,
            mcpSession.mcpSessionId,
            'garmlink_activity_timeseries',
            {
              [tsIdKey]: idArg,
              metrics: [
                'position_lat',
                'position_long',
                'enhanced_altitude',
                'heart_rate',
                'enhanced_speed',
                'cadence',
                'power',
              ],
              points: 250,
            },
            2,
            { mcpUrl, fetchImpl, timeoutMs: 25_000 }
          ),
          shouldFetchGpx
            ? callGarmlinkMcpTool(
                validToken,
                mcpSession.mcpSessionId,
                'garmlink_activity_gpx',
                { [gpxIdKey]: idArg },
                3,
                { mcpUrl, fetchImpl, timeoutMs: 25_000 }
              )
            : Promise.resolve(null),
        ]);

        if (actRes.status === 'rejected' && actRes.reason instanceof GarmlinkAuthError) {
          throw actRes.reason;
        }
        if (tsRes.status === 'rejected' && tsRes.reason instanceof GarmlinkAuthError) {
          throw tsRes.reason;
        }

        const actRaw = actRes.status === 'fulfilled' ? actRes.value : null;
        const tsRaw = tsRes.status === 'fulfilled' ? tsRes.value : null;
        if (actRaw === null && tsRaw === null) {
          const reason =
            actRes.status === 'rejected'
              ? (actRes.reason instanceof Error ? actRes.reason.message : String(actRes.reason))
              : 'No data returned';
          throw new Error(reason);
        }

        const detail = refineActivityDetailIntervals(
          actRaw,
          normalizeGarmlinkActivityDetail(actRaw, tsRaw, rawId)
        );

        if (gpxRes.status === 'fulfilled' && gpxRes.value !== null) {
          const downloadUrl = extractGpxDownloadUrl(gpxRes.value);
          if (downloadUrl && isSafeGpxDownloadUrl(downloadUrl)) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 15_000);
            try {
              const gpxHttp = await fetchImpl(downloadUrl, {
                method: 'GET',
                signal: controller.signal,
              });
              if (gpxHttp.ok) {
                const lenHeader = Number(gpxHttp.headers?.get?.('content-length') ?? 0);
                if (!lenHeader || lenHeader <= 10_000_000) {
                  const xml = await gpxHttp.text();
                  if (xml.length <= 10_000_000) {
                    const routeTrack = parseGpxRouteTrack(xml, 450);
                    if (routeTrack.length >= 2) {
                      detail.routeTrack = routeTrack;
                    }
                  }
                }
              }
            } catch {
              // Non-fatal: fall back to timeseries coordinates when GPX fetch/parse fails
            } finally {
              clearTimeout(timer);
            }
          }
        }

        return detail;
      } finally {
        if (mcpSession?.mcpSessionId) {
          const closeToken = session?.access_token ?? validToken;
          await closeGarmlinkMcpSession(closeToken, mcpSession.mcpSessionId, { mcpUrl, fetchImpl }).catch(() => {});
        }
      }
    };

    try {
      let detail: NormalizedActivityDetail;
      try {
        detail = await fetchDetail(false);
      } catch (err) {
        if (err instanceof GarmlinkAuthError && session?.refresh_token) {
          detail = await fetchDetail(true);
        } else {
          throw err;
        }
      }

      if (activityDetailCache.size >= 100) {
        const oldestKey = activityDetailCache.keys().next().value;
        if (oldestKey) activityDetailCache.delete(oldestKey);
      }
      activityDetailCache.set(cacheKey, { detail, cachedAt: Date.now() });
      res.json({ ...detail, cached: false });
    } catch (err) {
      if (err instanceof GarmlinkAuthError) {
        res.status(401).json({ error: 'Garmlink session expired.', session_expired: true });
        return;
      }
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Unable to load activity details.',
      });
    }
  });

  return {
    router,
    getActiveAccessToken,
    refreshSessionIfNeeded,
    deleteSessionByHash,
    stop: () => clearInterval(sweepTimer),
  };
}
