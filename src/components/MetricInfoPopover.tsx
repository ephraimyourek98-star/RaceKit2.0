import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Info, X } from 'lucide-react';

export type MetricKey = 'cs' | 'd_prime' | 'vdot' | 'acwr' | 'hrv';

interface MetricInfo {
  title: string;
  badge: string;
  summary: string;
  details: string;
  formula?: string;
  actionableTip: string;
}

export const METRIC_EXPLANATIONS: Record<MetricKey, MetricInfo> = {
  cs: {
    title: 'Critical speed (CS)',
    badge: 'Threshold pace',
    summary:
      'Highest running speed sustainable aerobically before lactate accumulates steadily.',
    details:
      'Marks the boundary between steady aerobic effort and work that draws on anaerobic capacity. Corresponds closely to 45–60 minute race pace.',
    formula: "d = CS × t + D' (linear regression slope)",
    actionableTip:
      "Effort at or slightly below CS builds aerobic durability. Effort above CS draws down D'.",
  },
  d_prime: {
    title: "D' (anaerobic reserve)",
    badge: 'Anaerobic capacity',
    summary:
      'Finite work capacity available above critical speed, measured in meters (typically 150–350 m).',
    details:
      'Depletes during surges, hills, fast starts, and finishing kicks above CS, then recovers gradually once pace drops below CS.',
    formula: "d = CS × t + D' (y-axis intercept)",
    actionableTip:
      "Larger D' (>260 m) supports stronger finishing speed; smaller D' (<190 m) pairs with steadier pacing.",
  },
  vdot: {
    title: 'VDOT',
    badge: 'Fitness index',
    summary:
      'Running fitness score derived from recent race performances.',
    details:
      'Developed by Dr. Jack Daniels to estimate effective oxygen cost and running economy across 400 m through the marathon and set training paces.',
    formula: 'Inverted Daniels %vVO2max & oxygen cost curves',
    actionableTip:
      'Train at your current VDOT rather than a goal race time to keep session loads realistic.',
  },
  acwr: {
    title: 'Acute-to-chronic workload ratio (ACWR)',
    badge: 'Training load',
    summary:
      'Ratio of recent 7-day load to the rolling 28-day weekly average.',
    details:
      'Values between 0.8 and 1.3 reflect steady progression with lower spike risk. Values above 1.5 signal a rapid jump in load.',
    formula: 'ACWR = Acute load (7d sum) / Chronic load (28d weekly avg)',
    actionableTip:
      'Keep weekly training load increases near 10–15% to stay between 0.8 and 1.3.',
  },
  hrv: {
    title: 'HRV baseline',
    badge: 'Recovery',
    summary:
      'Overnight heart rate variability compared with your rolling 7-day baseline.',
    details:
      'Measures beat-to-beat variation in milliseconds. Values within or above baseline indicate normal recovery; sustained drops can reflect fatigue or illness.',
    formula: 'rMSSD (root mean square of successive differences)',
    actionableTip:
      'When HRV falls below baseline, favor easy runs or rest instead of scheduled hard intervals.',
  },
};

interface MetricInfoPopoverProps {
  metricKey: MetricKey;
  inlineLabel?: string;
  iconOnly?: boolean;
}

export function MetricInfoPopover({
  metricKey,
  inlineLabel,
  iconOnly = false,
}: MetricInfoPopoverProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [offsetX, setOffsetX] = useState(0);
  const [openBelow, setOpenBelow] = useState(false);
  const [caretLeft, setCaretLeft] = useState<number | null>(null);
  const info = METRIC_EXPLANATIONS[metricKey];
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;

    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen) {
      setOffsetX(0);
      setOpenBelow(false);
      setCaretLeft(null);
      return;
    }

    const updatePosition = () => {
      const trigger = triggerRef.current;
      const panel = panelRef.current;
      if (!trigger || !panel) return;

      const margin = 16;
      const gap = 8;
      const triggerRect = trigger.getBoundingClientRect();
      const panelWidth = panel.offsetWidth;
      const panelHeight = panel.offsetHeight;
      const centerX = triggerRect.left + triggerRect.width / 2;

      let dx = 0;
      const idealLeft = centerX - panelWidth / 2;
      const idealRight = centerX + panelWidth / 2;

      if (idealLeft < margin) {
        dx = margin - idealLeft;
      } else if (idealRight > window.innerWidth - margin) {
        dx = window.innerWidth - margin - idealRight;
      }

      const fitsAbove = triggerRect.top - gap - panelHeight >= margin;
      const fitsBelow = triggerRect.bottom + gap + panelHeight <= window.innerHeight - margin;
      const shouldOpenBelow = !fitsAbove && fitsBelow;

      const rawCaret = panelWidth / 2 - dx;
      const clampedCaret = Math.min(Math.max(rawCaret, 16), Math.max(16, panelWidth - 16));

      setOffsetX(dx);
      setOpenBelow(shouldOpenBelow);
      setCaretLeft(clampedCaret);
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [isOpen]);

  if (!info) return null;

  return (
    <div className="relative inline-flex items-center" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="rk-focus inline-flex min-h-[28px] min-w-[28px] items-center justify-center gap-1 rounded-lg px-1 text-[#85858b] transition-[color,transform] duration-150 ease-[var(--ease-rk)] hover:text-[#ededed] active:scale-[0.98]"
        aria-label={`Explain ${info.title}`}
        aria-expanded={isOpen}
        title={info.title}
      >
        {!iconOnly && inlineLabel && (
          <span className="text-xs font-medium">{inlineLabel}</span>
        )}
        <Info className="h-4 w-4 shrink-0" strokeWidth={1.5} />
      </button>

      {isOpen && (
        <div
          ref={panelRef}
          className={`absolute left-1/2 z-50 w-72 max-w-[calc(100vw-32px)] ${
            openBelow ? 'top-full mt-2' : 'bottom-full mb-2'
          }`}
          style={{
            transform: `translateX(calc(-50% + ${offsetX}px))`,
          }}
          role="dialog"
          aria-label={info.title}
        >
          <div
            className="rk-rise-in relative rounded-xl border border-[#ededed]/[0.08] bg-[#232325] p-4 text-xs text-[#ededed] shadow-[0_8px_24px_rgba(0,0,0,0.4)]"
            style={{ animationDuration: '180ms' }}
          >
            <div className="flex items-start justify-between gap-3 border-b border-[#ededed]/[0.08] pb-3">
              <div>
                <div className="text-xs font-medium text-[#ededed]">{info.title}</div>
                <div className="mt-1 text-xs text-[#a1a1a6]">{info.badge}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsOpen(false);
                  triggerRef.current?.focus();
                }}
                aria-label="Close"
                className="rk-focus inline-flex min-h-[28px] min-w-[28px] shrink-0 items-center justify-center rounded-lg text-[#85858b] transition-[color,background-color,transform] duration-150 ease-[var(--ease-rk)] hover:bg-[#ededed]/[0.08] hover:text-[#ededed] active:scale-[0.98]"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <p className="mt-3 text-xs leading-relaxed text-[#ededed]">{info.summary}</p>

            <p className="mt-2 text-xs leading-relaxed text-[#a1a1a6]">{info.details}</p>

            {info.formula && (
              <div className="mt-3 rounded-md border border-[#ededed]/[0.08] bg-[#19191b] px-3 py-2 font-mono text-xs tabular-nums text-[#ededed]">
                {info.formula}
              </div>
            )}

            <div className="mt-3 border-t border-[#ededed]/[0.08] pt-3 text-xs leading-relaxed text-[#a1a1a6]">
              <span className="font-medium text-[#ededed]">Note:</span> {info.actionableTip}
            </div>

            {/* Pointer caret */}
            <div
              className={`absolute -translate-x-1/2 border-4 border-transparent ${
                openBelow
                  ? 'bottom-full border-b-[#232325]'
                  : 'top-full border-t-[#232325]'
              }`}
              style={{ left: caretLeft != null ? `${caretLeft}px` : '50%' }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
