import { useEffect, useState } from 'react';
import { Dumbbell, Gauge, MessageSquareText, Watch } from 'lucide-react';

interface MobileTabItem {
  label: string;
  active: boolean;
  index: number;
}

function getTabIcon(label: string) {
  const lower = label.toLowerCase();
  if (lower.includes('strength') || lower.includes('lift')) return Dumbbell;
  if (lower.includes('predict') || lower.includes('race')) return Gauge;
  if (lower.includes('coach')) return MessageSquareText;
  return Watch;
}

/**
 * Fixed native-feeling bottom tab bar for mobile & tablet viewports (< 1024px).
 * Stays automatically synchronized with App's primary navigation without duplicating state,
 * and hides itself whenever a modal dialog or slide-over drawer is open.
 */
export function MobileBottomNav() {
  const [tabs, setTabs] = useState<MobileTabItem[]>([]);
  const [modalOpen, setModalOpen] = useState(false);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const readState = () => {
      const nav = document.querySelector('nav[aria-label="Primary navigation"]');
      if (nav) {
        const buttons = Array.from(nav.querySelectorAll('button'));
        const nextTabs: MobileTabItem[] = buttons.map((btn, index) => ({
          label: (btn.textContent ?? '').trim() || `Tab ${index + 1}`,
          active: btn.getAttribute('aria-current') === 'page',
          index,
        }));
        setTabs((prev) => {
          if (
            prev.length === nextTabs.length &&
            prev.every(
              (item, idx) =>
                item.label === nextTabs[idx].label && item.active === nextTabs[idx].active
            )
          ) {
            return prev;
          }
          return nextTabs;
        });
      }

      const hasOpenModal = Boolean(
        document.querySelector('[role="dialog"][aria-modal="true"]')
      );
      setModalOpen(hasOpenModal);
    };

    readState();

    const observer = new MutationObserver(() => {
      readState();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-current', 'aria-modal', 'role'],
    });

    return () => observer.disconnect();
  }, []);

  if (tabs.length === 0 || modalOpen) return null;

  const handleSelect = (index: number) => {
    const nav = document.querySelector('nav[aria-label="Primary navigation"]');
    const buttons = nav ? Array.from(nav.querySelectorAll('button')) : [];
    const target = buttons[index];
    if (target instanceof HTMLButtonElement) {
      target.click();
    }
  };

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-white/[0.11] bg-[#0B0F17]/95 backdrop-blur-xl lg:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
    >
      <div
        className="mx-auto grid max-w-lg items-center px-2 py-1.5"
        style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}
      >
        {tabs.map((tab) => {
          const Icon = getTabIcon(tab.label);
          return (
            <button
              key={`${tab.index}-${tab.label}`}
              type="button"
              aria-current={tab.active ? 'page' : undefined}
              onClick={() => handleSelect(tab.index)}
              className={`rk-focus relative flex min-h-[48px] flex-col items-center justify-center gap-1 rounded-xl px-2 py-1.5 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.96] ${
                tab.active
                  ? 'text-[#1A9FFF]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              {tab.active && (
                <span
                  aria-hidden="true"
                  className="absolute top-0.5 h-0.5 w-7 rounded-full bg-[#1A9FFF]"
                />
              )}
              <Icon
                className="h-5 w-5 shrink-0"
                strokeWidth={tab.active ? 2 : 1.6}
                aria-hidden="true"
              />
              <span className="text-[11px] font-medium leading-none tracking-tight">
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
