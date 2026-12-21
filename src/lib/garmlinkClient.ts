import {
  buildGarmlinkHealthHistory,
  normalizeGarminExtras,
  normalizeGarmlinkActivities,
  normalizeGarmlinkGear,
  normalizeGarmlinkHealth,
  normalizeGarmlinkPrs,
  unwrapMcpToolResult,
  type GarmlinkGearItem,
  type GarmlinkHistoryDay,
} from './watchData';
import type { Effort, HealthSnapshot, WatchActivity } from './types';

export const DEFAULT_GARMLINK_MCP_URL = 'https://api.garmlink.ai/mcp';
export const MCP_PROTOCOL_VERSION = '2025-03-26';
// Garmlink documents that the first read after a ~30 min pause refreshes from Garmin and waits up to 40s.
export const WARMUP_TIMEOUT_MS = 55_000;
export const DEFAULT_RPC_TIMEOUT_MS = 30_000;
export const DEFAULT_SYNC_DEADLINE_MS = 85_000;
export const DEFAULT_SYNC_CONCURRENCY = 8;
const MAX_RESPONSE_BYTES = 12 * 1024 * 1024; // 12 MiB cap for Render free-tier memory safety
const MAX_TOOLS_PAGES = 10;

export interface McpToolPropertySchema {
  type?: string;
  minimum?: number;
  maximum?: number;
  default?: unknown;
}

export interface McpToolDescriptor {
  name: string;
  description?: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, McpToolPropertySchema>;
    required?: string[];
  };
}

export class GarmlinkAuthError extends Error {
  constructor(message = 'Garmlink authorization expired or invalid. Please reconnect Garmlink.') {
    super(message);
    this.name = 'GarmlinkAuthError';
  }
}

export class GarmlinkSessionExpiredError extends Error {
  constructor(message = 'Garmlink MCP session expired.') {
    super(message);
    this.name = 'GarmlinkSessionExpiredError';
  }
}

export class GarmlinkRpcError extends Error {
  readonly status?: number;
  readonly isTimeout: boolean;

  constructor(message: string, opts?: { status?: number; isTimeout?: boolean }) {
    super(message);
    this.name = 'GarmlinkRpcError';
    this.status = opts?.status;
    this.isTimeout = Boolean(opts?.isTimeout);
  }
}

export interface ResolveOriginOptions {
  allowedOrigins?: string[];
  envAppUrl?: string;
  renderExternalUrl?: string;
  fallbackPort?: number;
  allowLocalhost?: boolean;
}

function parseSafeOrigin(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol === 'https:') return parsed.origin;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Strictly validate OAuth callback origin against an explicit configured allowlist
 * (plus localhost/127.0.0.1 when permitted). Never accepts wildcard `*.onrender.com` / `*.run.app`
 * so attackers cannot register arbitrary redirect URIs or hijack OAuth callbacks.
 */
export function resolveAllowedOrigin(
  clientOrigin?: string,
  optsOrEnv?: ResolveOriginOptions | string,
  fallbackPortArg = 5173
): string {
  const opts: ResolveOriginOptions =
    typeof optsOrEnv === 'string' || optsOrEnv === undefined
      ? {
          envAppUrl: optsOrEnv,
          fallbackPort: fallbackPortArg,
          allowLocalhost: true,
        }
      : optsOrEnv;

  const fallbackPort = opts.fallbackPort ?? 5173;
  const allowLocalhost = opts.allowLocalhost ?? true;

  const allowSet = new Set<string>();
  const envOrigin = parseSafeOrigin(opts.envAppUrl);
  if (envOrigin) allowSet.add(envOrigin);
  const renderOrigin = parseSafeOrigin(opts.renderExternalUrl);
  if (renderOrigin) allowSet.add(renderOrigin);
  for (const item of opts.allowedOrigins ?? []) {
    const safe = parseSafeOrigin(item);
    if (safe) allowSet.add(safe);
  }

  const candidate = parseSafeOrigin(clientOrigin);
  if (candidate) {
    if (allowSet.has(candidate)) return candidate;
    if (allowLocalhost) {
      try {
        const parsed = new URL(candidate);
        if (
          parsed.protocol === 'http:' &&
          (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
        ) {
          return parsed.origin;
        }
      } catch {
        // Ignore
      }
    }
  }

  if (renderOrigin) return renderOrigin;
  if (envOrigin) return envOrigin;
  const firstAllowed = allowSet.values().next().value;
  if (firstAllowed) return firstAllowed;
  return `http://localhost:${fallbackPort}`;
}

export interface SendMcpRpcOptions {
  mcpUrl?: string;
  timeoutMs?: number;
  deadlineAt?: number;
  maxRetries?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

function parseJsonRpcEvent(dataPayload: string): Record<string, unknown> | null {
  const trimmed = dataPayload.trim();
  if (!trimmed || trimmed === '[DONE]') return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON SSE payload (e.g. heartbeat or note)
  }
  return null;
}

function isMatchingRpcResult(
  msg: Record<string, unknown>,
  expectedId: string | number | null
): boolean {
  if (msg.result === undefined && msg.error === undefined) return false;
  if (expectedId === null || expectedId === undefined) return true;
  if (msg.id === undefined || msg.id === null) return false;
  return String(msg.id) === String(expectedId);
}

/**
 * Incrementally read an MCP Streamable HTTP `text/event-stream` response and return immediately
 * once the matching JSON-RPC result/error arrives on a `message` (or unnamed) SSE event.
 * Never falls back to an unrelated RPC id and never waits for keep-alive sockets to close.
 */
async function readSseJsonRpcResponse(
  res: Response,
  expectedId: string | number | null
): Promise<Record<string, unknown> | null> {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const rawText = await res.text();
    if (new TextEncoder().encode(rawText).byteLength > MAX_RESPONSE_BYTES) {
      throw new GarmlinkRpcError('Garmlink MCP response exceeded safety size limit.');
    }
    for (const block of rawText.split(/\r?\n\r?\n/)) {
      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith('event:')) {
          const v = line.slice(6);
          eventName = (v.startsWith(' ') ? v.slice(1) : v).trim() || 'message';
        } else if (line.startsWith('data:')) {
          const v = line.slice(5);
          dataLines.push(v.startsWith(' ') ? v.slice(1) : v);
        }
      }
      if (eventName !== 'message' || dataLines.length === 0) continue;
      const parsed = parseJsonRpcEvent(dataLines.join('\n'));
      if (parsed && isMatchingRpcResult(parsed, expectedId)) return parsed;
    }
    return null;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let totalBytes = 0;
  let lineBuf = '';
  let eventName = 'message';
  let dataLines: string[] = [];

  const flushEvent = (): Record<string, unknown> | null => {
    const currentEvent = eventName;
    eventName = 'message';
    if (dataLines.length === 0) return null;
    const joined = dataLines.join('\n');
    dataLines = [];
    if (currentEvent !== 'message') return null;
    const parsed = parseJsonRpcEvent(joined);
    if (!parsed) return null;
    if (isMatchingRpcResult(parsed, expectedId)) return parsed;
    return null;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          throw new GarmlinkRpcError('Garmlink MCP response exceeded safety size limit.');
        }
        lineBuf += decoder.decode(value, { stream: true });
      }

      // Normalize CRLF and CR line endings across chunk boundaries (defer trailing \r)
      let idx: number;
      while ((idx = lineBuf.search(/\r\n|\n|\r(?!$)/)) !== -1) {
        const line = lineBuf.slice(0, idx);
        const sep = lineBuf[idx] === '\r' && lineBuf[idx + 1] === '\n' ? 2 : 1;
        lineBuf = lineBuf.slice(idx + sep);

        if (line === '') {
          const matched = flushEvent();
          if (matched) {
            await reader.cancel().catch(() => {});
            return matched;
          }
        } else if (line.startsWith('event:')) {
          const v = line.slice(6);
          eventName = (v.startsWith(' ') ? v.slice(1) : v).trim() || 'message';
        } else if (line.startsWith('data:')) {
          const v = line.slice(5);
          dataLines.push(v.startsWith(' ') ? v.slice(1) : v);
        }
      }
    }

    // Flush trailing decoder bytes and final unterminated event
    lineBuf += decoder.decode();
    for (const tail of lineBuf.split(/\r\n|\n|\r/)) {
      if (tail === '') {
        const matched = flushEvent();
        if (matched) return matched;
      } else if (tail.startsWith('event:')) {
        const v = tail.slice(6);
        eventName = (v.startsWith(' ') ? v.slice(1) : v).trim() || 'message';
      } else if (tail.startsWith('data:')) {
        const v = tail.slice(5);
        dataLines.push(v.startsWith(' ') ? v.slice(1) : v);
      }
    }
    return flushEvent();
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function readBoundedText(res: Response): Promise<string> {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text();
    if (new TextEncoder().encode(t).byteLength > MAX_RESPONSE_BYTES) {
      throw new GarmlinkRpcError('Garmlink MCP response exceeded safety size limit.');
    }
    return t;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let totalBytes = 0;
  let out = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          throw new GarmlinkRpcError('Garmlink MCP response exceeded safety size limit.');
        }
        out += decoder.decode(value, { stream: true });
      }
    }
    out += decoder.decode();
    return out;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function parseRetryAfterMs(headerVal: string | null, attempt: number): number {
  const defaultDelay = Math.min(4000, 400 * Math.pow(2, attempt));
  const trimmed = headerVal?.trim();
  if (!trimmed) return defaultDelay;
  const secs = Number(trimmed);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(15_000, Math.round(secs * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.min(15_000, Math.max(200, dateMs - Date.now()));
  }
  return defaultDelay;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function computeEffectiveTimeout(opts: SendMcpRpcOptions): number {
  const base = opts.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  if (opts.deadlineAt === undefined) return base;
  const remaining = opts.deadlineAt - Date.now();
  return Math.min(base, remaining);
}

/**
 * Low-level MCP Streamable HTTP JSON-RPC 2.0 transport.
 * Handles application/json (single or batch), keep-alive text/event-stream SSE,
 * 202/204 notifications, 401 auth errors, 404 session expiry, strict JSON-RPC id matching,
 * overall deadline enforcement, and bounded retries for transient 429/502/503/504 responses.
 */
export async function sendMcpRpc(
  accessToken: string,
  mcpSessionId: string | null,
  payload: Record<string, unknown>,
  options: SendMcpRpcOptions | number = {}
): Promise<{ data: Record<string, unknown> | null; sessionId: string | null }> {
  const opts: SendMcpRpcOptions = typeof options === 'number' ? { timeoutMs: options } : options;
  const mcpUrl = opts.mcpUrl ?? DEFAULT_GARMLINK_MCP_URL;
  const maxRetries = opts.maxRetries ?? 2;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const expectedId =
    payload.id !== undefined && payload.id !== null ? (payload.id as string | number) : null;
  const isNotification = expectedId === null;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${accessToken}`,
  };
  if (mcpSessionId) {
    headers['mcp-session-id'] = mcpSessionId;
  }

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const effectiveTimeoutMs = computeEffectiveTimeout(opts);
    if (effectiveTimeoutMs <= 50) {
      throw new GarmlinkRpcError(
        'Sync time budget expired while waiting for Garmlink. Please retry in a moment.',
        { isTimeout: true }
      );
    }

    const controller = new AbortController();
    const onOuterAbort = () => controller.abort();
    if (opts.signal) {
      if (opts.signal.aborted) {
        throw new GarmlinkRpcError('Garmlink sync cancelled.', { isTimeout: true });
      }
      opts.signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), effectiveTimeoutMs);

    try {
      const res = await fetchImpl(mcpUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const returnedSessionId = res.headers.get('mcp-session-id') ?? mcpSessionId;

      if (res.status === 202 || res.status === 204) {
        if (res.body && typeof res.body.cancel === 'function') {
          await res.body.cancel().catch(() => {});
        }
        return { data: null, sessionId: returnedSessionId };
      }

      if (res.status === 401) {
        if (res.body && typeof res.body.cancel === 'function') {
          await res.body.cancel().catch(() => {});
        }
        throw new GarmlinkAuthError();
      }

      if (res.status === 404 && mcpSessionId) {
        if (res.body && typeof res.body.cancel === 'function') {
          await res.body.cancel().catch(() => {});
        }
        throw new GarmlinkSessionExpiredError();
      }

      const retryableStatus =
        res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
      if (retryableStatus && attempt < maxRetries) {
        const waitMs = parseRetryAfterMs(res.headers.get('retry-after'), attempt);
        const remainingAfterWait =
          opts.deadlineAt !== undefined ? opts.deadlineAt - Date.now() - waitMs : Infinity;
        if (remainingAfterWait > 250) {
          if (res.body && typeof res.body.cancel === 'function') {
            await res.body.cancel().catch(() => {});
          }
          clearTimeout(timer);
          if (opts.signal) opts.signal.removeEventListener('abort', onOuterAbort);
          await delay(waitMs);
          continue;
        }
      }

      if (!res.ok) {
        const errBody = await readBoundedText(res).catch(() => '');
        throw new GarmlinkRpcError(
          `Garmlink MCP returned HTTP ${res.status}${errBody ? `: ${errBody.slice(0, 220)}` : ''}`,
          { status: res.status }
        );
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (contentType.includes('text/event-stream')) {
        const parsed = await readSseJsonRpcResponse(res, expectedId);
        if (!parsed && !isNotification) {
          throw new GarmlinkRpcError(
            'Garmlink MCP stream closed without returning a matching JSON-RPC response.'
          );
        }
        return { data: parsed, sessionId: returnedSessionId };
      }

      const rawText = await readBoundedText(res);
      if (!rawText.trim()) {
        if (!isNotification) {
          throw new GarmlinkRpcError('Garmlink MCP returned an empty response body.');
        }
        return { data: null, sessionId: returnedSessionId };
      }
      let decoded: unknown;
      try {
        decoded = JSON.parse(rawText);
      } catch {
        throw new GarmlinkRpcError(
          `Garmlink MCP returned non-JSON response: ${rawText.slice(0, 160)}`
        );
      }

      if (Array.isArray(decoded)) {
        if (isNotification) return { data: null, sessionId: returnedSessionId };
        const matched = decoded.find(
          (entry) =>
            entry &&
            typeof entry === 'object' &&
            !Array.isArray(entry) &&
            isMatchingRpcResult(entry as Record<string, unknown>, expectedId)
        ) as Record<string, unknown> | undefined;
        if (!matched) {
          throw new GarmlinkRpcError(
            `Garmlink MCP batch response did not contain JSON-RPC id ${String(expectedId)}.`
          );
        }
        return { data: matched, sessionId: returnedSessionId };
      }

      if (!decoded || typeof decoded !== 'object') {
        throw new GarmlinkRpcError('Garmlink MCP returned a non-object JSON-RPC response.');
      }
      const parsedObj = decoded as Record<string, unknown>;
      if (!isNotification && !isMatchingRpcResult(parsedObj, expectedId)) {
        throw new GarmlinkRpcError(
          `Garmlink MCP returned mismatched JSON-RPC id (expected ${String(expectedId)}, got ${String(parsedObj.id)}).`
        );
      }
      return { data: parsedObj, sessionId: returnedSessionId };
    } catch (err) {
      if (
        err instanceof GarmlinkAuthError ||
        err instanceof GarmlinkSessionExpiredError ||
        err instanceof GarmlinkRpcError
      ) {
        throw err;
      }
      const isAbort =
        err instanceof Error &&
        (err.name === 'AbortError' || /aborted/i.test(err.message));
      if (isAbort) {
        if (opts.signal?.aborted) {
          throw new GarmlinkRpcError('Garmlink sync cancelled.', { isTimeout: true });
        }
        const secs = Math.max(1, Math.round(effectiveTimeoutMs / 1000));
        throw new GarmlinkRpcError(
          `Timed out after ${secs}s waiting for Garmlink to respond. Garmin may still be refreshing — try syncing again in a moment.`,
          { isTimeout: true }
        );
      }
      const waitMs = 400 * Math.pow(2, attempt);
      const remainingAfterWait =
        opts.deadlineAt !== undefined ? opts.deadlineAt - Date.now() - waitMs : Infinity;
      if (attempt < maxRetries && remainingAfterWait > 250) {
        clearTimeout(timer);
        if (opts.signal) opts.signal.removeEventListener('abort', onOuterAbort);
        await delay(waitMs);
        continue;
      }
      throw new GarmlinkRpcError(
        err instanceof Error ? err.message : 'Garmlink network request failed'
      );
    } finally {
      clearTimeout(timer);
      if (opts.signal) opts.signal.removeEventListener('abort', onOuterAbort);
    }
  }

  throw new GarmlinkRpcError('Garmlink MCP request exhausted retries.');
}

export async function closeGarmlinkMcpSession(
  accessToken: string,
  mcpSessionId: string | null,
  options: Pick<SendMcpRpcOptions, 'mcpUrl' | 'fetchImpl'> = {}
): Promise<void> {
  if (!mcpSessionId) return;
  const fetchImpl = options.fetchImpl ?? fetch;
  const mcpUrl = options.mcpUrl ?? DEFAULT_GARMLINK_MCP_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    await fetchImpl(mcpUrl, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'mcp-session-id': mcpSessionId,
      },
      signal: controller.signal,
    });
  } catch {
    // Best-effort cleanup (some gateways return 405 Method Not Allowed)
  } finally {
    clearTimeout(timer);
  }
}

export async function openGarmlinkMcpSession(
  accessToken: string,
  options: SendMcpRpcOptions = {}
): Promise<{
  mcpSessionId: string | null;
  tools: McpToolDescriptor[];
}> {
  const initRes = await sendMcpRpc(
    accessToken,
    null,
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'RaceKit', version: '2.0.0' },
      },
    },
    { ...options, timeoutMs: options.timeoutMs ?? 20_000 }
  );

  if (initRes.data?.error) {
    const errObj = initRes.data.error as { message?: string };
    throw new GarmlinkRpcError(errObj.message || 'Garmlink MCP initialization failed.');
  }
  if (
    !initRes.data ||
    initRes.data.result === undefined ||
    initRes.data.result === null ||
    typeof initRes.data.result !== 'object' ||
    Array.isArray(initRes.data.result)
  ) {
    throw new GarmlinkRpcError('Garmlink MCP initialize returned no valid result object.');
  }

  const mcpSessionId = initRes.sessionId;

  try {
    // Fire notifications/initialized (best effort)
    try {
      await sendMcpRpc(
        accessToken,
        mcpSessionId,
        {
          jsonrpc: '2.0',
          method: 'notifications/initialized',
          params: {},
        },
        { ...options, timeoutMs: 8_000, maxRetries: 0 }
      );
    } catch (err) {
      if (err instanceof GarmlinkAuthError) throw err;
      // Some MCP gateways do not require explicit initialized notification
    }

    const tools: McpToolDescriptor[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let rpcId = 2;

    for (let page = 0; page < MAX_TOOLS_PAGES; page++) {
      const listRes = await sendMcpRpc(
        accessToken,
        mcpSessionId,
        {
          jsonrpc: '2.0',
          id: rpcId++,
          method: 'tools/list',
          params: cursor ? { cursor } : {},
        },
        { ...options, timeoutMs: options.timeoutMs ?? 20_000 }
      );
      if (listRes.data?.error) {
        const errObj = listRes.data.error as { message?: string };
        throw new GarmlinkRpcError(errObj.message || 'Garmlink MCP tools/list failed.');
      }
      if (!listRes.data?.result || typeof listRes.data.result !== 'object') {
        throw new GarmlinkRpcError('Garmlink MCP tools/list returned no result.');
      }
      const result = listRes.data.result as {
        tools?: McpToolDescriptor[];
        nextCursor?: string;
      };
      if (Array.isArray(result.tools)) {
        tools.push(...result.tools);
      }
      if (!result.nextCursor) break;
      if (seenCursors.has(result.nextCursor)) {
        throw new GarmlinkRpcError('Garmlink MCP tools/list returned a repeating pagination cursor.');
      }
      if (page === MAX_TOOLS_PAGES - 1) {
        throw new GarmlinkRpcError('Garmlink MCP tools/list exceeded maximum page count.');
      }
      seenCursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }

    return { mcpSessionId, tools };
  } catch (err) {
    await closeGarmlinkMcpSession(accessToken, mcpSessionId, options);
    throw err;
  }
}

function extractMcpErrorText(result: Record<string, unknown>, fallback: string): string {
  const content = result.content;
  if (Array.isArray(content)) {
    const joined = content
      .map((item) =>
        item && typeof item === 'object' && typeof (item as Record<string, unknown>).text === 'string'
          ? String((item as Record<string, unknown>).text).trim()
          : ''
      )
      .filter(Boolean)
      .join(' ')
      .trim();
    if (joined) return joined.slice(0, 260);
  }
  return fallback;
}

export async function callGarmlinkMcpTool(
  accessToken: string,
  mcpSessionId: string | null,
  toolName: string,
  args: Record<string, unknown> = {},
  id = 10,
  options: SendMcpRpcOptions = {}
): Promise<unknown> {
  const rpcRes = await sendMcpRpc(
    accessToken,
    mcpSessionId,
    {
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: args,
      },
    },
    options
  );

  if (rpcRes.data?.error) {
    const errObj = rpcRes.data.error as { message?: string };
    throw new GarmlinkRpcError(errObj.message || `Tool ${toolName} returned an MCP error`);
  }

  if (!rpcRes.data || rpcRes.data.result === undefined) {
    throw new GarmlinkRpcError(`Tool ${toolName} returned no MCP result.`);
  }

  const result = rpcRes.data.result;
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const rec = result as Record<string, unknown>;
    if (rec.isError === true) {
      throw new GarmlinkRpcError(
        extractMcpErrorText(rec, `Tool ${toolName} reported an error`)
      );
    }
  }
  return result;
}

/**
 * Clamp and filter tool arguments strictly against the MCP tool's declared JSON Schema.
 * Intentionally omits `from`/`to` on default syncs so Garmlink uses stored recent history
 * instead of triggering a slow 365-day background backfill.
 */
export function buildSmartToolArgs(
  tool: McpToolDescriptor,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const props = tool.inputSchema?.properties ?? {};
  const args: Record<string, unknown> = {};

  const applyValue = (key: string, rawVal: unknown) => {
    const schema = props[key];
    if (!schema) return;
    if (typeof rawVal === 'number' && Number.isFinite(rawVal)) {
      let n = rawVal;
      if (typeof schema.minimum === 'number') n = Math.max(schema.minimum, n);
      if (typeof schema.maximum === 'number') n = Math.min(schema.maximum, n);
      if (schema.type === 'integer') n = Math.round(n);
      args[key] = n;
      return;
    }
    args[key] = rawVal;
  };

  if ('limit' in props && overrides.limit === undefined) applyValue('limit', 30);
  if ('count' in props && overrides.count === undefined) applyValue('count', 30);
  if ('days' in props && overrides.days === undefined) applyValue('days', 14);

  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) applyValue(k, v);
  }
  return args;
}

export function pickTool(tools: McpToolDescriptor[], patterns: RegExp[]): McpToolDescriptor | null {
  for (const pat of patterns) {
    const found = tools.find((t) => pat.test(t.name.toLowerCase()));
    if (found) return found;
  }
  return null;
}

/** Run async task factories with bounded concurrency while preserving result order. */
export async function runWithConcurrency<T>(
  tasks: Array<() => Promise<T>>,
  limit: number
): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  const workerCount = Math.max(1, Math.min(limit, tasks.length));
  let nextIdx = 0;

  const worker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= tasks.length) return;
      results[idx] = await tasks[idx]();
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

function hasRefreshStillRunningNote(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const content = (raw as Record<string, unknown>).content;
  if (!Array.isArray(content)) return false;
  return content.some((item) => {
    if (!item || typeof item !== 'object') return false;
    const text = (item as Record<string, unknown>).text;
    return typeof text === 'string' && /refresh is still running/i.test(text);
  });
}

export interface GarmlinkRefreshStatusResult {
  connected: boolean;
  running: boolean;
  queued: boolean;
  last_sync_at: string | null;
  latest_run_phase: string | null;
  latest_run_status: string | null;
  latest_run_finished_at: string | null;
}

function parseGarmlinkSyncStatus(raw: unknown): GarmlinkRefreshStatusResult {
  const unwrapped = unwrapMcpToolResult(raw);
  if (!unwrapped || typeof unwrapped !== 'object' || Array.isArray(unwrapped)) {
    return {
      connected: false,
      running: false,
      queued: false,
      last_sync_at: null,
      latest_run_phase: null,
      latest_run_status: null,
      latest_run_finished_at: null,
    };
  }
  const obj = unwrapped as Record<string, unknown>;
  const conn =
    obj.connection && typeof obj.connection === 'object' && !Array.isArray(obj.connection)
      ? (obj.connection as Record<string, unknown>)
      : {};
  const runs = Array.isArray(obj.recent_runs) ? obj.recent_runs : [];
  const latest =
    runs[0] && typeof runs[0] === 'object' && !Array.isArray(runs[0])
      ? (runs[0] as Record<string, unknown>)
      : null;

  const latestStatus = typeof latest?.status === 'string' ? latest.status.trim() : null;
  const latestPhase = typeof latest?.phase === 'string' ? latest.phase.trim() : null;
  const latestFinished = typeof latest?.finished_at === 'string' ? latest.finished_at : null;
  const isRunning = Boolean(
    latestStatus && /^(running|in_progress|pending|started)$/i.test(latestStatus)
  );
  const isQueued = obj.queue != null;
  const lastSync =
    typeof conn.last_sync_at === 'string'
      ? conn.last_sync_at
      : typeof conn.last_incremental_at === 'string'
        ? conn.last_incremental_at
        : null;

  return {
    connected: String(conn.status ?? '').toLowerCase() === 'connected',
    running: isRunning,
    queued: isQueued,
    last_sync_at: lastSync,
    latest_run_phase: latestPhase,
    latest_run_status: latestStatus,
    latest_run_finished_at: latestFinished,
  };
}

/** Query `garmlink_sync_status` to check whether Garmlink's cloud sync with Garmin has finished. */
export async function fetchGarmlinkRefreshStatus(
  accessToken: string,
  options: SendMcpRpcOptions = {}
): Promise<GarmlinkRefreshStatusResult> {
  const rpcOpts: SendMcpRpcOptions = {
    mcpUrl: options.mcpUrl,
    timeoutMs: options.timeoutMs ?? 12_000,
    maxRetries: options.maxRetries ?? 0,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
  };
  const { mcpSessionId, tools } = await openGarmlinkMcpSession(accessToken, rpcOpts);
  try {
    const statusTool = pickTool(tools, [/sync_status$/]);
    if (!statusTool) {
      return {
        connected: tools.length > 0,
        running: false,
        queued: false,
        last_sync_at: null,
        latest_run_phase: null,
        latest_run_status: null,
        latest_run_finished_at: null,
      };
    }
    const raw = await callGarmlinkMcpTool(accessToken, mcpSessionId, statusTool.name, {}, 5, rpcOpts);
    return parseGarmlinkSyncStatus(raw);
  } finally {
    await closeGarmlinkMcpSession(accessToken, mcpSessionId, rpcOpts);
  }
}

export interface GarmlinkLiveSyncResult {
  activities: WatchActivity[];
  prs: Effort[];
  gear: GarmlinkGearItem[];
  health: HealthSnapshot | null;
  health_history: GarmlinkHistoryDay[];
  tools_discovered: McpToolDescriptor[];
  tools_called: string[];
  warnings: string[];
  refresh_in_progress: boolean;
  refresh_trigger_status?: string | null;
  garmin_last_sync_at?: string | null;
  all_failed: boolean;
  synced_at: string;
}

export interface SyncGarmlinkOptions extends SendMcpRpcOptions {
  warmupTimeoutMs?: number;
  deadlineMs?: number;
  concurrency?: number;
  todayStr?: string;
  triggerRefresh?: boolean;
  onWarning?: (warning: string) => void;
}

/**
 * Full live Garmlink MCP sync orchestrator:
 * 1. Opens Streamable HTTP session (with cleanup on error) and discovers tools.
 * 2. When `triggerRefresh` is true, checks `garmlink_sync_status` and triggers
 *    `garmlink_sync_refresh` so Garmlink pulls the newest data directly from Garmin Connect.
 * 3. Warms up with a SINGLE read tool (priority: activities -> daily summary -> HRV -> sleep)
 *    using a 55s timeout so any cold Garmin refresh completes once.
 * 4. Fetches remaining endpoints under a shared overall deadline with bounded concurrency (default 8)
 *    and serialized 404 session reopening so concurrent expiries never leak orphaned sessions.
 */
export async function syncGarmlinkLiveData(
  accessToken: string,
  options: SyncGarmlinkOptions = {}
): Promise<GarmlinkLiveSyncResult> {
  const warmupTimeoutMs = options.warmupTimeoutMs ?? WARMUP_TIMEOUT_MS;
  const rpcTimeoutMs = options.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS;
  const deadlineMs = options.deadlineMs ?? DEFAULT_SYNC_DEADLINE_MS;
  const deadlineAt = options.deadlineAt ?? Date.now() + deadlineMs;
  const concurrency = options.concurrency ?? DEFAULT_SYNC_CONCURRENCY;
  const todayStr = options.todayStr ?? new Date().toISOString().slice(0, 10);
  const rpcOpts: SendMcpRpcOptions = {
    mcpUrl: options.mcpUrl,
    timeoutMs: rpcTimeoutMs,
    deadlineAt,
    maxRetries: options.maxRetries,
    signal: options.signal,
    fetchImpl: options.fetchImpl,
  };

  let { mcpSessionId, tools } = await openGarmlinkMcpSession(accessToken, rpcOpts);
  const toolsCalled: string[] = [];
  const warnings: string[] = [];
  let endpointFailureCount = 0;
  let refreshInProgress = false;
  let refreshTriggerStatus: string | null = null;
  let garminLastSyncAt: string | null = null;
  let authFailed: GarmlinkAuthError | null = null;
  let nextRpcId = 10;
  let reopenInFlight: Promise<string | null> | null = null;

  const recordWarning = (msg: string) => {
    warnings.push(msg);
    options.onWarning?.(msg);
  };

  const reopenSessionOnce = async (failedSessionId: string | null): Promise<string | null> => {
    if (mcpSessionId !== failedSessionId) {
      return mcpSessionId;
    }
    if (!reopenInFlight) {
      reopenInFlight = (async () => {
        const reopened = await openGarmlinkMcpSession(accessToken, rpcOpts);
        mcpSessionId = reopened.mcpSessionId;
        if (reopened.tools.length > 0) tools = reopened.tools;
        return mcpSessionId;
      })().finally(() => {
        reopenInFlight = null;
      });
    }
    return reopenInFlight;
  };

  const invokeWithSessionRetry = async (
    tool: McpToolDescriptor,
    args: Record<string, unknown>,
    timeoutMs: number,
    maxRetriesOverride?: number
  ): Promise<unknown> => {
    const sentSessionId = mcpSessionId;
    const callOpts: SendMcpRpcOptions = {
      ...rpcOpts,
      timeoutMs,
      ...(maxRetriesOverride !== undefined ? { maxRetries: maxRetriesOverride } : {}),
    };
    try {
      return await callGarmlinkMcpTool(
        accessToken,
        sentSessionId,
        tool.name,
        args,
        nextRpcId++,
        callOpts
      );
    } catch (err) {
      if (err instanceof GarmlinkSessionExpiredError) {
        const freshSessionId = await reopenSessionOnce(sentSessionId);
        return await callGarmlinkMcpTool(
          accessToken,
          freshSessionId,
          tool.name,
          args,
          nextRpcId++,
          callOpts
        );
      }
      throw err;
    }
  };

  const callSafely = async (
    label: string,
    tool: McpToolDescriptor | null,
    overrides: Record<string, unknown> = {},
    timeoutMs = rpcTimeoutMs,
    opts?: { maxRetries?: number; rethrowTimeout?: boolean }
  ): Promise<unknown> => {
    if (!tool || authFailed) return null;
    const required = tool.inputSchema?.required ?? [];
    for (const reqKey of required) {
      if (overrides[reqKey] === undefined) return null;
    }
    toolsCalled.push(tool.name);
    try {
      const args = buildSmartToolArgs(tool, overrides);
      const raw = await invokeWithSessionRetry(tool, args, timeoutMs, opts?.maxRetries);
      if (hasRefreshStillRunningNote(raw)) refreshInProgress = true;
      return raw;
    } catch (err) {
      if (err instanceof GarmlinkAuthError) {
        authFailed = err;
        throw err;
      }
      if (opts?.rethrowTimeout && err instanceof GarmlinkRpcError && err.isTimeout) {
        throw err;
      }
      endpointFailureCount += 1;
      recordWarning(
        `${label} (${tool.name}): ${err instanceof Error ? err.message : 'failed'}`
      );
      return null;
    }
  };

  try {
    const exact = (suffix: string) => pickTool(tools, [new RegExp(`${suffix}$`)]);

    // Check Garmlink's own sync status with Garmin Connect and trigger on-demand Garmin pull
    const statusTool = exact('sync_status');
    let alreadyRunningOnGarmlink = false;
    let recentlySyncedOnGarmlink = false;

    if (statusTool) {
      try {
        const statusRaw = await invokeWithSessionRetry(statusTool, {}, 6_000, 0);
        const parsedStatus = parseGarmlinkSyncStatus(statusRaw);
        garminLastSyncAt = parsedStatus.last_sync_at;
        alreadyRunningOnGarmlink = parsedStatus.running || parsedStatus.queued;
        if (alreadyRunningOnGarmlink) {
          refreshInProgress = true;
          refreshTriggerStatus = parsedStatus.running ? 'already_running' : 'queued';
        }
        if (garminLastSyncAt) {
          const ageMs = Date.now() - Date.parse(garminLastSyncAt);
          if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 2 * 60_000) {
            recentlySyncedOnGarmlink = true;
          }
        }
      } catch (err) {
        if (err instanceof GarmlinkAuthError) throw err;
        // Non-fatal
      }
    }

    if (options.triggerRefresh && !alreadyRunningOnGarmlink && !recentlySyncedOnGarmlink) {
      const refreshTool = exact('sync_refresh');
      if (refreshTool) {
        try {
          const refreshRaw = await invokeWithSessionRetry(refreshTool, {}, 8_000, 0);
          const parsed = unwrapMcpToolResult(refreshRaw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const st = (parsed as Record<string, unknown>).status;
            if (typeof st === 'string' && st.trim()) {
              refreshTriggerStatus = st.trim();
              if (/^(started|queued|already_running)$/i.test(refreshTriggerStatus)) {
                refreshInProgress = true;
              }
            }
          }
          // Brief head-start pause when a fresh Garmin pull just started so fast updates land
          if (refreshTriggerStatus === 'started' && deadlineAt - Date.now() > 15_000) {
            await delay(3_500);
          }
        } catch (err) {
          if (err instanceof GarmlinkAuthError) throw err;
          // Non-fatal: rate-limited or transient refresh trigger never blocks reading stored data
        }
      }
    }

    const activitiesTool = pickTool(tools, [
      /activities_list/,
      /list_activities/,
      /get_activities/,
      /recent_activities/,
      /activities/,
    ]);
    const prTool = pickTool(tools, [/personal_record/, /records/, /\bprs\b/]);
    const hrvTool = pickTool(tools, [/hrv_status/, /hrv_summary/, /hrv/]);
    const sleepTool = pickTool(tools, [/sleep_summary/, /sleep_data/, /sleep/]);
    const batteryTool = pickTool(tools, [/body_battery/, /battery/]);
    const summaryTool = pickTool(tools, [
      /daily_summary/,
      /health_summary/,
      /user_summary/,
      /stats/,
      /resting_heart/,
    ]);
    const trainingTool = pickTool(tools, [
      /training_status/,
      /training_readiness/,
      /training_load/,
      /vo2/,
    ]);
    const dailyMetricTool = exact('daily_metric_get');
    const spo2Tool = exact('spo2_get') ?? dailyMetricTool;
    const spo2Overrides =
      spo2Tool && spo2Tool.name.toLowerCase().endsWith('daily_metric_get')
        ? { family: 'spo2', limit: 7 }
        : { limit: 7 };
    const gearTool = exact('gear_list') ?? pickTool(tools, [/gear_list/, /\bgear\b/]);

    const recentDays = { limit: 7 };
    const latestSnapshot = { limit: 3 };
    const chartWindow = { limit: 60 };

    type SpecEntry = [string, McpToolDescriptor | null, Record<string, unknown>];
    const allSpecs: Record<string, SpecEntry> = {
      activities: ['Activities', activitiesTool, { limit: 200 }],
      prs: ['PRs', prTool, latestSnapshot],
      hrv: ['HRV', hrvTool, chartWindow],
      sleep: ['Sleep', sleepTool, chartWindow],
      battery: ['Body Battery', batteryTool, recentDays],
      summary: ['Daily Summary', summaryTool, chartWindow],
      training: ['Training Status', trainingTool, latestSnapshot],
      readiness: ['Training Readiness', exact('readiness_get'), recentDays],
      racePred: ['Race Predictions', exact('race_predictions_get'), latestSnapshot],
      vo2max: ['VO2max History', exact('vo2max_history'), latestSnapshot],
      spo2: ['SpO2', spo2Tool, spo2Overrides],
      stress: ['Stress', exact('stress_get'), recentDays],
      respiration: ['Respiration', exact('respiration_get'), recentDays],
      steps: ['Steps', exact('steps_get'), recentDays],
      floors: ['Floors', exact('floors_get'), recentDays],
      intensity: ['Intensity Minutes', exact('intensity_minutes_get'), recentDays],
      lactate: ['Lactate Threshold', exact('lactate_threshold_get'), latestSnapshot],
      zones: ['Zones', exact('zones_get'), {}],
      fitnessAge: ['Fitness Age', exact('fitness_age_get'), latestSnapshot],
      gear: ['Gear', gearTool, { limit: 25 }],
    };

    // Phase 1: Warm up with ONE priority read tool so any cold Garmin refresh completes once.
    const warmupKey = (['activities', 'summary', 'hrv', 'sleep'] as const).find(
      (k) => allSpecs[k][1] !== null
    );
    const resultsMap: Record<string, unknown> = {};
    let warmupSucceeded = false;
    if (warmupKey) {
      const [wLabel, wTool, wOverrides] = allSpecs[warmupKey];
      resultsMap[warmupKey] = await callSafely(wLabel, wTool, wOverrides, warmupTimeoutMs, {
        maxRetries: warmupTimeoutMs >= 45_000 ? 0 : (options.maxRetries ?? 1),
        rethrowTimeout: true,
      });
      warmupSucceeded = resultsMap[warmupKey] !== null;
    }

    if (authFailed) throw authFailed;

    const remainingKeys = Object.keys(allSpecs).filter((k) => k !== warmupKey);
    const phase2Concurrency = warmupKey && !warmupSucceeded ? 1 : concurrency;
    const remainingResults = await runWithConcurrency(
      remainingKeys.map((key) => () => {
        const [label, tool, ov] = allSpecs[key];
        return callSafely(label, tool, ov);
      }),
      phase2Concurrency
    );
    remainingKeys.forEach((key, idx) => {
      resultsMap[key] = remainingResults[idx];
    });

    if (authFailed) throw authFailed;

    if (refreshInProgress) {
      recordWarning(
        'Garmlink is still finishing a background refresh from Garmin. Sync again in ~30 seconds for the newest entries.'
      );
    }

    const actRaw = resultsMap.activities;
    const prRaw = resultsMap.prs;
    const hrvRaw = resultsMap.hrv;
    const sleepRaw = resultsMap.sleep;
    const batteryRaw = resultsMap.battery;
    const summaryRaw = resultsMap.summary;
    const trainingRaw = resultsMap.training;
    const readinessRaw = resultsMap.readiness;
    const racePredRaw = resultsMap.racePred;
    const vo2maxRaw = resultsMap.vo2max;
    const spo2Raw = resultsMap.spo2;
    const stressRaw = resultsMap.stress;
    const respirationRaw = resultsMap.respiration;
    const stepsRaw = resultsMap.steps;
    const floorsRaw = resultsMap.floors;
    const intensityRaw = resultsMap.intensity;
    const lactateRaw = resultsMap.lactate;
    const zonesRaw = resultsMap.zones;
    const fitnessAgeRaw = resultsMap.fitnessAge;
    const gearRaw = resultsMap.gear;

    const activities = actRaw ? normalizeGarmlinkActivities(actRaw) : [];
    const prs = prRaw ? normalizeGarmlinkPrs(prRaw) : [];
    const gear = gearRaw ? normalizeGarmlinkGear(gearRaw) : [];
    const coreHealth = normalizeGarmlinkHealth(
      { hrvRaw, sleepRaw, batteryRaw, summaryRaw, trainingRaw },
      activities,
      todayStr
    );
    const { vo2max_running, ...extras } = normalizeGarminExtras(
      {
        prRaw,
        sleepRaw,
        summaryRaw,
        readinessRaw,
        racePredRaw,
        vo2maxRaw,
        spo2Raw,
        stressRaw,
        respirationRaw,
        stepsRaw,
        floorsRaw,
        intensityRaw,
        lactateRaw,
        zonesRaw,
        fitnessAgeRaw,
      },
      coreHealth?.date ?? todayStr
    );

    let health = coreHealth;
    const hasExtras = Object.keys(extras).length > 0 || vo2max_running != null;
    if (!health && hasExtras) {
      health = {
        date: todayStr,
        vo2max: null,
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
        source: 'garmlink_mcp',
        synced_at: new Date().toISOString(),
      };
    }
    if (health) {
      const merged: Record<string, unknown> = { ...health };
      for (const [k, v] of Object.entries(extras)) {
        if (v === null || v === undefined) continue;
        const gapFillOnly = k.startsWith('sleep_') || k.endsWith('_min');
        if (gapFillOnly && merged[k] != null) continue;
        merged[k] = v;
      }
      if (vo2max_running != null) merged.vo2max = vo2max_running;
      health = merged as unknown as HealthSnapshot;
    }

    const healthHistory = buildGarmlinkHealthHistory({ sleepRaw, hrvRaw, summaryRaw });
    const allFailed = toolsCalled.length > 0 && endpointFailureCount >= toolsCalled.length;

    return {
      activities,
      prs,
      gear,
      health,
      health_history: healthHistory,
      tools_discovered: tools,
      tools_called: toolsCalled,
      warnings,
      refresh_in_progress: refreshInProgress,
      refresh_trigger_status: refreshTriggerStatus,
      garmin_last_sync_at: garminLastSyncAt,
      all_failed: allFailed,
      synced_at: new Date().toISOString(),
    };
  } finally {
    await closeGarmlinkMcpSession(accessToken, mcpSessionId, rpcOpts);
  }
}
