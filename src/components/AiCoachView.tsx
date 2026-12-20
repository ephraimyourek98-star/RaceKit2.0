import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  Activity,
  AlertCircle,
  BatteryCharging,
  CheckCircle2,
  Heart,
  Moon,
  RefreshCw,
  RotateCw,
  Send,
  Sparkles,
  TrendingUp,
  Trophy,
  Zap,
} from 'lucide-react';
import type {
  CoachMessage,
  Effort,
  FitnessMetrics,
  GarmlinkSyncMeta,
  HealthSnapshot,
  TrainingZones,
  WatchActivity,
} from '../lib/types';

interface AiCoachViewProps {
  messages: CoachMessage[];
  sending: boolean;
  garmlink: GarmlinkSyncMeta;
  activities: WatchActivity[];
  health: HealthSnapshot | null;
  fitness?: FitnessMetrics;
  zones?: TrainingZones;
  efforts?: Effort[];
  draft: string;
  onChangeDraft: (text: string) => void;
  onSendMessage: (text: string) => void;
}

const QUICK_PROMPTS = [
  'Build a track threshold workout for Tuesday using my VDOT pace zones',
  'Taper this week for Run for Pie 5K on Thursday',
  'Create an easy Zone 2 aerobic base run for tomorrow and add it to my plan',
  'Which shoe from my 5-shoe rotation is fastest for Brandywine Creek XC?',
];

export function AiCoachView({
  messages,
  sending,
  garmlink,
  activities,
  health,
  fitness,
  zones,
  efforts = [],
  draft,
  onChangeDraft,
  onSendMessage,
}: AiCoachViewProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const baselineLow = health?.hrv_baseline_low ?? 48;
  const baselineHigh = health?.hrv_baseline_high ?? 74;
  const isHrvLow = Boolean(
    health?.hrv_last_night != null &&
    (health.hrv_last_night < baselineLow ||
     (health.hrv_weekly_avg != null && health.hrv_last_night < health.hrv_weekly_avg * 0.8))
  );
  const hrvDropMs = health?.hrv_last_night != null && health.hrv_last_night < baselineLow
    ? Math.round(baselineLow - health.hrv_last_night)
    : 0;

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = draft.trim();
    if (!cleaned || sending) return;
    onChangeDraft('');
    onSendMessage(cleaned);
  };

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 h-[calc(100vh-130px)] min-h-[580px]">
      {/* Main Chat Column (8 cols on lg/xl) */}
      <div className="flex flex-col rounded-3xl border border-white/[0.07] bg-[#131316] lg:col-span-8 overflow-hidden">
        {/* Header + Synced Watch Context Strip */}
        <div className="border-b border-white/[0.07] px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-full bg-[#FF5A36]/15 text-[#FF5A36]">
                <Sparkles className="h-3.5 w-3.5" />
              </div>
              <div>
                <h1 className="text-sm font-semibold text-[#F5F5F7]">
                  AI Running Coach
                </h1>
                <p className="text-[11px] text-[#71717A]">
                  Grounded in your PRs, Critical Speed, and synced watch metrics
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 font-mono text-[11px] text-[#71717A]">
              <span className={`inline-flex items-center gap-1.5 ${garmlink.connected ? 'text-[#34C77B]' : 'text-[#71717A]'}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${garmlink.connected ? 'bg-[#34C77B]' : 'bg-[#52525B]'}`} />
                {garmlink.connected ? 'Garmlink Live' : 'Not Synced'}
              </span>
              <span>·</span>
              <span>{activities.length} runs</span>
            </div>
          </div>

          {/* Quick prompt pills */}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {QUICK_PROMPTS.map((q) => (
              <button
                key={q}
                type="button"
                disabled={sending}
                onClick={() => onSendMessage(q)}
                className="rounded-xl border border-white/[0.07] bg-[#1A1A1F] px-3 py-1 text-[11px] text-slate-200 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50"
              >
                {q}
              </button>
            ))}
          </div>
        </div>

        {/* Message Stream */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-5" data-testid="coach-messages">
          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-4 py-3 text-xs leading-relaxed shadow-sm ${
                  m.role === 'user'
                    ? 'bg-[#FF5A36] text-[#0A0A0B] font-medium'
                    : m.error
                      ? 'border border-[#FF453A]/40 bg-[#FF453A]/10 text-[#FF453A]'
                      : 'border border-white/[0.07] bg-[#1A1A1F] text-slate-100'
                }`}
              >
                {m.error && (
                  <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-rose-100">
                    <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
                    <span>Gemini Coach Error</span>
                  </div>
                )}
                {m.role === 'user' ? (
                  m.content
                ) : (
                  <ReactMarkdown
                    components={{
                      h1: ({ children }) => <h3 className="text-sm font-bold text-white mt-2 mb-1">{children}</h3>,
                      h2: ({ children }) => <h4 className="text-xs font-bold text-slate-100 mt-2 mb-1 uppercase tracking-wide">{children}</h4>,
                      h3: ({ children }) => <h5 className="text-xs font-bold text-[#FF8A70] mt-1.5 mb-0.5">{children}</h5>,
                      p: ({ children }) => <p className="mt-1 leading-relaxed text-slate-200">{children}</p>,
                      ul: ({ children }) => <ul className="my-1.5 ml-4 list-disc space-y-1 text-slate-200">{children}</ul>,
                      ol: ({ children }) => <ol className="my-1.5 ml-4 list-decimal space-y-1 text-slate-200">{children}</ol>,
                      li: ({ children }) => <li className="leading-relaxed">{children}</li>,
                      code: ({ children }) => (
                        <code className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[11px] text-[#FF8A70]">
                          {children}
                        </code>
                      ),
                      strong: ({ children }) => <strong className="font-semibold text-white">{children}</strong>,
                    }}
                  >
                    {m.content}
                  </ReactMarkdown>
                )}

                {m.error && m.retryPrompt && (
                  <div className="mt-3">
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => onSendMessage(m.retryPrompt!)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-100 transition-colors hover:bg-rose-500/30 disabled:opacity-50"
                    >
                      <RotateCw className="h-3 w-3" />
                      Retry Request
                    </button>
                  </div>
                )}

                {m.tool_actions && m.tool_actions.length > 0 && (
                  <div className="mt-3 space-y-1 border-t border-white/[0.07] pt-2.5">
                    {m.tool_actions.map((act, idx) => (
                      <div
                        key={idx}
                        className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-400"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                        <span>{act}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <span className="mt-1 px-1 font-mono text-[10px] text-slate-500">{m.timestamp}</span>
            </div>
          ))}

          {sending && (
            <div className="flex items-start">
              <div className="inline-flex items-center gap-2 rounded-xl border border-white/[0.07] bg-[#0D0D10] px-4 py-3 text-xs text-slate-300">
                <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-400" />
                Analyzing Garmin watch telemetry and formulating response…
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Input Composer */}
        <form
          onSubmit={handleSubmit}
          className="flex items-end gap-2.5 border-t border-white/[0.07] bg-[#131316] px-4 py-3"
        >
          <textarea
            rows={draft.length > 90 ? 3 : 1}
            aria-label="Ask AI Running Coach"
            value={draft}
            onChange={(e) => onChangeDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                const cleaned = draft.trim();
                if (!cleaned || sending) return;
                onChangeDraft('');
                onSendMessage(cleaned);
              }
            }}
            placeholder="Ask Coach to break down a run, adjust pace zones, or plan tomorrow…"
            className="flex-1 resize-none rounded-2xl border border-white/[0.08] bg-[#1A1A1F] px-4 py-2.5 text-xs leading-relaxed text-[#F5F5F7] placeholder:text-[#52525B] focus:border-white/25 focus:outline-none max-h-36"
          />
          <button
            type="submit"
            disabled={sending || !draft.trim()}
            className="inline-flex items-center gap-1.5 rounded-full bg-[#FF5A36] px-4 py-2.5 text-xs font-semibold text-[#0A0A0B] transition-opacity hover:opacity-90 disabled:opacity-40 whitespace-nowrap shrink-0"
          >
            <Send className="h-3.5 w-3.5" />
            Send
          </button>
        </form>
      </div>

      {/* Right Column (4 cols): Honest Athlete Context Sidebar */}
      <div className="hidden lg:flex lg:col-span-4 flex-col gap-5 overflow-y-auto">
        <div className="rounded-3xl border border-white/[0.07] bg-[#131316] p-5">
          <div className="mb-4 flex items-center justify-between border-b border-white/[0.07] pb-3">
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">Athlete Context</h3>
            <span className="font-mono text-[10px] text-[#71717A]">
              {health?.source === 'garmlink_mcp' ? 'Garmlink' : 'Not Synced'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-x-5 gap-y-5 text-xs">
            <div className="col-span-2 flex items-baseline justify-between border-b border-white/[0.06] pb-4">
              <div>
                <div className="text-[11px] text-[#71717A]">VO2 Max</div>
                <div className="mt-1 font-mono text-3xl font-semibold tabular-nums text-[#F5F5F7]">
                  {health?.vo2max ?? fitness?.vo2max ?? '—'}
                </div>
              </div>
              <div className="text-right text-[11px] text-[#71717A]">
                {health?.training_status_phrase
                  ? health.training_status_phrase.replace(/_\d+$/, '').replace(/_/g, ' ')
                  : '—'}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[#71717A]">Body Battery</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#F5F5F7]">
                {health?.body_battery != null ? `${health.body_battery}%` : '—'}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[#71717A]">Sleep</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#F5F5F7]">
                {health?.sleep_time_fmt ?? (health?.sleep_hours != null ? `${health.sleep_hours}h` : '—')}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-[#71717A]">Overnight HRV</div>
              <div className={`mt-1 font-mono text-xl font-semibold tabular-nums ${isHrvLow ? 'text-[#F0A535]' : 'text-[#F5F5F7]'}`}>
                {health?.hrv_last_night != null ? `${health.hrv_last_night} ms` : '—'}
              </div>
              <div className="text-[10px] text-[#52525B]">Base {baselineLow}–{baselineHigh} ms</div>
            </div>

            <div>
              <div className="text-[11px] text-[#71717A]">Resting HR</div>
              <div className="mt-1 font-mono text-xl font-semibold tabular-nums text-[#F5F5F7]">
                {health?.resting_hr != null ? `${health.resting_hr} bpm` : '—'}
              </div>
            </div>
          </div>

          {isHrvLow && (
            <div className="mt-4 border-l-2 border-[#F0A535] pl-3 text-[11.5px] leading-relaxed text-[#D4D4D8]">
              Overnight HRV ({health?.hrv_last_night} ms) is {hrvDropMs} ms below baseline. Favor easy Zone 2 aerobic running today.
            </div>
          )}
        </div>

        {/* VDOT Pace Zones Quick Reference */}
        {zones && (
          <div className="rounded-3xl border border-white/[0.07] bg-[#131316] p-5">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">Pace Zones</h3>
              <span className="font-mono text-[11px] text-[#A1A1AA]">
                VDOT {fitness?.vo2max ?? '—'}
              </span>
            </div>

            <div className="divide-y divide-white/[0.06] text-xs">
              <div className="flex justify-between py-2.5">
                <span className="text-[#34C77B]">Easy Z2</span>
                <span className="font-mono tabular-nums text-[#F5F5F7]">{zones.easy.label}</span>
              </div>
              <div className="flex justify-between py-2.5">
                <span className="text-[#A1A1AA]">Marathon</span>
                <span className="font-mono tabular-nums text-[#F5F5F7]">{zones.marathon.label}</span>
              </div>
              <div className="flex justify-between py-2.5">
                <span className="text-[#7C93C3]">Threshold</span>
                <span className="font-mono tabular-nums text-[#F5F5F7]">{zones.threshold.label}</span>
              </div>
              <div className="flex justify-between py-2.5">
                <span className="text-[#F0A535]">Interval</span>
                <span className="font-mono tabular-nums text-[#F5F5F7]">{zones.interval.label}</span>
              </div>
              <div className="flex justify-between py-2.5">
                <span className="text-[#FF5A36]">Rep 400m</span>
                <span className="font-mono tabular-nums text-[#F5F5F7]">{zones.rep_400m}</span>
              </div>
            </div>
          </div>
        )}

        {/* Verified PR Targets */}
        {efforts.length > 0 && (
          <div className="rounded-3xl border border-white/[0.07] bg-[#131316] p-5">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#71717A]">Personal Records</h3>
              <Trophy className="h-3.5 w-3.5 text-[#F0A535]" />
            </div>
            <div className="divide-y divide-white/[0.06] text-xs">
              {efforts.map((e) => (
                <div key={e.id} className="flex items-center justify-between py-2">
                  <span className="text-[#A1A1AA]">{e.label}</span>
                  <span className="font-mono font-semibold tabular-nums text-[#F5F5F7]">
                    {Math.floor(e.time_s / 60)}:{(e.time_s % 60).toFixed(1).padStart(4, '0')}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
