import { type FormEvent, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  RotateCw,
  Send,
} from 'lucide-react';
import type { PredictorRacePrediction } from '../lib/predictionEngine';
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
  predictions?: PredictorRacePrediction[];
  efforts?: Effort[];
  draft: string;
  onChangeDraft: (text: string) => void;
  onSendMessage: (text: string) => void;
}

const QUICK_PROMPTS = [
  'Analyze my most recent run',
  'Adjust pace zones from my latest PR',
  "Suggest tomorrow's workout based on recovery",
  'Compare aerobic load over 4 weeks',
];

function formatStatusPhrase(raw: string): string {
  const cleaned = raw.replace(/_\d+$/, '').replace(/_/g, ' ').trim().toLowerCase();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : '—';
}

function formatEffortTime(timeS: number): string {
  const mins = Math.floor(timeS / 60);
  const secs = (timeS % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

export function AiCoachView({
  messages,
  sending,
  garmlink,
  activities,
  health,
  fitness,
  zones,
  predictions = [],
  efforts = [],
  draft,
  onChangeDraft,
  onSendMessage,
}: AiCoachViewProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const hasMountedRef = useRef(false);
  const prevCountRef = useRef(messages.length);
  const prevSendingRef = useRef(sending);

  const hrvBaseLow: number | null = health?.hrv_baseline_low ?? null;
  const hrvBaseHigh: number | null = health?.hrv_baseline_high ?? null;
  const lastNightHrv = health?.hrv_last_night;
  const weeklyAvgHrv = health?.hrv_weekly_avg;
  const belowBaseline =
    hrvBaseLow != null && lastNightHrv != null && lastNightHrv < hrvBaseLow;
  const belowWeeklyAvg =
    hrvBaseLow != null &&
    lastNightHrv != null &&
    weeklyAvgHrv != null &&
    lastNightHrv < weeklyAvgHrv * 0.8;
  const isHrvLow = belowBaseline || belowWeeklyAvg;
  const hrvDropMs =
    belowBaseline && hrvBaseLow != null && lastNightHrv != null
      ? Math.round(hrvBaseLow - lastNightHrv)
      : belowWeeklyAvg && weeklyAvgHrv != null && lastNightHrv != null
        ? Math.round(weeklyAvgHrv - lastNightHrv)
        : 0;
  const hrvDropRef = belowBaseline ? 'baseline' : 'weekly avg';

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      prevCountRef.current = messages.length;
      prevSendingRef.current = sending;
      return;
    }

    const addedMessage = messages.length > prevCountRef.current;
    const startedSending = sending && !prevSendingRef.current;
    prevCountRef.current = messages.length;
    prevSendingRef.current = sending;

    if (addedMessage || startedSending) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages.length, sending]);

  const sendDraft = () => {
    const cleaned = draft.trim();
    if (!cleaned || sending) return;
    onChangeDraft('');
    onSendMessage(cleaned);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    sendDraft();
  };

  const fmtSplitMmSs = (sec: number): string => {
    const s = Math.round(Math.max(1, sec));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  const marathonPred = predictions.find((p) => p.distance_label === 'Marathon');
  const tenKPred = predictions.find((p) => p.distance_label === '10K');
  const milePred = predictions.find((p) => p.distance_label === 'Mile');
  const rep400Label =
    milePred && milePred.time_s > 0
      ? fmtSplitMmSs(Math.max(40, milePred.time_s / 4 - 4))
      : zones?.rep_400m ?? '—';

  const zoneRows = zones
    ? [
        { label: 'Easy Z2', dot: 'bg-[#4cc38a]', value: zones.easy.label },
        marathonPred?.isTheoretical
          ? {
              label: '10K / Tempo',
              dot: 'bg-[#85858b]',
              value:
                tenKPred && tenKPred.pace_per_mile_s > 0
                  ? `${tenKPred.pace_per_mile}/mi`
                  : zones.threshold.label,
            }
          : { label: 'Marathon', dot: 'bg-[#85858b]', value: zones.marathon.label },
        { label: 'Threshold', dot: 'bg-[#7c93c3]', value: zones.threshold.label },
        { label: 'Interval', dot: 'bg-[#d99b38]', value: zones.interval.label },
        { label: 'Rep 400m', dot: 'bg-[#FF5A36]', value: rep400Label },
      ]
    : [];

  return (
    <div className="grid grid-cols-1 gap-4 lg:h-[calc(100vh-128px)] lg:min-h-[600px] lg:grid-cols-[minmax(0,1fr)_320px]">
      {/* Main chat column */}
      <section className="flex min-h-[520px] flex-col overflow-hidden rounded-2xl border border-[#ededed]/[0.08] bg-[#19191b] lg:h-full lg:min-h-0">
        {/* Header */}
        <header className="border-b border-[#ededed]/[0.08] px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-base font-medium text-[#ededed]">Running coach</h1>
              <p className="mt-1 text-xs text-[#85858b]">
                Uses your PRs, critical speed, and synced watch metrics
              </p>
            </div>

            <div className="flex items-center gap-3 font-mono text-xs tabular-nums text-[#85858b]">
              <span
                className={`inline-flex items-center gap-2 ${
                  garmlink.connected ? 'text-[#4cc38a]' : 'text-[#85858b]'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    garmlink.connected ? 'bg-[#4cc38a]' : 'bg-[#85858b]'
                  }`}
                />
                {garmlink.connected ? 'Live' : 'Not synced'}
              </span>
              <span className="border-l border-[#ededed]/[0.08] pl-3 tabular-nums">
                {activities.length} {activities.length === 1 ? 'run' : 'runs'}
              </span>
            </div>
          </div>

          {/* Quick prompts */}
          <div className="mt-4 flex flex-wrap gap-2">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={sending}
                onClick={() => onSendMessage(prompt)}
                className="rk-focus rounded-lg border border-[#ededed]/[0.08] bg-[#232325] px-3 py-2 text-left text-xs text-[#a1a1a6] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[#ededed]/[0.08] hover:text-[#ededed] active:scale-[0.98] disabled:opacity-50"
              >
                {prompt}
              </button>
            ))}
          </div>
        </header>

        {/* Message stream */}
        <div
          className="flex-1 space-y-4 overflow-y-auto px-4 py-5 sm:px-6"
          data-testid="coach-messages"
        >
          {messages.map((m, index) => {
            const isUser = m.role === 'user';
            const isLast = index === messages.length - 1;

            return (
              <div
                key={m.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={
                    isUser
                      ? 'max-w-[85%] rounded-xl border border-[#ededed]/[0.08] border-l-2 border-l-[#FF5A36] bg-[#232325] px-4 py-3 text-xs leading-relaxed text-[#ededed]'
                      : m.error
                        ? 'max-w-[85%] rounded-xl border border-[#e5484d]/30 bg-[#e5484d]/10 px-4 py-3 text-xs leading-relaxed text-[#ededed]'
                        : `w-full max-w-[68ch] text-xs leading-relaxed text-[#ededed] ${
                            !isLast ? 'border-b border-[#ededed]/[0.08] pb-4' : 'pb-1'
                          }`
                  }
                >
                  {m.error && (
                    <div className="mb-2 flex items-center gap-2 font-medium text-[#ededed]">
                      <AlertCircle
                        className="h-4 w-4 shrink-0 text-[#e5484d]"
                        strokeWidth={1.5}
                      />
                      <span>Coach request failed</span>
                    </div>
                  )}

                  {isUser ? (
                    m.content
                  ) : (
                    <ReactMarkdown
                      components={{
                        h1: ({ children }) => (
                          <h3 className="mt-3 mb-1 text-sm font-medium text-[#ededed]">
                            {children}
                          </h3>
                        ),
                        h2: ({ children }) => (
                          <h4 className="mt-3 mb-1 text-xs font-medium text-[#ededed]">
                            {children}
                          </h4>
                        ),
                        h3: ({ children }) => (
                          <h5 className="mt-2 mb-1 text-xs font-medium text-[#a1a1a6]">
                            {children}
                          </h5>
                        ),
                        p: ({ children }) => (
                          <p className="mt-2 first:mt-0 leading-relaxed text-[#ededed]">
                            {children}
                          </p>
                        ),
                        ul: ({ children }) => (
                          <ul className="my-2 ml-4 list-disc space-y-1 text-[#ededed]">
                            {children}
                          </ul>
                        ),
                        ol: ({ children }) => (
                          <ol className="my-2 ml-4 list-decimal space-y-1 text-[#ededed]">
                            {children}
                          </ol>
                        ),
                        li: ({ children }) => (
                          <li className="leading-relaxed tabular-nums">{children}</li>
                        ),
                        code: ({ children }) => (
                          <code className="rounded border border-[#ededed]/[0.08] bg-[#232325] px-1 font-mono text-xs tabular-nums text-[#ededed]">
                            {children}
                          </code>
                        ),
                        strong: ({ children }) => (
                          <strong className="font-medium text-[#ededed]">{children}</strong>
                        ),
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
                        className="rk-focus inline-flex items-center gap-2 rounded-lg border border-[#e5484d]/30 bg-[#232325] px-3 py-2 text-xs font-medium text-[#ededed] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[#e5484d]/10 active:scale-[0.98] disabled:opacity-50"
                      >
                        <RotateCw className="h-4 w-4" strokeWidth={1.5} />
                        Retry request
                      </button>
                    </div>
                  )}

                  {m.tool_actions && m.tool_actions.length > 0 && (
                    <div className="mt-3 space-y-2 border-t border-[#ededed]/[0.08] pt-3">
                      {m.tool_actions.map((act, idx) => (
                        <div
                          key={idx}
                          className="flex items-center gap-2 text-xs text-[#4cc38a]"
                        >
                          <CheckCircle2
                            className="h-4 w-4 shrink-0"
                            strokeWidth={1.5}
                          />
                          <span>{act}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <span className="mt-1 font-mono text-xs tabular-nums text-[#85858b]">
                  {m.timestamp}
                </span>
              </div>
            );
          })}

          {sending && (
            <div className="flex items-start rk-fade-in">
              <div className="inline-flex items-center gap-2 py-2 text-xs text-[#a1a1a6]">
                <RefreshCw
                  className="h-4 w-4 animate-spin text-[#a1a1a6]"
                  strokeWidth={1.5}
                />
                <span>Reviewing watch data and preparing a reply</span>
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {/* Composer */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-[#ededed]/[0.08] bg-[#19191b] px-4 py-4 sm:px-6"
        >
          <div className="flex items-end gap-3">
            <textarea
              rows={draft.length > 90 ? 3 : 1}
              aria-label="Ask coach"
              value={draft}
              onChange={(e) => onChangeDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendDraft();
                }
              }}
              placeholder="Ask coach"
              className="rk-focus min-h-[40px] max-h-36 flex-1 resize-none rounded-lg border border-[#ededed]/[0.08] bg-[#232325] px-4 py-2 text-xs leading-5 text-[#ededed] placeholder:text-[#a1a1a6] transition-colors duration-150 ease-[var(--ease-rk)]"
            />
            <button
              type="submit"
              disabled={sending || !draft.trim()}
              className="rk-focus inline-flex min-h-[40px] shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#FF5A36] px-4 py-2 text-xs font-medium text-[#0f0f10] transition-[background-color,opacity,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[#FF5A36]/90 active:scale-[0.98] disabled:opacity-40"
            >
              <Send className="h-4 w-4" strokeWidth={1.5} />
              Send
            </button>
          </div>
          <div className="mt-2 hidden items-center gap-3 text-xs text-[#85858b] sm:flex">
            <span className="inline-flex items-center gap-2">
              <kbd className="rk-keycap">Enter</kbd>
              <span>send</span>
            </span>
            <span className="inline-flex items-center gap-2">
              <kbd className="rk-keycap">Shift</kbd>
              <kbd className="rk-keycap">Enter</kbd>
              <span>new line</span>
            </span>
          </div>
        </form>
      </section>

      {/* Context rail: stacked below chat on < lg, right column on lg+ */}
      <aside className="flex flex-col gap-4 lg:min-h-0 lg:overflow-y-auto">
        <div className="rounded-2xl border border-[#ededed]/[0.08] bg-[#19191b] p-5">
          <div className="mb-3 flex items-center justify-between border-b border-[#ededed]/[0.08] pb-3">
            <h2 className="text-xs font-medium text-[#ededed]">Athlete context</h2>
            <span className="font-mono text-xs text-[#85858b]">
              {health?.source === 'garmlink_mcp' ? 'Garmlink' : 'Not synced'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-x-4 gap-y-4 text-xs">
            <div className="col-span-2 flex items-baseline justify-between gap-2 border-b border-[#ededed]/[0.08] pb-4">
              <div>
                <div className="text-xs text-[#85858b]">VO2 max</div>
                <div className="mt-1 font-mono text-2xl font-medium tabular-nums text-[#ededed]">
                  {health?.vo2max ?? fitness?.vo2max ?? '—'}
                </div>
              </div>
              <div className="text-right text-xs text-[#a1a1a6]">
                {health?.training_status_phrase
                  ? formatStatusPhrase(health.training_status_phrase)
                  : '—'}
              </div>
            </div>

            <div>
              <div className="text-xs text-[#85858b]">Body battery</div>
              <div className="mt-1 font-mono text-lg font-medium tabular-nums text-[#ededed]">
                {health?.body_battery != null ? `${health.body_battery}%` : '—'}
              </div>
            </div>

            <div>
              <div className="text-xs text-[#85858b]">Sleep</div>
              <div className="mt-1 font-mono text-lg font-medium tabular-nums text-[#ededed]">
                {health?.sleep_time_fmt ??
                  (health?.sleep_hours != null ? `${health.sleep_hours}h` : '—')}
              </div>
            </div>

            <div>
              <div className="text-xs text-[#85858b]">Overnight HRV</div>
              <div
                className={`mt-1 font-mono text-lg font-medium tabular-nums ${
                  isHrvLow ? 'text-[#d99b38]' : 'text-[#ededed]'
                }`}
              >
                {lastNightHrv != null ? `${lastNightHrv} ms` : '—'}
              </div>
              <div className="mt-1 font-mono text-xs tabular-nums text-[#85858b]">
                {hrvBaseLow != null && hrvBaseHigh != null
                  ? `Base ${hrvBaseLow}–${hrvBaseHigh} ms`
                  : 'Baseline pending'}
              </div>
            </div>

            <div>
              <div className="text-xs text-[#85858b]">Resting HR</div>
              <div className="mt-1 font-mono text-lg font-medium tabular-nums text-[#ededed]">
                {health?.resting_hr != null ? `${health.resting_hr} bpm` : '—'}
              </div>
            </div>
          </div>

          {isHrvLow && lastNightHrv != null && (
            <div className="mt-4 border-l-2 border-[#d99b38] pl-3 text-xs leading-relaxed text-[#a1a1a6]">
              Overnight HRV (
              <span className="font-mono tabular-nums text-[#ededed]">
                {lastNightHrv} ms
              </span>
              ) is{' '}
              {hrvDropMs > 0 ? (
                <>
                  <span className="font-mono tabular-nums text-[#ededed]">
                    {hrvDropMs} ms
                  </span>{' '}
                  below {hrvDropRef}
                </>
              ) : (
                <>below {hrvDropRef}</>
              )}
              . Favor easy Zone 2 running today.
            </div>
          )}
        </div>

        {/* Pace zones */}
        {zones && (
          <div className="rounded-2xl border border-[#ededed]/[0.08] bg-[#19191b] p-5">
            <div className="mb-3 flex items-center justify-between border-b border-[#ededed]/[0.08] pb-3">
              <h2 className="text-xs font-medium text-[#ededed]">Pace zones</h2>
              <span className="font-mono text-xs tabular-nums text-[#85858b]">
                VDOT {fitness?.vo2max ?? '—'}
              </span>
            </div>

            <div className="divide-y divide-[#ededed]/[0.08] text-xs">
              {zoneRows.map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between py-2"
                >
                  <span className="flex items-center gap-2 text-[#a1a1a6]">
                    <span className={`h-1.5 w-1.5 rounded-full ${row.dot}`} />
                    {row.label}
                  </span>
                  <span className="font-mono tabular-nums text-[#ededed]">
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Personal records */}
        {efforts.length > 0 && (
          <div className="rounded-2xl border border-[#ededed]/[0.08] bg-[#19191b] p-5">
            <div className="mb-3 flex items-center justify-between border-b border-[#ededed]/[0.08] pb-3">
              <h2 className="text-xs font-medium text-[#ededed]">Personal records</h2>
              <span className="font-mono text-xs tabular-nums text-[#85858b]">
                {efforts.length}
              </span>
            </div>
            <div className="divide-y divide-[#ededed]/[0.08] text-xs">
              {efforts.map((e) => (
                <div key={e.id} className="flex items-center justify-between py-2">
                  <span className="text-[#a1a1a6]">{e.label}</span>
                  <span className="font-mono font-medium tabular-nums text-[#ededed]">
                    {formatEffortTime(e.time_s)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
