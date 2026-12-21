import 'dotenv/config';
import fs from 'fs';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import type { FunctionDeclaration, GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import {
  degreesToCompass,
  describeWmoWeather,
  unwrapMcpToolResult,
} from './src/lib/watchData';
import {
  DEFAULT_GARMLINK_MCP_URL,
  GarmlinkAuthError,
  callGarmlinkMcpTool,
  closeGarmlinkMcpSession,
  openGarmlinkMcpSession,
} from './src/lib/garmlinkClient';
import {
  createGarmlinkRouter,
  timingSafeHexEqual,
} from './src/lib/garmlinkRouter';
import {
  DEFAULT_GARMLINK_ACTIVITIES,
  DEFAULT_GARMLINK_HEALTH,
  VERIFIED_PR_EFFORTS,
} from './src/lib/seedData';
import {
  DAYS_OF_WEEK,
  capRestDays,
  filterRemainingSchedule,
  generateTrainingPlan,
  getRemainingDaysOfWeek,
  getTodayDayName,
  normalizeDayName,
  parseDayTargetedPrompt,
  raceDistanceMiles,
} from './src/lib/trainingPlans';
import type { DailyWorkout, TrainingFocusId, TrainingZones, WorkoutType } from './src/lib/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function getInitialPort(): number {
  if (process.env.PORT) return Number(process.env.PORT);
  if (process.env.APP_URL) {
    try {
      const parsed = new URL(process.env.APP_URL);
      if (parsed.port) return Number(parsed.port);
    } catch {
      // ignore
    }
  }
  return 5173;
}

const PORT = getInitialPort();

// Pinned order of valid current free-tier Gemini/Gemma models:
// 1) gemma-4-26b-a4b-it (fast MoE)
// 2) gemma-4-31b-it
// 3) gemini-3.5-flash-lite
// 4) gemini-3.1-flash-lite-preview
// 5) gemini-2.5-flash
const GEMINI_GEMMA_MODELS = [
  'gemma-4-26b-a4b-it',
  'gemma-4-31b-it',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite-preview',
  'gemini-2.5-flash',
] as const;

function getModelChain(): string[] {
  const envModel = process.env.GEMINI_MODEL?.trim();
  const models: string[] = [...GEMINI_GEMMA_MODELS];
  // Purge any deprecated/invalid models like gemini-2.0-flash or gemini-custom
  if (
    envModel &&
    envModel !== 'gemini-custom' &&
    envModel !== 'gemini-2.0-flash' &&
    !envModel.includes('custom')
  ) {
    if (!models.includes(envModel)) {
      models.unshift(envModel);
    }
  }
  return models;
}

const PRIMARY_GEMINI_MODEL = getModelChain()[0];

const OWNER_PASSCODE = process.env.OWNER_PASSCODE?.trim() || '';
const OWNER_RATE_WINDOW_MS = 15 * 60 * 1000;
const OWNER_RATE_MAX = 10;
const ownerVerifyAttempts = new Map<string, number[]>();

function isOwnerRateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (ownerVerifyAttempts.get(ip) ?? []).filter((ts) => now - ts < OWNER_RATE_WINDOW_MS);
  if (recent.length >= OWNER_RATE_MAX) {
    ownerVerifyAttempts.set(ip, recent);
    return true;
  }
  recent.push(now);
  ownerVerifyAttempts.set(ip, recent);
  if (ownerVerifyAttempts.size > 500) {
    for (const [key, timestamps] of ownerVerifyAttempts) {
      const kept = timestamps.filter((ts) => now - ts < OWNER_RATE_WINDOW_MS);
      if (kept.length === 0) ownerVerifyAttempts.delete(key);
      else ownerVerifyAttempts.set(key, kept);
    }
    while (ownerVerifyAttempts.size > 500) {
      const oldest = ownerVerifyAttempts.keys().next().value;
      if (oldest === undefined) break;
      ownerVerifyAttempts.delete(oldest);
    }
  }
  return false;
}

function isValidOwnerPasscode(candidate: unknown): boolean {
  if (!OWNER_PASSCODE || typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  return timingSafeHexEqual(trimmed, OWNER_PASSCODE);
}

/** Strict owner authentication — never trusts spoofable x-user-email / x-is-owner headers. */
export function isOwner(req: Request): boolean {
  return isValidOwnerPasscode(req.headers['x-owner-passcode']);
}

// Pinned Garmlink MCP endpoint (strictly https://api.garmlink.ai to prevent SSRF)
const GARMLINK_MCP_URL = DEFAULT_GARMLINK_MCP_URL;

const MCP_TOOLS_DIR = '/home/ephraimyourek98/.gemini/antigravity-cli/mcp/garmlink';

export interface McpToolDefinition {
  name: string;
  description: string;
  parameters?: Record<string, any>;
}

let cachedBridgeMcpTools: McpToolDefinition[] = [];

export function discoverLocalMcpTools(): McpToolDefinition[] {
  if (cachedBridgeMcpTools.length > 0) return cachedBridgeMcpTools;
  const tools: McpToolDefinition[] = [];
  try {
    if (fs.existsSync(MCP_TOOLS_DIR)) {
      const files = fs.readdirSync(MCP_TOOLS_DIR);
      for (const file of files) {
        if (file.endsWith('.json')) {
          try {
            const raw = fs.readFileSync(path.join(MCP_TOOLS_DIR, file), 'utf-8');
            const parsed = JSON.parse(raw);
            if (parsed && parsed.name) {
              tools.push({
                name: parsed.name,
                description: parsed.description || '',
                parameters: parsed.parameters || {},
              });
            }
          } catch {
            // ignore malformed file
          }
        }
      }
    }
  } catch (err) {
    console.warn('[Garmlink MCP] Could not read local tools directory:', err);
  }

  if (tools.length === 0) {
    try {
      const bridgeData = getLocalGarminBridgeData('tools');
      if (Array.isArray(bridgeData)) {
        tools.push(...bridgeData);
      }
    } catch {
      // ignore
    }
  }

  cachedBridgeMcpTools = tools;
  console.log(`[Garmlink MCP] Discovered ${tools.length} tools:`, tools.map((t) => t.name).join(', '));
  return tools;
}

export function getLocalGarminBridgeData(cmd: string = 'sync'): any {
  // Only invoke local Python bridge when the local SQLite database exists (avoids noisy startup stacktraces on Render).
  const localDbPath = process.env.RACEKIT_LOCAL_DB_PATH || '/home/ephraimyourek98/racekit/data/racekit.db';
  if (!fs.existsSync(localDbPath)) {
    return null;
  }
  try {
    const bridgeScript = path.resolve(__dirname, 'garmin_db_bridge.py');
    if (!fs.existsSync(bridgeScript)) return null;
    const out = execFileSync('python3', [bridgeScript, cmd], {
      encoding: 'utf-8',
      maxBuffer: 20 * 1024 * 1024,
      timeout: 8000,
    });
    return JSON.parse(out);
  } catch (err) {
    console.error(`Local Garmin bridge failed (${cmd}):`, err);
    return null;
  }
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Open Settings > Secrets to attach a Gemini API key.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      apiVersion: 'v1beta',
    },
  });
}

function isRetryableGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('503') ||
    msg.includes('UNAVAILABLE') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('ECONNRESET') ||
    msg.includes('ETIMEDOUT') ||
    msg.includes('fetch failed') ||
    msg.includes('404') ||
    msg.includes('NOT_FOUND') ||
    msg.includes('no longer available')
  );
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err ?? 'Gemini request failed');
  if (raw.includes('GEMINI_API_KEY')) {
    return { status: 503, message: raw };
  }
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID')) {
    return {
      status: 403,
      message: 'Gemini API key was rejected. Check your key in Settings > Secrets.',
    };
  }
  if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
    return {
      status: 503,
      message:
        'Gemini models are temporarily experiencing high demand. Please wait a few seconds and retry.',
    };
  }
  if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Gemini rate limit reached. Please wait a moment and try again.',
    };
  }

  // Try to unwrap JSON error payload cleanly
  try {
    const jsonStart = raw.indexOf('{');
    if (jsonStart !== -1) {
      const parsed = JSON.parse(raw.slice(jsonStart)) as {
        error?: { message?: string; code?: number };
      };
      if (parsed?.error?.message) {
        return {
          status: parsed.error.code && parsed.error.code >= 400 ? parsed.error.code : 500,
          message: parsed.error.message,
        };
      }
    }
  } catch {
    // Keep plain string fallback
  }

  return { status: 500, message: raw };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface GroqChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface GroqChatOptions {
  timeoutMs?: number;
  jsonMode?: boolean;
  tools?: any[];
  tool_choice?: 'auto' | 'none';
}

function normalizeJsonSchemaForOpenAI(schema: any): any {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) {
    return schema.map(normalizeJsonSchemaForOpenAI);
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else {
      out[k] = normalizeJsonSchemaForOpenAI(v);
    }
  }
  return out;
}

export interface LlmTarget {
  provider: string;
  url: string;
  apiKey: string;
  model: string;
  protocol?: 'openai' | 'gemini_native';
}

function splitCsv(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((k) => k.trim())
    .filter((k) => k.length > 0 && !/^MY_[A-Z0-9_]+$/.test(k));
}

function resolveModels(envVal: string | undefined, defaults: string[]): string[] {
  const override = splitCsv(envVal);
  return override.length > 0 ? override : defaults;
}

export function buildLlmProviderTargets(
  env: Record<string, string | undefined> = process.env
): LlmTarget[] {
  const targets: LlmTarget[] = [];

  // Optional local FreeLLMAPI OpenAI-compatible proxy for dev
  const localBase = env.FREELMMAPI_BASE_URL?.trim().replace(/\/+$/, '');
  if (localBase) {
    const localUrl = localBase.endsWith('/chat/completions')
      ? localBase
      : localBase.endsWith('/v1')
        ? `${localBase}/chat/completions`
        : `${localBase}/v1/chat/completions`;
    targets.push({
      provider: 'freellmapi',
      url: localUrl,
      apiKey: env.FREELMMAPI_API_KEY?.trim() || 'local',
      model: env.FREELMMAPI_MODEL?.trim() || 'auto',
      protocol: 'openai',
    });
  }

  const defs: Array<{
    provider: string;
    envKey: string;
    url: (model: string) => string;
    models: string[];
    protocol: 'openai' | 'gemini_native';
  }> = [
    {
      provider: 'groq',
      envKey: 'GROQ_API_KEY',
      url: () => 'https://api.groq.com/openai/v1/chat/completions',
      models: resolveModels(env.GROQ_MODELS, ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']),
      protocol: 'openai',
    },
    {
      provider: 'cerebras',
      envKey: 'CEREBRAS_API_KEY',
      url: () => 'https://api.cerebras.ai/v1/chat/completions',
      models: ['llama-3.3-70b', 'llama3.1-8b'],
      protocol: 'openai',
    },
    {
      provider: 'gemini',
      envKey: 'GEMINI_API_KEY',
      url: (model) =>
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      models: resolveModels(env.GEMINI_MODELS, [
        'gemini-3.5-flash-lite',
        'gemini-3.8-flash',
        'gemini-2.5-flash-lite',
      ]),
      protocol: 'gemini_native',
    },
    {
      provider: 'openrouter',
      envKey: 'OPENROUTER_API_KEY',
      url: () => 'https://openrouter.ai/api/v1/chat/completions',
      models: resolveModels(env.OPENROUTER_MODELS, ['openrouter/free']),
      protocol: 'openai',
    },
    {
      provider: 'mistral',
      envKey: 'MISTRAL_API_KEY',
      url: () => 'https://api.mistral.ai/v1/chat/completions',
      models: ['mistral-small-latest'],
      protocol: 'openai',
    },
    {
      provider: 'sambanova',
      envKey: 'SAMBANOVA_API_KEY',
      url: () => 'https://api.sambanova.ai/v1/chat/completions',
      models: ['Meta-Llama-3.3-70B-Instruct'],
      protocol: 'openai',
    },
  ];

  for (const def of defs) {
    const keys = splitCsv(env[def.envKey]);
    for (const apiKey of keys) {
      for (const model of def.models) {
        targets.push({
          provider: def.provider,
          url: def.url(model),
          apiKey,
          model,
          protocol: def.protocol,
        });
      }
    }
  }

  return targets;
}

/**
 * Multi-provider LLM failover router (OpenAI-compatible + native Gemini generateContent).
 * Fails over to the next key/model/provider on HTTP 404 (model_not_found), 429, 5xx, timeout, or empty response.
 * Never logs or includes raw API keys in errors.
 */
export async function callMultiProviderLlm(
  messages: GroqChatMessage[],
  options: {
    timeoutMs?: number;
    jsonMode?: boolean;
    temperature?: number;
    maxTokens?: number;
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<{ text: string; provider: string; model: string }> {
  const {
    timeoutMs = 10_000,
    jsonMode = false,
    temperature = 0.3,
    maxTokens = 2048,
    env = process.env,
    fetchImpl = fetch,
  } = options;

  const targets = buildLlmProviderTargets(env);
  if (targets.length === 0) {
    throw new Error('No LLM provider keys configured.');
  }

  const failures: string[] = [];
  for (const target of targets) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let headers: Record<string, string>;
      let bodyPayload: Record<string, unknown>;

      if (target.protocol === 'gemini_native') {
        headers = {
          'Content-Type': 'application/json',
          'x-goog-api-key': target.apiKey,
        };
        const sysParts = messages
          .filter((m) => m.role === 'system')
          .map((m) => ({ text: m.content }));
        const contents = messages
          .filter((m) => m.role !== 'system')
          .map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          }));

        const isGemini3Plus = /^gemini-3/i.test(target.model);
        const generationConfig: Record<string, unknown> = {
          maxOutputTokens: Math.max(2048, maxTokens),
        };
        if (jsonMode) {
          generationConfig.responseMimeType = 'application/json';
        }
        // Omit deprecated temperature/topP/topK fields on Gemini 3+ requests
        if (!isGemini3Plus) {
          generationConfig.temperature = temperature;
        }

        bodyPayload = {
          contents,
          generationConfig,
        };
        if (sysParts.length > 0) {
          bodyPayload.systemInstruction = { parts: sysParts };
        }
      } else {
        headers = {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${target.apiKey}`,
        };
        if (target.provider === 'openrouter') {
          headers['X-Title'] = 'RaceKit';
        }
        bodyPayload = {
          model: target.model,
          messages,
          temperature,
        };
        if (target.provider === 'groq') {
          bodyPayload.max_tokens = Math.max(2048, maxTokens);
          bodyPayload.reasoning_effort = 'low';
        }
        if (jsonMode) {
          bodyPayload.response_format = { type: 'json_object' };
        }
      }

      const res = await fetchImpl(target.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const tag = res.status === 404 ? 'MODEL_NOT_FOUND_404' : `HTTP_${res.status}`;
        failures.push(`${target.provider}:${target.model}=${tag}`);
        console.warn(`[LLM Router] ${target.provider}/${target.model} ${tag} — failing over`);
        continue;
      }

      let text = '';
      if (target.protocol === 'gemini_native') {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        text =
          data?.candidates?.[0]?.content?.parts
            ?.map((p) => p?.text ?? '')
            .join('')
            .trim() ?? '';
      } else {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        text = data?.choices?.[0]?.message?.content?.trim() ?? '';
      }

      if (!text) {
        failures.push(`${target.provider}:${target.model}=EMPTY`);
        console.warn(`[LLM Router] ${target.provider}/${target.model} returned empty content — failing over`);
        continue;
      }

      return { text, provider: target.provider, model: target.model };
    } catch (err) {
      const isAbort =
        err instanceof Error &&
        (err.name === 'AbortError' || /abort|timeout/i.test(err.message));
      const reason = isAbort ? 'TIMEOUT' : 'NETWORK_ERROR';
      failures.push(`${target.provider}:${target.model}=${reason}`);
      console.warn(`[LLM Router] ${target.provider}/${target.model} ${reason} — failing over`);
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error(`All configured LLM providers failed (${failures.join(', ')})`);
}

/**
 * Primary fast LLM call to Groq (llama-3.3-70b-versatile with qwen/qwen3.8-27b fallback).
 * If GROQ_API_KEY is missing or invalid, silently returns null without throwing errors.
 */
async function callGroqChat(
  messages: GroqChatMessage[],
  options: GroqChatOptions | number = 8000,
  legacyJsonMode = false
): Promise<{
  text: string;
  modelUsed: string;
  tool_calls?: Array<{ name: string; args: Record<string, unknown> }>;
} | null> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GROQ_API_KEY') {
    return null;
  }

  const opts: GroqChatOptions =
    typeof options === 'number'
      ? { timeoutMs: options, jsonMode: legacyJsonMode }
      : options;

  const { timeoutMs = 8000, jsonMode = false, tools, tool_choice = 'auto' } = opts;
  const groqModels = ['llama-3.3-70b-versatile', 'qwen/qwen3.8-27b', 'openai/gpt-oss-120b'];

  for (const model of groqModels) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      console.log(`[Groq AI] Calling ${model} (timeout: ${timeoutMs}ms, jsonMode: ${jsonMode})`);
      const bodyPayload: Record<string, unknown> = {
        model,
        messages,
        temperature: 0.3,
      };
      if (jsonMode) {
        bodyPayload.response_format = { type: 'json_object' };
      }
      if (tools && tools.length > 0) {
        bodyPayload.tools = tools.map((t: any) => ({
          type: 'function',
          function: {
            name: t.name,
            description: t.description,
            parameters: normalizeJsonSchemaForOpenAI(t.parameters),
          },
        }));
        bodyPayload.tool_choice = tool_choice;
      }

      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(bodyPayload),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text();
        console.warn(`[Groq AI] Model ${model} failed with HTTP ${res.status}: ${errText.slice(0, 150)}`);
        continue;
      }

      const data = (await res.json()) as any;
      const choice = data?.choices?.[0];
      const text = choice?.message?.content ?? '';
      const rawToolCalls = choice?.message?.tool_calls;

      const clientToolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
      if (Array.isArray(rawToolCalls)) {
        for (const tc of rawToolCalls) {
          if (tc?.function?.name) {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = JSON.parse(tc.function.arguments || '{}');
            } catch {
              parsedArgs = {};
            }
            clientToolCalls.push({ name: tc.function.name, args: parsedArgs });
          }
        }
      }

      if (!text && clientToolCalls.length === 0) {
        console.warn(`[Groq AI] Model ${model} returned empty content and no tool calls`);
        continue;
      }

      return {
        text,
        modelUsed: `${model} (groq)`,
        tool_calls: clientToolCalls.length > 0 ? clientToolCalls : undefined,
      };
    } catch (err: any) {
      const isAbort = err?.name === 'AbortError' || err?.message?.includes('aborted');
      console.warn(`[Groq AI] Call to ${model} failed: ${isAbort ? `Timeout after ${timeoutMs}ms` : (err?.message ?? String(err))}`);
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

function buildSafeZones(zones: unknown): TrainingZones {
  const z = (zones && typeof zones === 'object' ? zones : {}) as Record<string, any>;
  const easyZone = z.easy;
  const easyPaceFormatted =
    easyZone && easyZone.min_pace && easyZone.max_pace
      ? `${easyZone.max_pace}–${easyZone.min_pace}/mi`
      : easyZone?.label ?? '7:40–8:15/mi';
  return {
    recovery: z.recovery?.label ? z.recovery : { pace_s: 540, label: '8:45–9:15/mi' },
    easy: z.easy?.label ? z.easy : { pace_s: 480, label: easyPaceFormatted },
    marathon: z.marathon?.label ? z.marathon : { pace_s: 420, label: '6:50–7:10/mi' },
    threshold: z.threshold?.label ? z.threshold : { pace_s: 385, label: '6:20–6:35/mi' },
    interval: z.interval?.label ? z.interval : { pace_s: 360, label: '5:50–6:05/mi' },
    repetition: z.repetition?.label ? z.repetition : { pace_s: 330, label: '5:15–5:30/mi' },
    rep_400m: z.rep_400m ?? '78–82s',
  };
}

function normalizeWorkoutTypeAlias(raw: unknown): WorkoutType {
  const s = String(raw ?? '').toLowerCase().trim().replace(/[\s-]+/g, '_');
  if (s === 'rest' || s === 'off' || s === 'rest_day') return 'rest';
  if (s === 'race' || s === 'time_trial') return 'race';
  if (s === 'long_run' || s === 'long') return 'long_run';
  if (s === 'recovery' || s === 'shakeout' || s === 'flush') return 'recovery';
  if (
    s === 'cross_train' ||
    s === 'cross_training' ||
    s === 'strength' ||
    s === 'cycling' ||
    s === 'bike' ||
    s === 'swim' ||
    s === 'mobility'
  ) {
    return 'cross_train';
  }
  if (
    s === 'workout' ||
    s === 'quality' ||
    s === 'quality_session' ||
    s === 'tempo' ||
    s === 'threshold' ||
    s === 'interval' ||
    s === 'intervals' ||
    s === 'speed' ||
    s === 'track' ||
    s === 'hard' ||
    s === 'harder'
  ) {
    return 'workout';
  }
  return 'easy';
}

function coerceMilesNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const m = val.match(/(\d+(?:\.\d+)?)/);
    if (m) {
      const n = parseFloat(m[1]);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

interface NormalizedMileage {
  warmup_miles: number;
  main_miles: number;
  cooldown_miles: number;
  total_miles: number;
}

/**
 * Ensures distance_miles strictly equals warmup_miles + main_miles + cooldown_miles.
 */
function normalizeWorkoutMileage(w: {
  workout_type: string;
  distance_miles?: number | string;
  warmup_miles?: number | string;
  main_miles?: number | string;
  cooldown_miles?: number | string;
  description?: string;
}): NormalizedMileage {
  const isRest = w.workout_type === 'rest';
  if (isRest) {
    return { warmup_miles: 0, main_miles: 0, cooldown_miles: 0, total_miles: 0 };
  }

  let wu = coerceMilesNumber(w.warmup_miles);
  let main = coerceMilesNumber(w.main_miles);
  let cd = coerceMilesNumber(w.cooldown_miles);
  const rawDist = coerceMilesNumber(w.distance_miles);

  if (w.workout_type === 'cross_train') {
    const d = rawDist ?? 0;
    return { warmup_miles: 0, main_miles: d, cooldown_miles: 0, total_miles: Number(d.toFixed(1)) };
  }

  const desc = w.description || '';
  if (wu === null) {
    const wuMatch = desc.match(/Warm-?up:\s*([\d.]+)\s*mi/i);
    if (wuMatch) wu = parseFloat(wuMatch[1]);
  }
  if (main === null) {
    const mainMatch = desc.match(/Main Set:\s*(?:Race\s*)?([\d.]+)\s*mi/i);
    if (mainMatch) main = parseFloat(mainMatch[1]);
  }
  if (cd === null) {
    const cdMatch = desc.match(/Cool-?down:\s*([\d.]+)\s*mi/i);
    if (cdMatch) cd = parseFloat(cdMatch[1]);
  }

  if (w.workout_type === 'race') {
    if (wu === null || wu > 3.0) wu = 1.5;
    if (cd === null || cd > 3.0) cd = 1.0;
    if (main === null) {
      const d = rawDist !== null && rawDist > 0 && rawDist <= 30 ? rawDist : 3.1;
      const STANDARD_RACE_MI = [0.5, 1.0, 2.0, 3.1, 6.2, 13.1, 26.2];
      const isBareRaceDistance = STANDARD_RACE_MI.some((r) => Math.abs(d - r) < 0.06);
      main = isBareRaceDistance || d - wu - cd <= 0 ? d : Number((d - wu - cd).toFixed(1));
    }
  } else if (w.workout_type === 'workout') {
    if (wu === null || wu > 3.0) wu = 1.5;
    if (cd === null || cd > 3.0) cd = 1.0;
    if (main === null) main = Math.max(1.5, (rawDist ?? 5.5) - wu - cd);
  } else if (w.workout_type === 'easy' || w.workout_type === 'recovery' || w.workout_type === 'long_run') {
    if (wu === null || wu > 2.0) wu = 0.5;
    if (cd === null || cd > 2.0) cd = 0.5;
    if (main === null) main = Math.max(0.5, (rawDist ?? 4.0) - wu - cd);
  } else {
    if (wu === null || wu > 2.0) wu = 0;
    if (cd === null || cd > 2.0) cd = 0;
    if (main === null) main = rawDist ?? 0;
  }

  wu = Number(wu.toFixed(1));
  main = Number(main.toFixed(1));
  cd = Number(cd.toFixed(1));
  const total = Number((wu + main + cd).toFixed(1));

  return {
    warmup_miles: wu,
    main_miles: main,
    cooldown_miles: cd,
    total_miles: total,
  };
}

/**
 * Enforces pre-race taper rules, advisory recovery guidance (never forced 0 mi rest),
 * capped auto-rest days (max 1 or 0 for no-rest), and strict mileage math, while honoring pinned athlete edits.
 */
function applyPlanGuardrails(
  schedule: Array<any>,
  health: any,
  targetRace?: { name: string; dist: string; day: string } | null,
  easyPaceFormatted: string = '7:40–8:15/mi',
  customizedDays: Record<string, DailyWorkout> = {},
  todayDayOverride?: string,
  options?: { honorExplicitIntensity?: boolean; noRestDays?: boolean }
): Array<any> {
  const todayName = normalizeDayName(todayDayOverride || getTodayDayName());

  const isPinned = (w: any) =>
    Boolean(
      w &&
        (w.is_pinned ||
          w.user_customized ||
          customizedDays[normalizeDayName(w.day, '')])
    );

  // 1. Pre-Race Taper Guardrail: 1 day before race MUST NOT be a quality workout (unless athlete pinned it)
  if (targetRace && targetRace.day) {
    const raceDayNorm = normalizeDayName(targetRace.day, 'Thursday');
    const raceIdx = DAYS_OF_WEEK.indexOf(raceDayNorm as (typeof DAYS_OF_WEEK)[number]);
    if (raceIdx !== -1) {
      const dayBeforeIdx = (raceIdx - 1 + 7) % 7;
      const dayAfterIdx = (raceIdx + 1) % 7;

      const dayBeforeName = DAYS_OF_WEEK[dayBeforeIdx];
      const dayAfterName = DAYS_OF_WEEK[dayAfterIdx];

      const dayBeforeW = raceIdx > 0 ? schedule.find((w) => normalizeDayName(w.day, '') === dayBeforeName) : undefined;
      if (dayBeforeW && !isPinned(dayBeforeW)) {
        dayBeforeW.workout_type = 'easy';
        dayBeforeW.name = 'Pre-Race Shakeout & Strides';
        dayBeforeW.warmup_miles = 0.5;
        dayBeforeW.main_miles = 1.0;
        dayBeforeW.cooldown_miles = 0.5;
        dayBeforeW.distance_miles = 2.0;
        dayBeforeW.pace_target = `${easyPaceFormatted} + 4x100m strides`;
        dayBeforeW.hr_cap = '< 140 bpm';
        dayBeforeW.description =
          '• Warmup: 0.5 mi progressive jog.\n• Main Set: 1.0 mi relaxed shakeout + 4x100m smooth neuromuscular strides.\n• Cooldown: 0.5 mi easy walk & hydration.';
        dayBeforeW.injury_prevention_note = 'Zero straining. Stay bouncy, loose, and mentally primed.';
      }

      const dayAfterW = raceIdx < 6 ? schedule.find((w) => normalizeDayName(w.day, '') === dayAfterName) : undefined;
      if (dayAfterW && !isPinned(dayAfterW)) {
        dayAfterW.workout_type = 'recovery';
        dayAfterW.name = 'Post-Race Recovery Flush';
        dayAfterW.warmup_miles = 0.5;
        dayAfterW.main_miles = 1.0;
        dayAfterW.cooldown_miles = 0.5;
        dayAfterW.distance_miles = 2.0;
        dayAfterW.pace_target = 'Slow jog or brisk walk';
        dayAfterW.hr_cap = '< 130 bpm';
        dayAfterW.description =
          '• Warmup: 0.5 mi light walk.\n• Main Set: 1.0 mi gentle recovery flush on soft surface.\n• Cooldown: 0.5 mi mobility & rehydration.';
        dayAfterW.injury_prevention_note = 'Clear metabolites and prioritize protein supercompensation.';
      }

      const raceW = schedule.find((w) => normalizeDayName(w.day, '') === raceDayNorm);
      if (raceW && !isPinned(raceW)) {
        const raceDistMi = raceDistanceMiles(targetRace.dist || '5K');
        raceW.workout_type = 'race';
        raceW.name = `${targetRace.name} — ${targetRace.dist} Race Day`;
        raceW.warmup_miles = 1.5;
        raceW.main_miles = raceDistMi;
        raceW.cooldown_miles = 1.0;
        raceW.distance_miles = Number((1.5 + raceDistMi + 1.0).toFixed(1));
        raceW.pace_target = raceW.pace_target || 'Goal Race Pace (~5:58–6:05/mi)';
        raceW.hr_cap = 'Race Effort (Max VO2)';
        raceW.description = `• Warmup: 1.5 mi progressive warm-up + dynamic drills + 4x100m strides.\n• Main Set: ${raceDistMi} mi (${targetRace.dist} Race Effort at Goal Pace).\n• Cooldown: 1.0 mi easy flush on soft surface.`;
      }

      for (let i = raceIdx + 2; i < DAYS_OF_WEEK.length; i++) {
        const w = schedule.find((x) => normalizeDayName(x.day, '') === DAYS_OF_WEEK[i]);
        if (w && !isPinned(w) && /taper|pre-?race|shakeout/i.test(String(w.name ?? ''))) {
          w.name = w.workout_type === 'rest' ? 'Post-Race Rest & Mobility' : 'Easy Aerobic Re-Entry';
        }
      }
    }
  }

  // 2. Advisory Recovery Guardrail for Today (never forces 0-mile rest; never overwrites pinned edits or explicit intensity goals)
  const isPoorRecovery = Boolean(
    health &&
      (health.hrv_status === 'LOW' ||
        health.hrv_status === 'UNBALANCED' ||
        (typeof health.hrv_last_night === 'number' && health.hrv_last_night < (health.hrv_baseline_low ?? 45)) ||
        (typeof health.sleep_score === 'number' && health.sleep_score < 60) ||
        (typeof health.sleep_hours === 'number' && health.sleep_hours < 5.5) ||
        (typeof health.body_battery === 'number' && health.body_battery < 40))
  );

  if (isPoorRecovery) {
    const todayW = schedule.find((w) => normalizeDayName(w.day, '') === todayName);
    if (
      todayW &&
      todayW.workout_type !== 'race' &&
      todayW.workout_type !== 'rest' &&
      todayW.workout_type !== 'cross_train'
    ) {
      if (isPinned(todayW) || options?.honorExplicitIntensity) {
        const note = String(todayW.injury_prevention_note ?? '');
        if (!note.includes('Advisory:')) {
          todayW.injury_prevention_note = note
            ? `${note} (Advisory: HRV ${health.hrv_last_night ?? 'low'} ms is subdued, keep effort controlled.)`
            : `Advisory: HRV ${health.hrv_last_night ?? 'low'} ms is subdued, keep effort controlled.`;
        }
      } else if (todayW.workout_type === 'workout' || todayW.workout_type === 'long_run') {
        todayW.workout_type = 'recovery';
        todayW.name = 'Easy Aerobic Recovery Run (HRV Adaptive)';
        todayW.distance_miles = 3.0;
        todayW.warmup_miles = 0.5;
        todayW.main_miles = 2.0;
        todayW.cooldown_miles = 0.5;
        todayW.pace_target = 'Easy Z2 (< 140 bpm)';
        todayW.hr_cap = '< 140 bpm';
        todayW.description =
          '• Warmup: 0.5 mi light jog + dynamic mobility.\n• Main Set: 2.0 mi conversational aerobic running. Keep heart rate strictly under 140 bpm to promote active circulation without autonomic strain.\n• Cooldown: 0.5 mi easy walk/jog + light stretching.';
        todayW.injury_prevention_note = `Overnight HRV (${health.hrv_last_night ?? 'low'} ms) is below average. Run at conversational aerobic intensity (< 140 bpm) to support active recovery.`;
        todayW.adaptation_reason = 'Adapted high-intensity session to an Easy Aerobic Recovery Run so you can run while respecting recovery markers.';
      } else if (todayW.workout_type === 'easy' || todayW.workout_type === 'recovery') {
        todayW.hr_cap = '< 140 bpm';
        todayW.injury_prevention_note = `Overnight HRV (${health.hrv_last_night ?? 'low'} ms) is below average. Keep this run strictly aerobic (HR < 140 bpm) to promote cellular recovery.`;
        todayW.adaptation_reason = 'Preserved scheduled run with gentle aerobic HR cap (< 140 bpm).';
      }
    }
  }

  const normalized = schedule.map((w) => {
    const cleanType = normalizeWorkoutTypeAlias(w.workout_type);
    const norm = normalizeWorkoutMileage({ ...w, workout_type: cleanType });
    return {
      ...w,
      day: normalizeDayName(w.day, w.day),
      workout_type: cleanType,
      warmup_miles: norm.warmup_miles,
      main_miles: norm.main_miles,
      cooldown_miles: norm.cooldown_miles,
      distance_miles: norm.total_miles,
    };
  });

  capRestDays(normalized, options?.noRestDays ? 0 : 1);
  return normalized;
}

/**
 * Safely strips markdown code fences (```json ... ```) and extracts balanced JSON payload.
 */
function extractJsonFromText(rawText: string): string {
  let cleaned = (rawText ?? '').trim();
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.replace(/^```json\s*/, '').replace(/```\s*$/, '');
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```\s*/, '').replace(/```\s*$/, '');
  }
  const jsonStart = cleaned.indexOf('{');
  const jsonEnd = cleaned.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd !== -1 && jsonEnd > jsonStart) {
    return cleaned.slice(jsonStart, jsonEnd + 1);
  }
  return cleaned;
}

/**
 * Call Gemini/Gemma models with exponential backoff retries and automatic fallback chain:
 * 1) gemma-4-26b-a4b-it -> 2) gemma-4-31b-it -> 3) gemini-3.5-flash-lite -> 4) gemini-3.1-flash-lite-preview -> 5) gemini-2.5-flash.
 * Never throws early on 429/400/503/timeouts; silently attempts each model in the chain.
 */
async function generateWithRetry(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, 'model'>,
  customAttempts?: Array<{ model: string; delayMs?: number }>,
  timeoutPerModelMs = 18000
): Promise<{ response: GenerateContentResponse; modelUsed: string }> {
  // Normalize params: if systemInstruction or thinkingConfig or responseSchema is present,
  // inline system instruction into contents to prevent 503 UNAVAILABLE on API endpoints
  const cleanParams: Omit<GenerateContentParameters, 'model'> = { ...params };
  if (cleanParams.config?.systemInstruction || cleanParams.config?.responseSchema) {
    const configCopy = { ...cleanParams.config };
    const sysText = configCopy.systemInstruction
      ? typeof configCopy.systemInstruction === 'string'
        ? configCopy.systemInstruction
        : String((configCopy.systemInstruction as any)?.parts?.[0]?.text ?? configCopy.systemInstruction)
      : null;

    delete configCopy.systemInstruction;
    delete (configCopy as any).thinkingConfig;
    delete (configCopy as any).responseMimeType;
    delete (configCopy as any).responseSchema;

    if (sysText) {
      if (typeof cleanParams.contents === 'string') {
        cleanParams.contents = `[COACHING SYSTEM INSTRUCTION]\n${sysText}\n\n[ATHLETE PROMPT]\n${cleanParams.contents}`;
      } else if (Array.isArray(cleanParams.contents)) {
        cleanParams.contents = [
          { role: 'user', parts: [{ text: `[COACHING SYSTEM INSTRUCTION]\n${sysText}` }] },
          {
            role: 'model',
            parts: [
              {
                text: 'Understood. I am your elite collegiate running coach. I will strictly follow all ground truth Garmin data, pacing, recovery metrics, and directives.',
              },
            ],
          },
          ...cleanParams.contents,
        ] as GenerateContentParameters['contents'];
      }
    }
    cleanParams.config = configCopy;
  }

  const modelChain = customAttempts ?? getModelChain().map((m) => ({ model: m, delayMs: 0 }));
  let lastErr: unknown = null;

  for (let i = 0; i < modelChain.length; i++) {
    const { model, delayMs } = modelChain[i];
    if (delayMs && delayMs > 0 && i > 0) {
      await sleep(delayMs);
    }

    try {
      console.log(`[Gemini/Gemma AI] Attempt ${i + 1}/${modelChain.length} calling model: ${model} (timeout: ${timeoutPerModelMs}ms)`);
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Timeout after ${timeoutPerModelMs}ms on ${model}`)), timeoutPerModelMs)
      );

      const generatePromise = ai.models.generateContent({
        ...cleanParams,
        model,
      });

      const response = await Promise.race([generatePromise, timeoutPromise]);
      return { response, modelUsed: model };
    } catch (err) {
      lastErr = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(`[Gemini/Gemma AI] Attempt ${i + 1} with ${model} failed: ${errMsg.slice(0, 120)}`);
      // Never throw early on attempt 0 or 429/400/500/503. Silently continue to next model in the fallback chain!
    }
  }

  throw lastErr ?? new Error('All Gemini/Gemma models failed or timed out.');
}

// ── Garmlink MCP OAuth 2.1 + PKCE + Streamable HTTP Router ─────────────────
const garmlinkHandle = createGarmlinkRouter({
  mcpUrl: GARMLINK_MCP_URL,
  sessionEncryptionSecret: process.env.GARMLINK_SESSION_SECRET,
  envAccessToken: process.env.GARMLINK_ACCESS_TOKEN,
  isOwner,
  getLocalBridgeData: (kind) => getLocalGarminBridgeData(kind),
  discoverLocalMcpTools: () => discoverLocalMcpTools(),
  hasLocalDb: () => fs.existsSync('/home/ephraimyourek98/racekit/data/racekit.db'),
});

/**
 * Compact, prompt-ready summary of every live Garmin metric synced for this athlete.
 * Only lists values that were actually measured (no placeholders).
 */
function buildLiveMetricsSummary(health: any, fitness: any, prs: any): string {
  const lines: string[] = [];
  const fmt = (sec: number) => {
    const s = Math.round(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
  };
  if (fitness?.vo2max != null) {
    lines.push(`- True VDOT (from verified race PRs): ${fitness.vo2max}${fitness.critical_speed_pace ? ` | Critical Speed: ${fitness.critical_speed_pace}` : ''}`);
  }
  if (Array.isArray(prs) && prs.length > 0) {
    lines.push(
      `- Verified running PRs: ${prs
        .filter((p: any) => p && p.label && Number(p.time_s) > 0)
        .map((p: any) => `${p.label} ${fmt(Number(p.time_s))} (${p.date ?? 'n/a'})`)
        .join(', ')}`
    );
  }
  const h = health ?? {};
  if (h.longest_run_m) lines.push(`- Longest Run PR: ${(h.longest_run_m / 1609.344).toFixed(2)} mi`);
  const gp = h.garmin_race_predictions;
  if (gp) {
    const parts = [
      gp.time_5k_s ? `5K ${fmt(gp.time_5k_s)}` : '',
      gp.time_10k_s ? `10K ${fmt(gp.time_10k_s)}` : '',
      gp.time_half_s ? `Half ${fmt(gp.time_half_s)}` : '',
      gp.time_marathon_s ? `Marathon ${fmt(gp.time_marathon_s)}` : '',
    ].filter(Boolean);
    if (parts.length) lines.push(`- Garmin Watch Race Predictions: ${parts.join(', ')}`);
  }
  const rd = h.readiness;
  if (rd && rd.score != null) {
    const f = rd.factors ?? {};
    lines.push(
      `- Training Readiness: ${rd.score}/100${rd.level ? ` (${rd.level})` : ''}${rd.feedback ? ` — ${rd.feedback}` : ''}${
        rd.recovery_hours != null ? ` | Recovery time remaining: ${rd.recovery_hours} h` : ''
      } | Factors: sleep ${f.sleep_score_pct ?? '—'}%, recovery ${f.recovery_pct ?? '—'}%, HRV ${f.hrv_pct ?? '—'}%, sleep history ${f.sleep_history_pct ?? '—'}%, stress history ${f.stress_history_pct ?? '—'}%, ACWR ${f.acwr_pct ?? '—'}%`
    );
  }
  if (h.lthr_bpm != null || h.running_ftp_w != null) {
    lines.push(
      `- Lactate Threshold: ${h.lthr_bpm != null ? `${h.lthr_bpm} bpm` : '—'} | Running FTP: ${
        h.running_ftp_w != null ? `${h.running_ftp_w} W` : '—'
      }${h.running_ftp_wkg != null ? ` (${h.running_ftp_wkg} W/kg)` : ''}`
    );
  }
  if (h.hrv_last_night != null) {
    lines.push(`- HRV: ${h.hrv_last_night} ms last night vs baseline ${h.hrv_baseline_low ?? '—'}–${h.hrv_baseline_high ?? '—'} ms (${h.hrv_status ?? '—'})`);
  }
  if (h.sleep_hours != null || h.sleep_score != null) {
    lines.push(`- Sleep: ${h.sleep_hours ?? '—'} h, score ${h.sleep_score ?? '—'}/100`);
  }
  if (h.spo2_avg != null || h.spo2_avg_sleep != null) {
    lines.push(`- SpO2: avg ${h.spo2_avg ?? '—'}%, sleep avg ${h.spo2_avg_sleep ?? '—'}%, latest ${h.spo2_latest ?? '—'}%`);
  }
  if (h.stress_avg != null) lines.push(`- Stress: avg ${h.stress_avg}, max ${h.stress_max ?? '—'}`);
  if (h.respiration_avg_sleep != null) {
    lines.push(`- Respiration: ${h.respiration_avg_sleep} brpm asleep, ${h.respiration_avg_waking ?? '—'} brpm awake`);
  }
  if (h.steps != null) lines.push(`- Steps today: ${h.steps}${h.step_goal ? ` / ${h.step_goal} goal` : ''}`);
  if (h.intensity_weekly_total != null) {
    lines.push(`- Intensity minutes this week: ${h.intensity_weekly_total}${h.intensity_week_goal ? ` / ${h.intensity_week_goal} goal` : ''}`);
  }
  if (h.fitness_age != null) lines.push(`- Fitness Age: ${h.fitness_age}`);
  return lines.length > 0 ? lines.join('\n') : '- No live Garmin metrics synced yet.';
}

// ── Express Application ────────────────────────────────────────────────────

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '512kb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    gemini_configured: Boolean(
      process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
    ),
    garmlink_endpoint: GARMLINK_MCP_URL,
    server_time: new Date().toISOString(),
  });
});

// ── Race-Time Weather Forecast & Archive Proxy (Open-Meteo) ────────────────

app.get('/api/weather', async (req: Request, res: Response) => {
  const lat = Number(req.query.lat ?? 39.6079);
  const lon = Number(req.query.lon ?? -75.7369);
  const raceDateRaw = typeof req.query.date === 'string' ? req.query.date.trim() : '';
  const raceTimeRaw = typeof req.query.time === 'string' ? req.query.time.trim() : '08:00';

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    res.status(400).json({ error: 'Invalid latitude or longitude bounds.' });
    return;
  }

  if (raceDateRaw && !/^\d{4}-\d{2}-\d{2}$/.test(raceDateRaw)) {
    res.status(400).json({ error: 'date must be formatted as YYYY-MM-DD.' });
    return;
  }

  const timeMatch = raceTimeRaw.match(/^(\d{1,2}):(\d{2})$/);
  const targetHour = timeMatch
    ? Math.max(0, Math.min(23, Number(timeMatch[1])))
    : 8;
  const targetMin = timeMatch ? Math.max(0, Math.min(59, Number(timeMatch[2]))) : 0;
  const roundedHour = targetMin >= 30 ? Math.min(23, targetHour + 1) : targetHour;

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    // Case A: No date specified -> fetch live current conditions
    if (!raceDateRaw) {
      const url = new URL('https://api.open-meteo.com/v1/forecast');
      url.searchParams.set('latitude', lat.toFixed(4));
      url.searchParams.set('longitude', lon.toFixed(4));
      url.searchParams.set(
        'current',
        'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,weather_code'
      );
      url.searchParams.set('temperature_unit', 'fahrenheit');
      url.searchParams.set('wind_speed_unit', 'mph');
      url.searchParams.set('timezone', 'auto');

      const upstream = await fetch(url.toString(), { signal: controller.signal });
      clearTimeout(timeout);
      if (!upstream.ok) {
        res.status(502).json({ error: `Open-Meteo returned HTTP ${upstream.status}` });
        return;
      }

      const data = (await upstream.json()) as {
        timezone_abbreviation?: string;
        current?: {
          time?: string;
          temperature_2m?: number;
          relative_humidity_2m?: number;
          wind_speed_10m?: number;
          wind_direction_10m?: number;
          weather_code?: number;
        };
      };
      const cur = data.current ?? {};
      const code = Number(cur.weather_code ?? 0);
      const deg = cur.wind_direction_10m != null ? Math.round(Number(cur.wind_direction_10m)) : null;

      res.json({
        temp_f: Math.round(Number(cur.temperature_2m ?? 50)),
        humidity: Math.round(Number(cur.relative_humidity_2m ?? 50)),
        wind_mph: Math.round(Number(cur.wind_speed_10m ?? 0)),
        wind_deg: deg,
        wind_compass: degreesToCompass(deg),
        weather_code: code,
        condition_label: describeWmoWeather(code),
        target_datetime: cur.time ?? new Date().toISOString().slice(0, 16),
        timezone_abbr: data.timezone_abbreviation ?? 'Local',
        source: 'current',
      });
      return;
    }

    // Case B: Specific race date & start time requested
    const todayUtc = new Date();
    todayUtc.setUTCHours(0, 0, 0, 0);
    const requestedDate = new Date(`${raceDateRaw}T00:00:00Z`);
    const diffDays = Math.round((requestedDate.getTime() - todayUtc.getTime()) / 86400000);

    let queryDate = raceDateRaw;
    let useArchive = false;
    let source: 'hourly_forecast' | 'historical_actual' | 'historical_reference' = 'hourly_forecast';
    let note: string | undefined;

    if (diffDays < 0) {
      useArchive = true;
      source = 'historical_actual';
      note = 'Historical recorded weather for this past race date and time.';
    } else if (diffDays > 15) {
      useArchive = true;
      source = 'historical_reference';
      const refYear = requestedDate.getUTCFullYear() - 1;
      queryDate = `${refYear}-${raceDateRaw.slice(5)}`;
      note = `Race is ${diffDays} days away (beyond 16-day forecast range). Showing historical weather from ${queryDate} as a seasonal reference.`;
    }

    const baseUrl = useArchive
      ? 'https://archive-api.open-meteo.com/v1/archive'
      : 'https://api.open-meteo.com/v1/forecast';

    const url = new URL(baseUrl);
    url.searchParams.set('latitude', lat.toFixed(4));
    url.searchParams.set('longitude', lon.toFixed(4));
    url.searchParams.set('start_date', queryDate);
    url.searchParams.set('end_date', queryDate);
    url.searchParams.set(
      'hourly',
      'temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m,weather_code'
    );
    url.searchParams.set('temperature_unit', 'fahrenheit');
    url.searchParams.set('wind_speed_unit', 'mph');
    url.searchParams.set('timezone', 'auto');

    const upstream = await fetch(url.toString(), { signal: controller.signal });
    clearTimeout(timeout);
    if (!upstream.ok) {
      res.status(502).json({ error: `Open-Meteo returned HTTP ${upstream.status}` });
      return;
    }

    const data = (await upstream.json()) as {
      timezone_abbreviation?: string;
      hourly?: {
        time?: string[];
        temperature_2m?: number[];
        relative_humidity_2m?: number[];
        wind_speed_10m?: number[];
        wind_direction_10m?: number[];
        weather_code?: number[];
      };
    };

    const hourly = data.hourly;
    const times = hourly?.time ?? [];
    if (times.length === 0) {
      res.status(404).json({ error: 'No hourly weather data available for the selected date.' });
      return;
    }

    const targetHourStr = `${queryDate}T${String(roundedHour).padStart(2, '0')}:00`;
    let idx = times.findIndex((t) => t === targetHourStr);
    if (idx === -1) idx = Math.min(roundedHour, times.length - 1);

    const temp = Number(hourly?.temperature_2m?.[idx] ?? 50);
    const humid = Number(hourly?.relative_humidity_2m?.[idx] ?? 50);
    const wind = Number(hourly?.wind_speed_10m?.[idx] ?? 0);
    const degRaw = hourly?.wind_direction_10m?.[idx];
    const deg = degRaw != null && Number.isFinite(Number(degRaw)) ? Math.round(Number(degRaw)) : null;
    const code = Number(hourly?.weather_code?.[idx] ?? 0);

    res.json({
      temp_f: Math.round(temp),
      humidity: Math.round(humid),
      wind_mph: Math.round(wind),
      wind_deg: deg,
      wind_compass: degreesToCompass(deg),
      weather_code: code,
      condition_label: describeWmoWeather(code),
      target_datetime: `${raceDateRaw} ${String(targetHour).padStart(2, '0')}:${String(targetMin).padStart(2, '0')}`,
      timezone_abbr: data.timezone_abbreviation ?? 'Local',
      source,
      note,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Weather lookup failed';
    res.status(502).json({ error: `Weather unavailable: ${message}` });
  }
});

// ── Garmlink MCP OAuth 2.1 + PKCE + Sync Routes ────────────────────────────
app.use(garmlinkHandle.router);

app.post('/api/owner/verify-passcode', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  if (isOwnerRateLimited(clientIp)) {
    res.status(429).json({ ok: false, error: 'Too many passcode attempts. Try again in 15 minutes.' });
    return;
  }
  const { passcode } = req.body as { passcode?: string };
  if (isValidOwnerPasscode(passcode)) {
    ownerVerifyAttempts.delete(clientIp);
    res.json({ ok: true, is_owner: true });
  } else {
    res.status(401).json({ ok: false, error: 'Incorrect owner passcode.' });
  }
});

app.get('/api/garmlink/activities', (req: Request, res: Response) => {
  if (!isOwner(req)) {
    res.json([]);
    return;
  }
  const localData = getLocalGarminBridgeData('activities');
  res.json(localData ?? DEFAULT_GARMLINK_ACTIVITIES);
});

app.get('/api/garmlink/health', (req: Request, res: Response) => {
  if (!isOwner(req)) {
    res.json([]);
    return;
  }
  const localData = getLocalGarminBridgeData('health');
  res.json(localData ?? [DEFAULT_GARMLINK_HEALTH]);
});

app.get('/api/garmlink/prs', (req: Request, res: Response) => {
  if (!isOwner(req)) {
    res.json([]);
    return;
  }
  const localData = getLocalGarminBridgeData('prs');
  res.json(localData ?? VERIFIED_PR_EFFORTS);
});

app.get('/api/garmlink/gear', (req: Request, res: Response) => {
  if (!isOwner(req)) {
    res.json([]);
    return;
  }
  const localData = getLocalGarminBridgeData('gear');
  res.json(localData ?? []);
});

// ── Direct Download Endpoints for Athlete Exports ─────────────────────────
app.get('/api/download/:file', (req: Request, res: Response) => {
  const allowed = [
    'racekit-training-calendar.ics',
    'racekit-5k-race-day.tcx',
    'racekit-telemetry-dossier.json',
    'racekit-source-bundle.zip',
    'RACEKIT_FULL_CODEBASE_FOR_FABLE.md',
    'RACEKIT_FULL_CODEBASE_FOR_FABLE.txt',
    'racekit-fable-package.zip',
  ];
  const file = req.params.file;
  if (!allowed.includes(file)) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  const filePath = path.join(
    '/home/ephraimyourek98/.gemini/antigravity/brain/b3cb27ab-c4eb-436b-8dca-0316cac7161f/downloads',
    file
  );
  if (fs.existsSync(filePath)) {
    res.download(filePath, file);
  } else {
    res.status(404).json({ error: 'File not found on disk' });
  }
});

// ── Gemini AI Full 7-Day Training Plan Generator ───────────────────────────

app.post('/api/ai/generate-plan', async (req: Request, res: Response) => {
  try {
    const {
      focus_id,
      focus_label,
      custom_goal,
      today_day,
      target_race,
      customized_days,
      pinned_workouts,
      activities,
      health,
      fitness,
      zones,
      prs,
    } = req.body as Record<string, unknown>;

    const safeZones = buildSafeZones(zones);
    const easyPaceFormatted = safeZones.easy.label;
    const todayDay = normalizeDayName(typeof today_day === 'string' ? today_day : getTodayDayName(), getTodayDayName());
    const remainingDays = getRemainingDaysOfWeek(todayDay);

    const customMap: Record<string, DailyWorkout> = {};
    if (customized_days && typeof customized_days === 'object') {
      for (const [k, v] of Object.entries(customized_days as Record<string, DailyWorkout>)) {
        if (v && typeof v === 'object') {
          const dKey = normalizeDayName(v.day || k, '');
          if (dKey) customMap[dKey] = { ...v, day: dKey, is_pinned: true, user_customized: true };
        }
      }
    }
    if (Array.isArray(pinned_workouts)) {
      for (const pw of pinned_workouts as DailyWorkout[]) {
        if (pw && typeof pw === 'object' && pw.day) {
          const dKey = normalizeDayName(pw.day, '');
          if (dKey) customMap[dKey] = { ...pw, day: dKey, is_pinned: true, user_customized: true };
        }
      }
    }

    const customGoalStr = String(custom_goal ?? '');
    const wantsNoRestDays = /\b(no\s+rest(?:\s+days?)?|zero\s+rest|0\s+rest|no\s+off\s+days?|no\s+days?\s+off|run\s+every\s*day|every\s*day|all\s*7\s*days)\b/i.test(
      customGoalStr
    );
    const goalParsed = customGoalStr.trim() ? parseDayTargetedPrompt(customGoalStr, todayDay, safeZones) : null;
    const explicitDayMentionInGoal = /\b(monday|mon|tuesday|tues?|wednesday|wed|thursday|thu(?:rs?)?|friday|fri|saturday|sat|sunday|sun|today|tomorrow)\b/i.test(
      customGoalStr
    );
    const wantsExplicitIntensity =
      Boolean(
        /\b(hard(?:er)?|quality|tempo|threshold|interval|intervals|speed|track|progression|intense|tougher|no\s+recovery|no\s+downgrade)\b/i.test(
          customGoalStr
        )
      ) || Boolean(goalParsed?.isTargeted && goalParsed.workout_type === 'workout');

    const systemInstruction = `You are an elite collegiate middle-distance & cross-country running coach inside RaceKit.
Build a tailored remaining-week running plan strictly for these remaining days of the current week: ${remainingDays.join(', ')} (Today is ${todayDay}; DO NOT include days earlier in the week than ${todayDay}).

Coaching Rules:
- Only reference watch activities or health metrics that are actually present in the context.
- Enforce strict Zone 2 aerobic discipline on easy days (< 145 bpm) and constrain easy/recovery/long runs to VDOT Easy pace (${easyPaceFormatted}).
- NEVER force 0.0-mile rest days or convert scheduled runs into mandatory rest days. Cap automatic rest days at 1 (0 if user requests no rest days or daily running).
- Strictly preserve any athlete-pinned workouts (${Object.keys(customMap).join(', ') || 'None'}).
- Valid workout_type values: EXACTLY one of "easy", "workout", "long_run", "recovery", "rest", "race", "cross_train".
- Return schedule entries ONLY for: ${remainingDays.join(', ')}.`;

    const prompt = `Create a remaining-week training plan for ${remainingDays.join(', ')}. Return ONLY a single valid JSON object (no markdown, no other text):
{
  "title": "Title of Plan",
  "target_race": "Target race or goal",
  "aerobic_deficit_focus": "Specific focus on low aerobic shortage",
  "schedule": [
    {
      "day": "${todayDay}",
      "name": "Workout Name",
      "workout_type": "easy",
      "warmup_miles": 0.5,
      "main_miles": 3.5,
      "cooldown_miles": 0.5,
      "distance_miles": 4.5,
      "pace_target": "${easyPaceFormatted}",
      "hr_cap": "< 145 bpm",
      "description": "Workout details",
      "injury_prevention_note": "Recovery tip"
    }
  ]
}

TODAY: ${todayDay}
REMAINING DAYS ONLY: ${remainingDays.join(', ')}
SELECTED FOCUS: ${String(focus_label ?? focus_id ?? 'Track Mid-Distance')}
CUSTOM ATHLETE INSTRUCTIONS: ${customGoalStr || 'None provided'}
ATHLETE-PINNED DAYS (DO NOT OVERWRITE): ${JSON.stringify(customMap)}
TARGET RACE: ${JSON.stringify(target_race ?? null)}

ATHLETE FITNESS & VDOT ZONES:
${JSON.stringify({ fitness, zones: safeZones }, null, 2)}

LIVE GARMIN METRICS:
${buildLiveMetricsSummary(health, fitness, prs)}

SYNCED WATCH HEALTH SNAPSHOT:
${JSON.stringify(health ?? null, null, 2)}

SYNCED RECENT WATCH ACTIVITIES:
${JSON.stringify(Array.isArray(activities) ? activities.slice(0, 14) : [], null, 2)}`;

    let rawText = '';
    let usedModel = '';

    try {
      const groqRes = await callGroqChat(
        [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: prompt },
        ],
        { timeoutMs: 8000, jsonMode: true }
      );
      if (groqRes && groqRes.text) {
        rawText = groqRes.text.trim();
        usedModel = groqRes.modelUsed;
      }
    } catch (groqErr) {
      console.warn('[AI Plan] Primary Groq call failed, trying backup chain:', groqErr);
    }

    if (!rawText) {
      try {
        const ai = getGeminiClient();
        const { response, modelUsed } = await generateWithRetry(
          ai,
          {
            contents: prompt,
            config: { systemInstruction },
          },
          undefined,
          8000
        );
        rawText = (response.text ?? '').trim();
        usedModel = modelUsed;
      } catch (geminiErr) {
        console.warn('[AI Plan] All Gemini/Gemma backup models failed or timed out:', geminiErr);
      }
    }

    let parsed: {
      title?: string;
      target_race?: string;
      aerobic_deficit_focus?: string;
      schedule?: Array<Record<string, any>>;
    } | null = null;

    if (rawText) {
      try {
        const cleaned = extractJsonFromText(rawText);
        parsed = JSON.parse(cleaned);
      } catch (parseErr) {
        console.warn('[AI Plan] JSON parse failed, falling back to deterministic engine:', parseErr);
      }
    }

    const safeFocus = (focus_id as TrainingFocusId) || 'track_mid';
    const baseFallbackPlan = generateTrainingPlan(
      safeFocus,
      safeZones,
      target_race as { name: string; dist: string; day: string } | null
    );

    const assembleRemainingSchedule = (candidateList: any[]): DailyWorkout[] => {
      const byDay = new Map<string, any>();
      for (const fallbackItem of baseFallbackPlan.schedule) {
        const dKey = normalizeDayName(fallbackItem.day, '');
        if (dKey) byDay.set(dKey, { ...fallbackItem, day: dKey });
      }
      for (const item of candidateList) {
        if (!item || typeof item !== 'object') continue;
        const dKey = normalizeDayName(item.day, '');
        if (dKey) {
          byDay.set(dKey, { ...item, day: dKey });
        }
      }

      if (goalParsed && goalParsed.isTargeted && (explicitDayMentionInGoal || candidateList.length === 0)) {
        const targetDayKey = normalizeDayName(goalParsed.day, '');
        if (targetDayKey && !customMap[targetDayKey] && !(wantsNoRestDays && goalParsed.workout_type === 'rest')) {
          const existing = byDay.get(targetDayKey);
          const shouldUpgrade =
            candidateList.length === 0 ||
            (goalParsed.workout_type === 'workout' &&
              existing &&
              (existing.workout_type === 'easy' || existing.workout_type === 'recovery' || existing.workout_type === 'rest'));
          if (!existing || shouldUpgrade || explicitDayMentionInGoal) {
            byDay.set(targetDayKey, {
              day: targetDayKey,
              name: goalParsed.name,
              workout_type: goalParsed.workout_type,
              warmup_miles: goalParsed.warmup_miles,
              main_miles: goalParsed.main_miles,
              cooldown_miles: goalParsed.cooldown_miles,
              distance_miles: goalParsed.distance_miles,
              pace_target: goalParsed.pace_target,
              hr_cap: goalParsed.hr_cap,
              description: goalParsed.description,
              injury_prevention_note: goalParsed.injury_prevention_note,
              adaptation_reason: goalParsed.reason,
              ai_generated: true,
            });
          }
        }
      }

      if (wantsExplicitIntensity && !customMap[todayDay]) {
        const todayEntry = byDay.get(todayDay);
        if (
          todayEntry &&
          (todayEntry.workout_type === 'easy' || todayEntry.workout_type === 'recovery' || todayEntry.workout_type === 'rest')
        ) {
          const upgraded = parseDayTargetedPrompt(`quality workout on ${todayDay}`, todayDay, safeZones);
          byDay.set(todayDay, {
            day: todayDay,
            name: upgraded.name,
            workout_type: upgraded.workout_type,
            warmup_miles: upgraded.warmup_miles,
            main_miles: upgraded.main_miles,
            cooldown_miles: upgraded.cooldown_miles,
            distance_miles: upgraded.distance_miles,
            pace_target: upgraded.pace_target,
            hr_cap: upgraded.hr_cap,
            description: upgraded.description,
            injury_prevention_note: upgraded.injury_prevention_note,
            adaptation_reason: `Quality session scheduled for ${todayDay} per plan goal.`,
            ai_generated: true,
          });
        }
      }

      for (const dKey of remainingDays) {
        if (customMap[dKey]) {
          byDay.set(dKey, { ...customMap[dKey], day: dKey });
        }
      }

      const remainingList = remainingDays.map((d) => byDay.get(d)).filter(Boolean);
      const guarded = applyPlanGuardrails(
        remainingList,
        health,
        target_race as any,
        easyPaceFormatted,
        customMap,
        todayDay,
        { honorExplicitIntensity: wantsExplicitIntensity, noRestDays: wantsNoRestDays }
      );

      if (wantsNoRestDays) {
        for (let idx = 0; idx < guarded.length; idx++) {
          const w = guarded[idx];
          const dKey = normalizeDayName(w.day, w.day);
          const customIsRest = customMap[dKey]?.workout_type === 'rest';
          if (w.workout_type === 'rest' && !customIsRest) {
            guarded[idx] = {
              day: dKey,
              name: 'Easy Aerobic Base Run',
              workout_type: 'easy',
              warmup_miles: 0.5,
              main_miles: 3.5,
              cooldown_miles: 0.5,
              distance_miles: 4.5,
              pace_target: `${easyPaceFormatted} (Conversational Aerobic)`,
              hr_cap: '135–150 bpm',
              description:
                '• Warmup: 0.5 mi light jog.\n• Main Set: 3.5 mi steady conversational running (zero-rest plan request).\n• Cooldown: 0.5 mi easy walk + mobility.',
              injury_prevention_note: 'Run relaxed and keep effort strictly conversational across consecutive active days.',
              adaptation_reason: 'Replaced rest day with active Easy Run per no-rest-days preference.',
              ai_generated: true,
            };
          }
        }
        capRestDays(guarded, 0);
      } else if (/\b(2|two|3|three|4|four)\s+(full\s+|complete\s+)?(rest|off)\s+days?\b/i.test(customGoalStr)) {
        for (const w of guarded) {
          if (w.workout_type === 'rest' && !w.adaptation_reason) {
            w.adaptation_reason = 'Rest day requested by athlete.';
          }
        }
        capRestDays(guarded, 2);
      } else {
        capRestDays(guarded, 1);
      }

      return filterRemainingSchedule(
        guarded.map((w) => {
          const dKey = normalizeDayName(w.day, w.day);
          return customMap[dKey] ? { ...customMap[dKey], day: dKey } : w;
        }),
        todayDay
      );
    };

    if (!parsed || !Array.isArray(parsed.schedule) || parsed.schedule.length === 0) {
      console.log('[AI Plan] Falling back to deterministic local training plan engine (remaining days only)');
      const guardedSchedule = assembleRemainingSchedule([]);
      const totalWeekly = Number(
        guardedSchedule.reduce((acc, w) => acc + (w.workout_type === 'rest' ? 0 : Number(w.distance_miles) || 0), 0).toFixed(1)
      );

      res.json({
        plan: {
          ...baseFallbackPlan,
          weekly_mileage: totalWeekly,
          schedule: guardedSchedule,
          honor_explicit_intensity: wantsExplicitIntensity,
          no_rest_days: wantsNoRestDays,
          ai_generated: true,
          generated_at: new Date().toISOString(),
          model_used: 'local-engine',
          source: 'local-engine',
        },
      });
      return;
    }

    const sanitizedAiItems = parsed.schedule.map((w) => {
      const cleanType = normalizeWorkoutTypeAlias(w.workout_type);
      let paceTarget = String(w.pace_target || '');
      const isBaseOrRecovery =
        cleanType === 'easy' || cleanType === 'recovery' || cleanType === 'long_run';
      if (
        isBaseOrRecovery &&
        (/\b6:[0-5][0-9]\b/.test(paceTarget) ||
          /\b7:0[0-9]\b/.test(paceTarget) ||
          /\b7:1[0-9]\b/.test(paceTarget))
      ) {
        paceTarget = easyPaceFormatted;
      }
      return {
        ...w,
        workout_type: cleanType,
        pace_target: paceTarget,
        ai_generated: true,
      };
    });

    const finalRemainingSchedule = assembleRemainingSchedule(sanitizedAiItems);
    const weeklyMileage = Number(
      finalRemainingSchedule.reduce((acc, w) => acc + (w.workout_type === 'rest' ? 0 : Number(w.distance_miles) || 0), 0).toFixed(1)
    );

    res.json({
      plan: {
        focus_id: String(focus_id ?? 'track_mid'),
        title: parsed.title || baseFallbackPlan.title,
        target_race: parsed.target_race || baseFallbackPlan.target_race,
        weekly_mileage: weeklyMileage,
        aerobic_deficit_focus: parsed.aerobic_deficit_focus || baseFallbackPlan.aerobic_deficit_focus,
        schedule: finalRemainingSchedule,
        honor_explicit_intensity: wantsExplicitIntensity,
        no_rest_days: wantsNoRestDays,
        ai_generated: true,
        generated_at: new Date().toISOString(),
        model_used: usedModel || 'local-engine',
        source: usedModel ? undefined : 'local-engine',
      },
    });
  } catch (outerErr) {
    console.error('[AI Plan] Unexpected error, returning deterministic fallback:', outerErr);
    const safeFocus = ((req.body?.focus_id as TrainingFocusId) || 'track_mid');
    const safeZones = buildSafeZones(req.body?.zones);
    const todayDay = normalizeDayName(
      typeof req.body?.today_day === 'string' ? req.body.today_day : getTodayDayName()
    );
    const customGoalStr = String(req.body?.custom_goal ?? '');
    const wantsNoRestDays = /\b(no\s+rest(?:\s+days?)?|zero\s+rest|0\s+rest|no\s+off\s+days?|run\s+every\s*day|every\s*day)\b/i.test(
      customGoalStr
    );
    const fallbackPlan = generateTrainingPlan(
      safeFocus,
      safeZones,
      (req.body?.target_race as any) ?? null
    );
    const remaining = filterRemainingSchedule(fallbackPlan.schedule, todayDay);
    capRestDays(remaining, wantsNoRestDays ? 0 : 1);
    const weeklyMileage = Number(
      remaining.reduce((acc, w) => acc + (w.workout_type === 'rest' ? 0 : Number(w.distance_miles) || 0), 0).toFixed(1)
    );
    res.json({
      plan: {
        ...fallbackPlan,
        weekly_mileage: weeklyMileage,
        schedule: remaining,
        no_rest_days: wantsNoRestDays,
        ai_generated: true,
        generated_at: new Date().toISOString(),
        model_used: 'local-engine',
        source: 'local-engine',
      },
    });
  }
});

// ── Gemini AI Single Workout Generator ─────────────────────────────────────

app.post('/api/ai/generate-workout', async (req: Request, res: Response) => {
  try {
    const { day, goal_prompt, today_day, activities, health, fitness, zones, current_plan, prs } =
      req.body as Record<string, unknown>;

    if (!goal_prompt || typeof goal_prompt !== 'string' || !goal_prompt.trim()) {
      res.status(400).json({ error: 'Describe the workout you want built for this day.' });
      return;
    }

    const safeZones = buildSafeZones(zones);
    const requestedDay = normalizeDayName(
      String(day || today_day || getTodayDayName()),
      getTodayDayName()
    );

    const systemInstruction = `You are an elite running coach inside RaceKit.
Create a single, concrete, watch-ready workout for ${requestedDay} based on the athlete's request, synced watch data, VDOT pace zones, and Critical Speed.
Include exact warm-up, main set paces, rest intervals, cooldown, HR cap, and an injury-prevention cue.

CRITICAL DIRECTIVE ON USER INTENT:
1. ALWAYS honor the athlete's requested intensity and category:
   - "harder workout", "quality session", "tempo", "threshold", "intervals", "track", "speed", "hills", "fartlek" -> workout_type MUST be "workout".
   - "race", "5K race", "run for pie 5k", "time trial" -> workout_type MUST be "race".
   - "long run" -> workout_type MUST be "long_run".
   - "cross-train", "cycling", "swim", "strength" -> workout_type MUST be "cross_train".
   - "rest day", "off" -> workout_type MUST be "rest".
2. NEVER downgrade an athlete's explicit workout/race request into an Easy Recovery Run just because today's HRV is low.`;

    const zoneSummary = `VDOT: ${(fitness as any)?.vo2max ?? 'unknown'} | Easy: ${safeZones.easy.label} | Threshold: ${safeZones.threshold.label} | Interval: ${safeZones.interval.label}`;
    const recoverySummary = health
      ? `HRV: ${(health as any).hrv_last_night ?? 32}ms (${(health as any).hrv_status ?? 'LOW'}), Sleep: ${(health as any).sleep_hours ?? 6.5}h, Battery: ${(health as any).body_battery ?? 55}`
      : 'No recovery telemetry synced';
    const targetRaceStr = (current_plan as any)?.target_race?.name
      ? `${(current_plan as any).target_race.name} (${(current_plan as any).target_race.dist}) on ${(current_plan as any).target_race.day}`
      : 'None';

    const prompt = `Build a single watch-ready workout for ${requestedDay}.
Return ONLY a valid JSON object with keys:
- "name": short workout title
- "workout_type": "easy" | "workout" | "long_run" | "recovery" | "rest" | "race" | "cross_train"
- "warmup_miles": number
- "main_miles": number
- "cooldown_miles": number
- "distance_miles": number (MUST equal warmup_miles + main_miles + cooldown_miles)
- "pace_target": string
- "hr_cap": string
- "description": 3 concise structured lines (• Warmup / • Main Set / • Cooldown)
- "injury_prevention_note": short recovery or form cue
- "reason": concise rationale

USER REQUEST: ${goal_prompt.trim()}
ATHLETE PACES: ${zoneSummary}
RECOVERY SNAPSHOT: ${recoverySummary}
LIVE GARMIN METRICS:
${buildLiveMetricsSummary(health, fitness, prs)}
TARGET RACE: ${targetRaceStr}`;

    let responseText = '';
    let usedModel = '';

    try {
      const groqRes = await callGroqChat(
        [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: prompt },
        ],
        { timeoutMs: 8000, jsonMode: true }
      );
      if (groqRes && groqRes.text) {
        responseText = groqRes.text.trim();
        usedModel = groqRes.modelUsed;
      }
    } catch (groqErr) {
      console.warn('[AI Workout] Primary Groq call failed, trying backup chain:', groqErr);
    }

    if (!responseText) {
      try {
        const ai = getGeminiClient();
        const { response, modelUsed } = await generateWithRetry(
          ai,
          {
            contents: prompt,
            config: { systemInstruction },
          },
          undefined,
          8000
        );
        responseText = (response.text ?? '').trim();
        usedModel = modelUsed;
      } catch (genErr) {
        console.warn('[AI Workout] All Gemini/Gemma backup models failed or unavailable:', genErr);
      }
    }

    let parsed: {
      name: string;
      workout_type: WorkoutType;
      distance_miles?: number;
      warmup_miles?: number;
      main_miles?: number;
      cooldown_miles?: number;
      pace_target: string;
      hr_cap: string;
      description: string;
      injury_prevention_note: string;
      reason: string;
    } | null = null;

    if (responseText) {
      try {
        const cleaned = extractJsonFromText(responseText);
        const rawJson = JSON.parse(cleaned);
        if (rawJson && typeof rawJson === 'object') {
          parsed = {
            ...rawJson,
            workout_type: normalizeWorkoutTypeAlias(rawJson.workout_type),
          };
        }
      } catch (parseErr) {
        console.warn('[AI Workout] JSON parse failed, falling back to smart parser:', parseErr);
      }
    }

    const smartParsed = parseDayTargetedPrompt(goal_prompt, requestedDay, safeZones);

    if (!parsed || !parsed.name || !parsed.workout_type) {
      usedModel = 'local-engine';
      parsed = {
        name: smartParsed.name,
        workout_type: smartParsed.workout_type,
        warmup_miles: smartParsed.warmup_miles,
        main_miles: smartParsed.main_miles,
        cooldown_miles: smartParsed.cooldown_miles,
        distance_miles: smartParsed.distance_miles,
        pace_target: smartParsed.pace_target,
        hr_cap: smartParsed.hr_cap,
        description: smartParsed.description,
        injury_prevention_note: smartParsed.injury_prevention_note,
        reason: smartParsed.reason,
      };
    } else if (
      ((smartParsed.workout_type === 'workout' || smartParsed.workout_type === 'cross_train') &&
        (parsed.workout_type === 'easy' || parsed.workout_type === 'recovery' || parsed.workout_type === 'rest')) ||
      (smartParsed.workout_type !== 'rest' &&
        parsed.workout_type === 'rest' &&
        /\b(no\s+rest|run|miles?|mi\b)/i.test(goal_prompt))
    ) {
      parsed = {
        ...parsed,
        name: smartParsed.name,
        workout_type: smartParsed.workout_type,
        warmup_miles: smartParsed.warmup_miles,
        main_miles: smartParsed.main_miles,
        cooldown_miles: smartParsed.cooldown_miles,
        distance_miles: smartParsed.distance_miles,
        pace_target: smartParsed.pace_target,
        hr_cap: smartParsed.hr_cap,
        description: smartParsed.description,
      };
    }

    const resolvedDay = normalizeDayName(smartParsed.day, requestedDay);
    const norm = normalizeWorkoutMileage(parsed);

    res.json({
      workout: {
        day: resolvedDay,
        name: String(parsed.name || smartParsed.name),
        workout_type: parsed.workout_type,
        distance_miles: norm.total_miles,
        warmup_miles: norm.warmup_miles,
        main_miles: norm.main_miles,
        cooldown_miles: norm.cooldown_miles,
        pace_target: String(parsed.pace_target || smartParsed.pace_target),
        hr_cap: String(parsed.hr_cap || smartParsed.hr_cap),
        description: String(parsed.description || smartParsed.description),
        injury_prevention_note: String(parsed.injury_prevention_note || smartParsed.injury_prevention_note),
        ai_generated: true,
        is_pinned: true,
        user_customized: true,
        adaptation_reason: String(parsed.reason || smartParsed.reason),
      },
      model_used: usedModel || 'local-engine',
      source: usedModel === 'local-engine' ? 'local-engine' : undefined,
    });
  } catch (outerErr) {
    console.error('[AI Workout] Unexpected error, returning smart deterministic fallback:', outerErr);
    const reqZones = buildSafeZones(req.body?.zones);
    const fallbackParsed = parseDayTargetedPrompt(
      String(req.body?.goal_prompt ?? ''),
      String(req.body?.day ?? req.body?.today_day ?? getTodayDayName()),
      reqZones
    );
    res.json({
      workout: {
        day: fallbackParsed.day,
        name: fallbackParsed.name,
        workout_type: fallbackParsed.workout_type,
        distance_miles: fallbackParsed.distance_miles,
        warmup_miles: fallbackParsed.warmup_miles,
        main_miles: fallbackParsed.main_miles,
        cooldown_miles: fallbackParsed.cooldown_miles,
        pace_target: fallbackParsed.pace_target,
        hr_cap: fallbackParsed.hr_cap,
        description: fallbackParsed.description,
        injury_prevention_note: fallbackParsed.injury_prevention_note,
        ai_generated: true,
        is_pinned: true,
        user_customized: true,
        adaptation_reason: fallbackParsed.reason,
      },
      model_used: 'local-engine',
      source: 'local-engine',
    });
  }
});

// ── Gemini Interactive Performance Coach (Resilient + Garmlink MCP Tool Access)

const BASE_COACH_TOOLS: FunctionDeclaration[] = [
  {
    name: 'replace_workout_day',
    description:
      'Creates or replaces a specific day in the RaceKit weekly training plan with a tailored workout.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        day: {
          type: Type.STRING,
          enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        },
        name: { type: Type.STRING, description: 'Workout title.' },
        workout_type: {
          type: Type.STRING,
          enum: ['easy', 'workout', 'long_run', 'recovery', 'rest', 'race', 'cross_train'],
        },
        distance_miles: { type: Type.NUMBER, description: 'Total distance in miles.' },
        pace_target: { type: Type.STRING, description: 'Target pace band.' },
        hr_cap: { type: Type.STRING, description: 'Heart rate cap string, e.g. < 145 bpm.' },
        description: { type: Type.STRING, description: 'Structured workout details.' },
        injury_prevention_note: { type: Type.STRING, description: 'Recovery or form cue.' },
        reason: { type: Type.STRING, description: 'Short rationale grounded in watch data.' },
      },
      required: [
        'day',
        'name',
        'workout_type',
        'distance_miles',
        'pace_target',
        'hr_cap',
        'description',
        'injury_prevention_note',
        'reason',
      ],
    },
  },
  {
    name: 'schedule_race_taper',
    description:
      'Sets a target race on a specific day of the week and automatically tapers the preceding 3 days for glycogen supercompensation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        race_name: { type: Type.STRING, description: 'Name of the target race.' },
        race_dist: {
          type: Type.STRING,
          enum: ['800m', '1600m', '3200m', '5K', '10K', 'Half Marathon'],
        },
        race_day: {
          type: Type.STRING,
          enum: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        },
      },
      required: ['race_name', 'race_dist', 'race_day'],
    },
  },
];

const GARMLINK_QUERY_TOOL: FunctionDeclaration = {
  name: 'query_garmlink_mcp',
  description:
    'Calls a live read-only tool on the connected Garmlink MCP server to fetch additional Garmin Connect data (activities, sleep, HRV, training load, body battery) directly from the user watch account.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      tool_name: {
        type: Type.STRING,
        description: 'Exact Garmlink MCP tool name from the available tools list.',
      },
      arguments_json: {
        type: Type.STRING,
        description: 'Optional JSON object string of arguments for the Garmlink tool (default "{}").',
      },
    },
    required: ['tool_name'],
  },
};

app.post('/api/ai/coach', async (req: Request, res: Response) => {
  try {
    const { message, history, context } = req.body as {
      message?: string;
      history?: Array<{ role: string; content: string }>;
      context?: Record<string, unknown>;
    };

    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'Message is required.' });
      return;
    }

    const isOwn = isOwner(req);
    const { session, accessToken, sessionKeyHash } = garmlinkHandle.getActiveAccessToken(req);
    const hasGarmlink = Boolean(accessToken);
    const discoveredTools = hasGarmlink ? session?.tools_discovered ?? [] : [];

    const toolsList = hasGarmlink
      ? [...BASE_COACH_TOOLS, GARMLINK_QUERY_TOOL]
      : BASE_COACH_TOOLS;

    // Athlete identity: Profile info from client context or Owner fallback
    const runnerProfile = (context?.runner_profile as any) || null;
    const rawName = runnerProfile?.name?.trim();
    const athleteFirstName = rawName ? rawName.split(' ')[0] : (isOwn ? 'Ephraim' : '');
    const athleteName = athleteFirstName || 'Athlete';
    const greetingSalutation = athleteFirstName ? `Hey ${athleteFirstName}!` : 'Hey there!';
    const runnerUnits = runnerProfile?.units || 'mi';

    // Telemetry: Ground Coach strictly in verified data if connected; clean slate if not linked
    let completedRunsSummary = 'No synced watch activities available. (Garmin Connect not linked or guest mode).';
    let prSummary = runnerProfile?.benchmark_label && runnerProfile?.benchmark_time_fmt
      ? `- Benchmark PR: ${runnerProfile.benchmark_label} in ${runnerProfile.benchmark_time_fmt} (Estimated VDOT: ${runnerProfile.vdot ?? 50})`
      : 'No verified personal records configured yet.';
    let sleepHoursStr = 'Not recorded';
    let verifiedHealth: any = null;

    if (isOwn) {
      const localSync = getLocalGarminBridgeData('sync') || {};
      const verifiedActivities: any[] = localSync.activities || DEFAULT_GARMLINK_ACTIVITIES;
      const verifiedPrs: any[] = localSync.prs || VERIFIED_PR_EFFORTS;
      verifiedHealth = localSync.health || DEFAULT_GARMLINK_HEALTH;

      const sleepTotalMin = verifiedHealth.sleep_seconds
        ? Math.round(verifiedHealth.sleep_seconds / 60)
        : (verifiedHealth.sleep_hours ? Math.round(verifiedHealth.sleep_hours * 60) : 306);
      sleepHoursStr = `${Math.floor(sleepTotalMin / 60)}h ${(sleepTotalMin % 60).toString().padStart(2, '0')}m (${sleepTotalMin} min)`;

      completedRunsSummary = verifiedActivities.slice(0, 15).map((a: any) =>
        `- Date: ${a.date} | Activity: "${a.name}" | Distance: ${a.distance_miles ?? (a.distance_m / 1609.344).toFixed(2)} mi (${a.distance_m}m) | Duration: ${a.duration_fmt ?? `${Math.floor(a.duration_s / 60)}:${(a.duration_s % 60).toString().padStart(2, '0')}`} | Avg Pace: ${a.pace_fmt ?? '—'} | Avg HR: ${a.avg_hr ?? '—'} bpm (Max HR: ${a.max_hr ?? '—'} bpm) | Cadence: ${a.avg_cadence ?? '—'} spm | Aerobic TE: ${a.aerobic_te ?? '—'}`
      ).join('\n');

      prSummary = verifiedPrs.map((p: any) =>
        `- ${p.label}: ${Math.floor(p.time_s / 60)}:${(p.time_s % 60).toFixed(1).padStart(4, '0')} (${p.date})`
      ).join('\n');
    } else if (context?.health) {
      verifiedHealth = context.health;
      if (verifiedHealth.sleep_hours) {
        sleepHoursStr = `${verifiedHealth.sleep_hours}h (Sleep Score: ${verifiedHealth.sleep_score ?? '—'}/100)`;
      }
    }

    // Active Target Race from context
    const targetRace = (context?.target_race as any) || (context?.current_plan as any)?.target_race || null;
    const targetRaceStr = targetRace?.name
      ? `- Target Race: ${targetRace.name} (${targetRace.dist || '5K'}) scheduled on ${targetRace.day || 'Thursday'}.`
      : '- Target Race: No target race currently scheduled.';

    // Check for casual greeting & explicit schedule modification intent
    const isCasualGreeting = /^(hi|hello|hey|yo|howdy|sup|good morning|good afternoon|good evening|what's up|whats up)[!.,? ]*$/i.test(message.trim());
    const isScheduleChangeRequest =
      !isCasualGreeting &&
      /\b(change|modify|update|make|replace|swap|set|turn|convert|switch|put|remove|skip|delete|add|give|need|want|no\s+rest|zero\s+rest|0\s+rest|every\s*day)\b/i.test(
        message
      ) &&
      /\b(monday|mon|tuesday|tues?|wednesday|wed|thursday|thu(?:rs?)?|friday|fri|saturday|sat|sunday|sun|today|tomorrow|workout|schedule|plan|day|rest|tempo|threshold|interval|track|speed|long\s+run|recovery|easy|cross[\s-]*train|cycl(?:e|ing)|bike|swim|strength|race|pie|5k|10k|miles?|mi\b)\b/i.test(
        message
      );

    const systemInstruction = `You are the RaceKit AI Running Coach — an elite collegiate middle-distance & cross-country running coach working directly with athlete ${athleteName}.

=== ATHLETE PROFILE ===
- Athlete Name: ${athleteName}
- Preferred Units: ${runnerUnits}

${isOwn ? `=== COMPLETED GARMIN WATCH ACTIVITIES (100% VERIFIED GROUND TRUTH - COMPLETED RUNS ONLY) ===
${completedRunsSummary}` : '=== COMPLETED ACTIVITIES ===\n- Guest mode / no personal activities connected.'}

=== VERIFIED ATHLETE PRs ===
${prSummary}

${verifiedHealth ? `=== LATEST WATCH RECOVERY & TRAINING LOAD ===
- Date: ${verifiedHealth.date || 'Today'}
- Sleep Duration: ${sleepHoursStr}
- Overnight HRV: ${verifiedHealth.hrv_last_night ?? '—'} ms (${verifiedHealth.hrv_status ?? 'BALANCED'}${verifiedHealth.hrv_baseline_low != null && verifiedHealth.hrv_baseline_high != null ? ` vs baseline ${verifiedHealth.hrv_baseline_low}–${verifiedHealth.hrv_baseline_high} ms` : ''})
- Resting Heart Rate: ${verifiedHealth.resting_hr ?? '—'} bpm
- Body Battery: ${verifiedHealth.body_battery ?? '—'} / 100
- Training Load Status: ${verifiedHealth.load_aerobic_low != null && verifiedHealth.load_aerobic_low_min != null ? `${verifiedHealth.load_aerobic_low < verifiedHealth.load_aerobic_low_min ? 'Low Aerobic Shortage' : 'In Range'} (${verifiedHealth.load_aerobic_low} vs ${verifiedHealth.load_aerobic_low_min} target)` : verifiedHealth.load_aerobic_low != null ? `Low Aerobic Load ${verifiedHealth.load_aerobic_low}` : 'Not reported'}
` : '=== RECOVERY TELEMETRY ===\n- No watch recovery telemetry synced yet. Encourage the athlete to authorize their Garmin watch via Garmlink.'}

=== LIVE GARMIN METRICS (SYNCED THIS SESSION — USE THESE EXACT VALUES) ===
${buildLiveMetricsSummary(context?.health, context?.fitness, context?.prs)}

=== ACTIVE TARGET RACE & SCHEDULE CONTEXT ===
${targetRaceStr}

=== ATHLETE STATE & PLANNED WORKOUTS (FROM RACEKIT APP) ===
${JSON.stringify(context ?? {}, null, 2)}
${
  hasGarmlink && discoveredTools.length > 0
    ? `\nConnected Garmlink MCP Tools Available via query_garmlink_mcp:\n${discoveredTools
        .slice(0, 35)
        .map((t) => `- ${t.name}${t.description ? `: ${t.description.slice(0, 90)}` : ''}`)
        .join('\n')}`
    : ''
}

=== COACHING DIRECTIVES ===
1. CASUAL GREETING RULE: If the user sends a greeting (like "hi", "hello", "hey", "good morning"), respond warmly, conversationally, and concisely in 1–2 friendly sentences as their personal running coach (e.g. "${greetingSalutation} Ready to dial in today's training? How are your legs feeling?"). NEVER address the athlete as "Runner" or say "Hey Runner!". DO NOT dump unprompted statistics, metric dumps, or past activity lists on a simple greeting!
2. STRICT DATA TRUTH: Only reference runs, PRs, and health metrics that are explicitly listed above. Never invent fake past workouts or fake recovery numbers.
3. PRE-RACE TAPER: 1 day before any race must NEVER be a hard workout (strictly Pre-Race Shakeout 2.0 mi + 4x100m strides or Rest). 1 day after must be a Recovery Flush (2.0 mi) or Rest.
4. WORKOUT CREATION: Use replace_workout_day or schedule_race_taper whenever the user asks to modify a workout, add a race, or adjust the plan. Ensure race workouts include warmup and cooldown distances in the description and mileage.
5. Keep coaching advice sharp, practical, and conversational with exact pace ranges from their VDOT zones.
6. ADAPTIVE RECOVERY GUIDANCE (ATHLETE WANTS TO RUN):
- NEVER tell the athlete they "cannot run" or forbid them from running if they want to run today.
- When the athlete's Overnight HRV is below baseline or their 7-day average (or recovery markers are subdued):
  * If the athlete wants to run, GREEN LIGHT THEM for an easy aerobic recovery run or gentle shakeout (e.g. 2.5–4.0 miles at strictly conversational Easy Zone 2 pace, HR cap < 140–145 bpm).
  * Explain that gentle, low-intensity aerobic running promotes active blood flow, flushes out muscle stiffness, and aids recovery without placing heavy demands on the autonomic nervous system.
  * Advise modifying or skipping high-intensity track intervals, hard tempo runs, or heavy anaerobic volume—instead directing that energy into an easy aerobic effort.
  * Offer full rest only as an optional suggestion if they feel fatigued or sluggish, but never mandate 0 miles or say they aren't allowed to run.`;

    const recentHistory = Array.isArray(history) ? history.slice(-8) : [];
    const contents: Array<Record<string, unknown>> = [
      ...recentHistory.map((h) => ({
        role: h.role === 'user' ? 'user' : 'model',
        parts: [{ text: String(h.content ?? '') }],
      })),
      { role: 'user', parts: [{ text: message.trim() }] },
    ];

    let finalReply = '';
    let modelUsed = '';
    const clientToolCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const garmlinkCallsExecuted: string[] = [];

    // 1. Try Groq FIRST (ultra-fast ~1s generation with llama-3.3-70b-versatile / qwen)
    try {
      const groqMessages: GroqChatMessage[] = [
        { role: 'system', content: systemInstruction },
        ...recentHistory.map((h) => ({
          role: h.role === 'user' ? ('user' as const) : ('assistant' as const),
          content: String(h.content ?? ''),
        })),
        { role: 'user', content: message.trim() },
      ];
      const groqRes = await callGroqChat(groqMessages, {
        timeoutMs: 8000,
        tools: isCasualGreeting ? undefined : toolsList,
      });
      if (groqRes) {
        if (groqRes.text) {
          finalReply = groqRes.text.trim();
        }
        if (groqRes.tool_calls && groqRes.tool_calls.length > 0) {
          for (const tc of groqRes.tool_calls) {
            clientToolCalls.push(tc);
          }
        }
        if (finalReply || clientToolCalls.length > 0) {
          modelUsed = groqRes.modelUsed;
        }
      }
    } catch (groqErr) {
      console.warn('[AI Coach] Primary Groq call failed, trying backup chain:', groqErr);
    }

    // 2. Try Gemini/Gemma models with function-calling tools if Groq was unavailable
    if (!finalReply && clientToolCalls.length === 0) {
      try {
        const ai = getGeminiClient();
        const { response: response1, modelUsed: used1 } = await generateWithRetry(
          ai,
          {
            contents: contents as GenerateContentParameters['contents'],
            config: {
              systemInstruction,
              tools: [{ functionDeclarations: toolsList }],
            },
          },
          undefined,
          8000
        );
        modelUsed = used1;
        finalReply = (response1.text ?? '').trim();

        const functionCalls = response1.functionCalls ?? [];
        if (functionCalls.length > 0) {
          const responseParts: Array<Record<string, unknown>> = [];
          let mcpSessionId: string | null = null;
          let validGarmlinkToken: string | null = null;

          let coachRpcId = 50;
          try {
            for (const fc of functionCalls) {
              if (!fc.name) continue;
              const args = (fc.args as Record<string, unknown>) ?? {};

              if (fc.name === 'query_garmlink_mcp' && accessToken) {
                const requestedTool = String(args.tool_name ?? '').trim();
                let parsedArgs: Record<string, unknown> = {};
                if (typeof args.arguments_json === 'string' && args.arguments_json.trim()) {
                  try {
                    parsedArgs = JSON.parse(args.arguments_json) as Record<string, unknown>;
                  } catch {
                    parsedArgs = {};
                  }
                }

                const execCoachTool = async (forceRefresh: boolean) => {
                  if (!validGarmlinkToken || forceRefresh) {
                    validGarmlinkToken = session
                      ? await garmlinkHandle.refreshSessionIfNeeded(session, sessionKeyHash, forceRefresh)
                      : accessToken;
                    if (mcpSessionId && validGarmlinkToken) {
                      await closeGarmlinkMcpSession(validGarmlinkToken, mcpSessionId, { mcpUrl: GARMLINK_MCP_URL });
                    }
                    const opened = await openGarmlinkMcpSession(validGarmlinkToken, {
                      mcpUrl: GARMLINK_MCP_URL,
                      timeoutMs: 30_000,
                    });
                    mcpSessionId = opened.mcpSessionId;
                  }
                  return await callGarmlinkMcpTool(
                    validGarmlinkToken,
                    mcpSessionId,
                    requestedTool,
                    parsedArgs,
                    coachRpcId++,
                    { mcpUrl: GARMLINK_MCP_URL, timeoutMs: 55_000 }
                  );
                };

                try {
                  let rawResult: unknown;
                  try {
                    rawResult = await execCoachTool(false);
                  } catch (firstErr) {
                    if (firstErr instanceof GarmlinkAuthError && session?.refresh_token) {
                      rawResult = await execCoachTool(true);
                    } else {
                      throw firstErr;
                    }
                  }
                  const unwrapped = unwrapMcpToolResult(rawResult);
                  garmlinkCallsExecuted.push(`Queried Garmlink MCP: ${requestedTool}`);
                  responseParts.push({
                    functionResponse: {
                      id: fc.id,
                      name: fc.name,
                      response: { status: 'ok', data: unwrapped },
                    },
                  });
                } catch (mcpErr) {
                  responseParts.push({
                    functionResponse: {
                      id: fc.id,
                      name: fc.name,
                      response: {
                        status: 'error',
                        error: mcpErr instanceof Error ? mcpErr.message : 'Garmlink MCP query failed',
                      },
                    },
                  });
                }
              } else {
                clientToolCalls.push({ name: fc.name, args });
                responseParts.push({
                  functionResponse: {
                    id: fc.id,
                    name: fc.name,
                    response: { status: 'applied', applied_args: args },
                  },
                });
              }
            }
          } finally {
            if (validGarmlinkToken && mcpSessionId) {
              await closeGarmlinkMcpSession(validGarmlinkToken, mcpSessionId, { mcpUrl: GARMLINK_MCP_URL });
            }
          }

          // Run follow-up turn when we executed Garmlink MCP calls or when model returned no prose
          const needsFollowUp = garmlinkCallsExecuted.length > 0 || !finalReply;
          const modelContent = response1.candidates?.[0]?.content;
          if (needsFollowUp && modelContent && responseParts.length > 0) {
            const followUpPayload: Omit<GenerateContentParameters, 'model'> = {
              contents: [
                ...contents,
                modelContent,
                { role: 'user', parts: responseParts },
              ] as GenerateContentParameters['contents'],
              config: {
                systemInstruction,
                tools: [{ functionDeclarations: toolsList }],
              },
            };
            try {
              const { response: response2, modelUsed: used2 } = await generateWithRetry(
                ai,
                followUpPayload,
                undefined,
                8000
              );
              finalReply = (response2.text ?? '').trim() || finalReply;
              if (used2) modelUsed = used2;
            } catch (followUpErr) {
              console.warn('[AI Coach] Follow-up turn failed, using previous response:', followUpErr);
            }
          }
        }
      } catch (coachErr) {
        console.warn('[AI Coach] All Gemini/Gemma models failed or timed out:', coachErr);
      }
    }

    // 3. Deterministic schedule-tool synthesis & offline coach fallback:
    // Ensures schedule changes (single-day edits AND "no rest days") emit real tool calls even when an LLM only returned prose text.
    if ((!finalReply || isScheduleChangeRequest) && clientToolCalls.length === 0) {
      const hadModelReply = Boolean(finalReply);
      if (!hadModelReply) modelUsed = 'local-engine';
      const lower = message.toLowerCase();
      const contextToday = normalizeDayName(String(context?.today || getTodayDayName()), getTodayDayName());
      const contextZones = buildSafeZones(context?.zones);
      const wantsNoRestCoach =
        /\b(no\s+rest(?:\s+days?)?|remove\s+(?:all\s+)?rest|replace\s+(?:all\s+)?rest|zero\s+rest|0\s+rest|no\s+off\s+days?|no\s+days?\s+off|run\s+every\s*day)\b/i.test(
          lower
        );

      const currentSchedRaw = Array.isArray((context as any)?.current_plan?.schedule)
        ? ((context as any).current_plan.schedule as DailyWorkout[])
        : Array.isArray((context as any)?.training_plan?.schedule)
          ? ((context as any).training_plan.schedule as DailyWorkout[])
          : generateTrainingPlan(
              ((context as any)?.current_plan?.focus_id || (context as any)?.training_plan?.focus_id || 'track_mid') as TrainingFocusId,
              contextZones,
              targetRace as any
            ).schedule;
      const remainingCurrent = filterRemainingSchedule(currentSchedRaw, contextToday);
      const appliedSummaries: string[] = [];

      if (isCasualGreeting && !hadModelReply) {
        finalReply = `Hey ${athleteName}! Great to see you. How are your legs feeling today, and what can I help you dial in?`;
      } else if (
        lower.includes('pie') ||
        (lower.includes('race') && (lower.includes('thursday') || lower.includes('5k')))
      ) {
        const raceName = targetRace?.name || 'Run for Pie 5K — Race Day';
        clientToolCalls.push({
          name: 'replace_workout_day',
          args: {
            day: 'Thursday',
            name: raceName,
            workout_type: 'race',
            warmup_miles: 1.5,
            main_miles: 3.1,
            cooldown_miles: 1.0,
            distance_miles: 5.6,
            pace_target: 'Goal Race Pace (~5:58–6:05/mi)',
            hr_cap: 'Race Effort (Max VO2)',
            description:
              '• Warmup: 1.5 mi progressive warm-up + dynamic drills + 4x100m strides.\n• Main Set: Run for Pie 5K (3.1 mi) at Goal Race Pace.\n• Cooldown: 1.0 mi easy flush on soft surface.',
            injury_prevention_note:
              'Pre-race hydration and dynamic mobility. Double-knot racing shoes.',
            is_pinned: true,
            user_customized: true,
            reason: 'Target race Run for Pie 5K locked in for Thursday with full warmup & cooldown.',
          },
        });
        if (!hadModelReply) {
          finalReply = `I have locked in **${raceName}** on **Thursday** (5.6 mi total: 1.5 mi warmup + 3.1 mi race + 1.0 mi cooldown) and ensured your pre-race taper is scheduled. Keep Wednesday easy so you toe the line fresh!`;
        }
      } else {
        if (wantsNoRestCoach) {
          for (const w of remainingCurrent) {
            if (w.workout_type === 'rest') {
              clientToolCalls.push({
                name: 'replace_workout_day',
                args: {
                  day: w.day,
                  name: 'Easy Aerobic Base Run',
                  workout_type: 'easy',
                  warmup_miles: 0.5,
                  main_miles: 3.5,
                  cooldown_miles: 0.5,
                  distance_miles: 4.5,
                  pace_target: contextZones.easy?.label || '8:20–9:00/mi (Conversational Aerobic)',
                  hr_cap: '135–150 bpm',
                  description:
                    '• Warmup: 0.5 mi gentle jog.\n• Main Set: 3.5 mi conversational aerobic run replacing rest day.\n• Cooldown: 0.5 mi easy walk + mobility.',
                  injury_prevention_note: 'Keep effort strictly conversational across active recovery days.',
                  is_pinned: true,
                  user_customized: true,
                  reason: `Replaced ${w.day} rest day with Easy Aerobic Base Run per your request.`,
                },
              });
              appliedSummaries.push(`**${w.day}** → Easy Aerobic Base Run (4.5 mi)`);
            }
          }
        }

        const dayEditParsed = parseDayTargetedPrompt(message, contextToday, contextZones);
        const explicitDayWord =
          /\b(monday|mon|tuesday|tues?|wednesday|wed|thursday|thu(?:rs?)?|friday|fri|saturday|sat|sunday|sun|today|tomorrow)\b/i.test(
            message
          );
        const isExplicitEditVerb =
          /\b(change|make|set|replace|update|switch|turn|put|swap|build|modify|create|add|give|want|harder|hard|quality|tempo|threshold|intervals?|track|speed|rest\s+day|long\s+run|recovery|cross[- ]?train|race|today|tomorrow)\b/i.test(
            message
          );
        const isOnlyNoRestWithoutSpecificWorkout =
          wantsNoRestCoach &&
          !explicitDayWord &&
          dayEditParsed.workout_type === 'easy' &&
          !/\b\d+(?:\.\d+)?\s*(?:mi|miles|km|k)\b/i.test(lower);

        if (dayEditParsed.isTargeted && isExplicitEditVerb && !isOnlyNoRestWithoutSpecificWorkout) {
          const existingIdx = clientToolCalls.findIndex(
            (tc) =>
              tc.name === 'replace_workout_day' &&
              normalizeDayName(String(tc.args?.day || ''), '') === dayEditParsed.day
          );
          const editCall = {
            name: 'replace_workout_day',
            args: {
              day: dayEditParsed.day,
              name: dayEditParsed.name,
              workout_type: dayEditParsed.workout_type,
              warmup_miles: dayEditParsed.warmup_miles,
              main_miles: dayEditParsed.main_miles,
              cooldown_miles: dayEditParsed.cooldown_miles,
              distance_miles: dayEditParsed.distance_miles,
              pace_target: dayEditParsed.pace_target,
              hr_cap: dayEditParsed.hr_cap,
              description: dayEditParsed.description,
              injury_prevention_note: dayEditParsed.injury_prevention_note,
              is_pinned: true,
              user_customized: true,
              reason: dayEditParsed.reason,
            },
          };
          if (existingIdx >= 0) {
            clientToolCalls[existingIdx] = editCall;
          } else {
            clientToolCalls.push(editCall);
          }
          appliedSummaries.push(
            `**${dayEditParsed.day}** → **${dayEditParsed.name}** (${dayEditParsed.distance_miles} mi · ${dayEditParsed.pace_target})`
          );
        }

        const modelRefusedEdit =
          hadModelReply &&
          /\b(cannot|can't|unable|do not have|don't have)\b.*\b(modify|update|change|edit|directly|schedule|tool)\b/i.test(
            finalReply
          );
        if (!hadModelReply || modelRefusedEdit) {
          if (appliedSummaries.length > 0) {
            finalReply = `I've updated your Workouts & Schedule:\n${appliedSummaries.map((s) => `- ${s}`).join('\n')}`;
          } else if (
            lower.includes('hrv') ||
            lower.includes('recovery') ||
            lower.includes('sleep') ||
            lower.includes('readiness')
          ) {
            if (verifiedHealth) {
              finalReply = `Your overnight HRV was **${verifiedHealth.hrv_last_night ?? '—'} ms** (${verifiedHealth.hrv_status ?? 'BALANCED'}), sleep duration was **${sleepHoursStr}**, and Body Battery is at **${verifiedHealth.body_battery ?? '—'} / 100**.\n\nKeep easy days truly aerobic (< 145 bpm) to support cellular recovery and tissue repair.`;
            } else {
              finalReply = `You haven't synced watch recovery data yet. Connect your Garmin watch via Garmlink on the Watch tab to sync live HRV, sleep, and training status telemetry.`;
            }
          } else {
            finalReply = `Hey ${athleteName}! As your RaceKit Coach, I'm here to help optimize your training and race preparation. Let me know if you want to inspect your workouts, schedule a race taper, or check your recovery status!`;
          }
        }
      }
    }

    // Normalize any workouts created via tool calls and prevent unintended downgrades of explicit harder/quality asks
    const coachParsed = parseDayTargetedPrompt(
      message,
      normalizeDayName(String(context?.today || getTodayDayName()), getTodayDayName()),
      buildSafeZones(context?.zones)
    );
    for (const tc of clientToolCalls) {
      if (tc.name === 'replace_workout_day' && tc.args) {
        tc.args.day = normalizeDayName(String(tc.args.day || context?.today || getTodayDayName()));
        tc.args.workout_type = normalizeWorkoutTypeAlias(tc.args.workout_type);
        if (
          coachParsed.workout_type === 'workout' &&
          normalizeDayName(String(tc.args.day), '') === coachParsed.day &&
          (tc.args.workout_type === 'easy' || tc.args.workout_type === 'recovery' || tc.args.workout_type === 'rest')
        ) {
          tc.args.name = coachParsed.name;
          tc.args.workout_type = 'workout';
          tc.args.warmup_miles = coachParsed.warmup_miles;
          tc.args.main_miles = coachParsed.main_miles;
          tc.args.cooldown_miles = coachParsed.cooldown_miles;
          tc.args.distance_miles = coachParsed.distance_miles;
          tc.args.pace_target = coachParsed.pace_target;
          tc.args.hr_cap = coachParsed.hr_cap;
          tc.args.description = coachParsed.description;
          tc.args.injury_prevention_note = coachParsed.injury_prevention_note;
        }
        const norm = normalizeWorkoutMileage(tc.args as any);
        tc.args.warmup_miles = norm.warmup_miles;
        tc.args.main_miles = norm.main_miles;
        tc.args.cooldown_miles = norm.cooldown_miles;
        tc.args.distance_miles = norm.total_miles;
        tc.args.is_pinned = true;
        tc.args.user_customized = true;
      }
    }

    if (!finalReply && clientToolCalls.length > 0) {
      const tc = clientToolCalls[0];
      if (tc.name === 'schedule_race_taper') {
        finalReply = `I have locked in **${tc.args.race_name || 'Target Race'}** (${tc.args.race_dist || '5K'}) on **${tc.args.race_day || 'Thursday'}** and updated your pre-race taper.`;
      } else if (tc.name === 'replace_workout_day') {
        finalReply = `I have updated your workout for **${tc.args.day}** to **${tc.args.name}** (${tc.args.distance_miles || ''} mi).`;
      }
    }

    res.json({
      reply: finalReply,
      tool_calls: clientToolCalls,
      garmlink_queries: garmlinkCallsExecuted,
      model_used: modelUsed || 'local-engine',
      source: modelUsed === 'local-engine' ? 'local-engine' : undefined,
    });
  } catch (outerErr) {
    console.error('[AI Coach] Unexpected error, returning deterministic fallback:', outerErr);
    res.json({
      reply:
        'I am monitoring your recovery and training metrics. Keep easy runs conversational and stay hydrated.',
      tool_calls: [],
      garmlink_queries: [],
      model_used: 'local-engine',
      source: 'local-engine',
    });
  }
});

// ── Daily Post-Practice Strength Generator (Multi-Provider Failover) ──────

export type StrengthFocusMode =
  | 'auto'
  | 'upper_arms'
  | 'legs_speed'
  | 'core_mobility'
  | 'quick_15m';

export interface RecentStrengthSessionInput {
  date?: string;
  name?: string;
  exercises?: string[];
}

export interface BuildStrengthPromptInput {
  equipment: string[];
  equipmentNotes?: string;
  strengthHistory: Array<Record<string, unknown>>;
  recentSessions?: RecentStrengthSessionInput[];
  todayRun?: Record<string, unknown> | null;
  load7d?: Record<string, unknown> | null;
  readiness?: Record<string, unknown> | null;
  focusMode?: StrengthFocusMode;
  excludeExercises?: string[];
}

const UPPER_MUSCLE_RE =
  /\b(bench|press|push[\s-]?up|dip|chest|fly|row|pull[\s-]?up|chin[\s-]?up|lat|pulldown|curl|bicep|tricep|skull|shoulder|delt|raise|shrug|face[\s-]?pull|overhead|ohp|arnold)\b/i;
const LOWER_MUSCLE_RE =
  /\b(squat|lunge|deadlift|rdl|hinge|split[\s-]?squat|bulgarian|step[\s-]?up|calf|calves|glute|hamstring|hip[\s-]?thrust|leg[\s-]?press|leg[\s-]?curl|leg[\s-]?ext|good[\s-]?morning|nordic|pistol|bridge|goblet|thrust)\b/i;
const CORE_MUSCLE_RE =
  /\b(plank|hollow|crunch|sit[\s-]?up|russian|pallof|dead[\s-]?bug|bird[\s-]?dog|v[\s-]?up|leg[\s-]?raise|ab\b|abs\b|core|carry|farmer|suitcase|wood[\s-]?chop|twist|mobility|stretch|band[\s-]?pull|clamshell|monster[\s-]?walk)\b/i;

export function extractLastSessionExercises(
  recentSessions: RecentStrengthSessionInput[],
  strengthHistory: Array<Record<string, unknown>>
): { date: string | null; exercises: string[] } {
  const datedSessions = recentSessions
    .filter((s) => Array.isArray(s.exercises) && s.exercises.length > 0)
    .sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
  if (datedSessions.length > 0) {
    const uniq = Array.from(
      new Set(datedSessions[0].exercises!.map((e) => String(e).trim()).filter(Boolean))
    );
    return { date: datedSessions[0].date ?? null, exercises: uniq };
  }

  let newestDate = '';
  for (const h of strengthHistory) {
    const d = String(h.last_date ?? '').trim();
    if (d && d > newestDate) newestDate = d;
  }
  if (!newestDate) return { date: null, exercises: [] };

  const names = strengthHistory
    .filter((h) => String(h.last_date ?? '').trim() === newestDate)
    .map((h) => String(h.exercise ?? h.name ?? '').trim())
    .filter(Boolean);
  return { date: newestDate, exercises: Array.from(new Set(names)) };
}

export function classifySplitBias(exercises: string[]): 'upper' | 'lower' | 'core' | 'mixed' | 'none' {
  if (exercises.length === 0) return 'none';
  let upper = 0;
  let lower = 0;
  let core = 0;
  for (const ex of exercises) {
    if (UPPER_MUSCLE_RE.test(ex)) upper += 1;
    if (LOWER_MUSCLE_RE.test(ex)) lower += 1;
    if (CORE_MUSCLE_RE.test(ex)) core += 1;
  }
  if (upper === 0 && lower === 0 && core === 0) return 'mixed';
  if (upper > lower && upper >= core) return 'upper';
  if (lower > upper && lower >= core) return 'lower';
  if (core > upper && core > lower) return 'core';
  return 'mixed';
}

export function isHardRunDay(
  todayRun?: Record<string, unknown> | null,
  readiness?: Record<string, unknown> | null
): boolean {
  const intensity = String(todayRun?.intensity ?? '').trim();
  const distMi = Number(todayRun?.distance_mi ?? 0);
  if (/hard|tempo|threshold|interval|track|race|speed|vo2|anaerobic|high/i.test(intensity)) {
    return true;
  }
  if (Number.isFinite(distMi) && distMi >= 8) return true;
  const acwr = Number(readiness?.acwr_ratio);
  if (Number.isFinite(acwr) && acwr >= 1.3) return true;
  const score = readiness?.score == null ? null : Number(readiness.score);
  if (score !== null && Number.isFinite(score) && score < 50) return true;
  return false;
}

export function buildStrengthPrompt(input: BuildStrengthPromptInput): {
  systemPrompt: string;
  userPrompt: string;
  recommendedSplit: string;
  lastSessionExercises: string[];
  lastSessionBias: ReturnType<typeof classifySplitBias>;
} {
  const focusMode: StrengthFocusMode = input.focusMode ?? 'auto';
  const lastSession = extractLastSessionExercises(input.recentSessions ?? [], input.strengthHistory);
  const lastSessionBias = classifySplitBias(lastSession.exercises);
  const hardDay = isHardRunDay(input.todayRun, input.readiness);

  let recommendedSplit: string;
  let focusDirective: string;
  let exerciseCountRule = 'Include 5-6 exercises (~20-30 min).';

  if (focusMode === 'upper_arms') {
    recommendedSplit = 'Upper Body & Arms + Core';
    focusDirective =
      'SELECTED FOCUS (Upper & Arms): Prioritize shoulders, back, chest, biceps, triceps, posture, and core (e.g., lateral raises, curls, floor/incline press, overhead triceps, rows, hollow holds, side planks, pallof/band work — only using saved equipment). Avoid heavy lower-body loading.';
  } else if (focusMode === 'legs_speed') {
    recommendedSplit = 'Legs & Runner Power + Core';
    focusDirective =
      'SELECTED FOCUS (Legs & Speed): Prioritize single-leg strength, glutes, hamstrings, calves, and hip stability for running economy and speed (e.g., Bulgarian split squats, RDLs, goblet squats, calf raises, step-ups, plus a core finisher — only using saved equipment).';
  } else if (focusMode === 'core_mobility') {
    recommendedSplit = 'Core & Athletic Mobility';
    focusDirective =
      'SELECTED FOCUS (Core + Mobility): Prioritize anti-rotation/anti-extension core stability, hip/ankle mobility, glute activation, and posture work using saved equipment + bodyweight.';
  } else if (focusMode === 'quick_15m') {
    recommendedSplit = hardDay
      ? 'Express Upper, Arms & Core (15 min)'
      : lastSessionBias === 'upper'
        ? 'Express Legs & Core (15 min)'
        : 'Express Upper & Core (15 min)';
    focusDirective =
      'SELECTED FOCUS (15 min Quick): Crisp 12-15 minute express session with 3-4 high-value exercises, short transitions, rotating away from the last Garmin lift.';
    exerciseCountRule = 'Include 3-4 exercises (~12-15 min).';
  } else if (hardDay) {
    recommendedSplit = 'Upper Body, Arms & Core';
    focusDirective =
      'AUTO ROTATION: Today is a hard/high-load running day (or elevated ACWR / lower readiness). Rotate to Upper Body, Arms & Core with fresh exercises (e.g., lateral raises, curls, floor/incline press, overhead triceps, hollow holds, side planks, pallof/band work — only using saved equipment). Skip heavy lower-body loading.';
  } else if (lastSessionBias === 'upper') {
    recommendedSplit = 'Legs & Speed + Core';
    focusDirective =
      'AUTO ROTATION: The most recent Garmin lift targeted upper body and legs are not wrecked today. Rotate to Legs & Runner Power + Core (single-leg strength, glutes, hamstrings, calves, hip stability like Bulgarian split squats, RDLs, goblet squats, calf raises, step-ups — only using saved equipment).';
  } else if (lastSessionBias === 'lower') {
    recommendedSplit = 'Upper Body & Arms + Core';
    focusDirective =
      'AUTO ROTATION: The most recent Garmin lift targeted lower body. Rotate to Upper Body & Arms + Core (shoulders, back, chest, biceps, triceps, posture — only using saved equipment).';
  } else {
    recommendedSplit = 'Upper Body & Arms + Core';
    focusDirective =
      'AUTO ROTATION: Balance speed and athletic aesthetics with a fresh session targeting Upper Body & Arms + Core, rotating away from recently trained movements.';
  }

  const excludeList = Array.from(
    new Set((input.excludeExercises ?? []).map((x) => x.trim()).filter(Boolean))
  ).slice(0, 20);

  const systemPrompt = [
    'You are a collegiate track & distance strength coach designing ONE fresh post-practice strength session for both running speed and athletic aesthetics.',
    'Return ONLY a valid JSON object matching this exact schema (no markdown fences, no prose):',
    '{"focus":"string","rationale":"1 concise sentence","estimated_minutes":20,"exercises":[{"name":"string","sets":3,"repsOrDuration":"10 reps or 45s","targetWeightLbs":0,"restSec":60}]}',
    'Critical Rules:',
    '- ONLY prescribe equipment from the athlete’s saved equipment list + bodyweight. Never invent missing gear.',
    '- NEVER copy or repeat the athlete’s previous Garmin workout. Treat strength_history strictly as a strength-level reference (to calibrate realistic targetWeightLbs; 0 = bodyweight) and a "recently trained" log so you rotate muscle groups and exercise selection.',
    '- FRESHNESS REQUIREMENT: At least 4 out of 5 exercises (at least 80% of prescribed exercises) MUST be different from last_session_exercises.',
    excludeList.length > 0
      ? '- REGENERATE EXCLUSION: The athlete clicked Regenerate or switched focus. Do NOT reuse any exercise listed in exclude_exercises — pick fresh alternative movements matching the recommended_split.'
      : '- Avoid reusing identical movement variations from the most recent Garmin lift.',
    `- ${exerciseCountRule} Keep rationale strictly to 1 sentence explaining the split rotation and run-load pairing.`,
    focusDirective,
  ].join('\n');

  const userPrompt = JSON.stringify({
    equipment: input.equipment.length > 0 ? input.equipment : ['Bodyweight'],
    equipment_notes: input.equipmentNotes || undefined,
    recommended_split: recommendedSplit,
    focus_mode: focusMode,
    today_run: input.todayRun ?? null,
    load_7d: input.load7d ?? null,
    readiness: input.readiness ?? null,
    last_session_date: lastSession.date,
    last_session_bias: lastSessionBias,
    last_session_exercises: lastSession.exercises,
    exclude_exercises: excludeList.length > 0 ? excludeList : undefined,
    strength_history_load_calibration_only: input.strengthHistory,
  });

  return {
    systemPrompt,
    userPrompt,
    recommendedSplit,
    lastSessionExercises: lastSession.exercises,
    lastSessionBias,
  };
}

app.post('/api/strength/generate', async (req: Request, res: Response) => {
  try {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      equipment?: unknown;
      equipment_notes?: unknown;
      strength_history?: unknown;
      recent_sessions?: unknown;
      today_run?: unknown;
      load_7d?: unknown;
      readiness?: unknown;
      focus_mode?: unknown;
      quick_adjust?: unknown;
      exclude_exercises?: unknown;
    };

    const equipment = Array.isArray(body.equipment)
      ? body.equipment.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 30)
      : [];
    const equipmentNotes = typeof body.equipment_notes === 'string' ? body.equipment_notes.trim().slice(0, 400) : '';
    const strengthHistory = Array.isArray(body.strength_history)
      ? body.strength_history.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object').slice(0, 25)
      : [];
    const recentSessions: RecentStrengthSessionInput[] = Array.isArray(body.recent_sessions)
      ? body.recent_sessions
          .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
          .slice(0, 5)
          .map((s) => ({
            date: typeof s.date === 'string' ? s.date : undefined,
            name: typeof s.name === 'string' ? s.name : undefined,
            exercises: Array.isArray(s.exercises)
              ? s.exercises.map((e) => String(e ?? '').trim()).filter(Boolean).slice(0, 20)
              : [],
          }))
      : [];
    const todayRun =
      body.today_run && typeof body.today_run === 'object'
        ? (body.today_run as Record<string, unknown>)
        : null;
    const load7d =
      body.load_7d && typeof body.load_7d === 'object'
        ? (body.load_7d as Record<string, unknown>)
        : null;
    const readiness =
      body.readiness && typeof body.readiness === 'object'
        ? (body.readiness as Record<string, unknown>)
        : null;
    const excludeExercises = Array.isArray(body.exclude_exercises)
      ? body.exclude_exercises.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 20)
      : [];

    const validFocus: Record<string, StrengthFocusMode> = {
      auto: 'auto',
      upper_arms: 'upper_arms',
      legs_speed: 'legs_speed',
      core_mobility: 'core_mobility',
      quick_15m: 'quick_15m',
      shorter_15m: 'quick_15m',
      upper_core: 'upper_arms',
      legs_fresh: 'legs_speed',
    };
    const rawFocus = String(body.focus_mode ?? body.quick_adjust ?? 'auto');
    const focusMode: StrengthFocusMode = validFocus[rawFocus] ?? 'auto';

    const { systemPrompt, userPrompt } = buildStrengthPrompt({
      equipment,
      equipmentNotes,
      strengthHistory,
      recentSessions,
      todayRun,
      load7d,
      readiness,
      focusMode,
      excludeExercises,
    });

    const llmResult = await callMultiProviderLlm(
      [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      { jsonMode: true, timeoutMs: 12_000, temperature: 0.65 }
    );

    const parsed = JSON.parse(extractJsonFromText(llmResult.text)) as {
      focus?: unknown;
      rationale?: unknown;
      estimated_minutes?: unknown;
      exercises?: unknown[];
    };

    const rawExercises = Array.isArray(parsed.exercises) ? parsed.exercises : [];
    const exercises = rawExercises
      .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === 'object')
      .slice(0, 8)
      .map((e) => {
        const setsNum = Math.round(Number(e.sets));
        const wtNum = Math.round(Number(e.targetWeightLbs ?? e.target_weight_lbs ?? 0));
        const restNum = Math.round(Number(e.restSec ?? e.rest_sec ?? 60));
        return {
          name: String(e.name ?? 'Strength Exercise').trim() || 'Strength Exercise',
          sets: Number.isFinite(setsNum) && setsNum >= 1 ? Math.min(8, setsNum) : 3,
          repsOrDuration: String(e.repsOrDuration ?? e.reps_or_duration ?? '10 reps').trim() || '10 reps',
          targetWeightLbs: Number.isFinite(wtNum) && wtNum > 0 ? wtNum : 0,
          restSec: Number.isFinite(restNum) && restNum >= 0 ? Math.min(300, restNum) : 60,
        };
      });

    if (exercises.length === 0) {
      res.status(502).json({ error: 'LLM returned no exercises. Please retry.' });
      return;
    }

    const estMin = Math.round(Number(parsed.estimated_minutes));
    res.json({
      focus: String(parsed.focus ?? 'Post-Practice Strength').trim() || 'Post-Practice Strength',
      rationale:
        String(parsed.rationale ?? 'Balanced to match today’s running load and recovery state.').trim(),
      estimated_minutes: Number.isFinite(estMin) && estMin > 0 ? Math.min(90, estMin) : 20,
      exercises,
      provider: llmResult.provider,
      model: llmResult.model,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to generate strength session';
    res.status(503).json({ error: msg });
  }
});

// ── Vite Dev Middleware / Production Static Hosting ────────────────────────

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  discoverLocalMcpTools();

  const primaryPort = PORT;
  const secondaryPort = primaryPort === 5173 ? 3000 : (primaryPort === 3000 ? 5173 : null);

  app.listen(primaryPort, '0.0.0.0', () => {
    console.log(`RaceKit server listening on http://0.0.0.0:${primaryPort}`);
  });

  if (secondaryPort) {
    try {
      const secondaryServer = app.listen(secondaryPort, '0.0.0.0', () => {
        console.log(`RaceKit server also listening on http://0.0.0.0:${secondaryPort}`);
      });
      secondaryServer.on('error', (err: any) => {
        console.log(`Secondary port ${secondaryPort} not bound: ${err.message}`);
      });
    } catch (err: any) {
      console.log(`Secondary port ${secondaryPort} error: ${err.message}`);
    }
  }
}

const isMainModule = process.argv[1]
  ? path.resolve(process.argv[1]) === __filename
  : false;
if (isMainModule) {
  startServer();
}
