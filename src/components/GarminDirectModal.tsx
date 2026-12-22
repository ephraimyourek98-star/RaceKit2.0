import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, KeyRound, Link2, Loader2, ShieldCheck, X } from 'lucide-react';
import { getSupabaseAccessToken } from '../lib/firebaseService';

interface GarminDirectModalProps {
  isOpen: boolean;
  connected: boolean;
  signedIn?: boolean;
  onClose: () => void;
  onConnectKey: (apiKey: string) => Promise<{ ok: boolean; error?: string }>;
  onDisconnect: () => Promise<void>;
  onFallbackGarmlink?: () => void;
}

type KeySource = 'env' | 'supabase' | 'cookie' | 'none';

export function GarminDirectModal({
  isOpen,
  connected,
  signedIn = false,
  onClose,
  onConnectKey,
  onDisconnect,
  onFallbackGarmlink,
}: GarminDirectModalProps) {
  const [apiKey, setApiKey] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hybridGarmlinkLinked, setHybridGarmlinkLinked] = useState(false);
  const [keySource, setKeySource] = useState<KeySource>('none');
  const [envConfigured, setEnvConfigured] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setApiKey('');

    let active = true;
    void getSupabaseAccessToken()
      .then((sbTok) => {
        const headers: Record<string, string> = {};
        if (sbTok) headers['x-supabase-token'] = sbTok;
        return fetch('/api/garmin/status', { headers, credentials: 'same-origin' });
      })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            hybrid_garmlink_linked?: boolean;
            key_source?: KeySource;
            env_configured?: boolean;
          } | null
        ) => {
          if (active && data) {
            setHybridGarmlinkLinked(Boolean(data.hybrid_garmlink_linked));
            setKeySource(data.key_source ?? 'none');
            setEnvConfigured(Boolean(data.env_configured));
          }
        }
      )
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      active = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setError('Paste your Garmin Personal API key first.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const res = await onConnectKey(trimmed);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error || 'Could not verify this Garmin Personal API key.');
      return;
    }
    setApiKey('');
    onClose();
  };

  const persistenceLabel =
    keySource === 'env'
      ? 'Saved in Server Env Var (shared fallback)'
      : signedIn && (connected || keySource === 'cookie' || keySource === 'supabase')
        ? 'Encrypted in your Firebase account + 1-year HttpOnly cookie (syncs across devices)'
        : keySource === 'cookie'
          ? 'Saved in 1-year HttpOnly cookie (sign in to sync across devices)'
          : envConfigured
            ? 'Server env key configured'
            : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Connect Garmin Connect Direct"
    >
      <div className="fixed inset-0 bg-black/75 rk-fade-in" onClick={onClose} aria-hidden="true" />
      <div
        className="rk-rise-in relative z-10 max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl border border-white/[0.11] bg-[#18202E] p-5 text-[#F8FAFC] shadow-2xl sm:max-w-md sm:rounded-2xl sm:p-6"
        style={{ paddingBottom: 'calc(1.25rem + env(safe-area-inset-bottom, 0px))' }}
      >
        {/* Mobile grab handle */}
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/20 sm:hidden" aria-hidden="true" />

        <div className="flex items-start justify-between gap-3 border-b border-white/[0.11] pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#1A9FFF]/30 bg-[#1A9FFF]/15 text-[#1A9FFF]">
              <KeyRound className="h-4 w-4" strokeWidth={1.75} />
            </div>
            <div>
              <h2 className="text-base font-semibold text-[#F8FAFC]">Connect Garmin Direct</h2>
              <p className="text-xs text-[#94A3B8]">
                Official Garmin Personal API · Unlimited 365-day sync
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rk-focus flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-[#222C3D] hover:text-[#F8FAFC]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          {/* Hybrid Sync Status Banner */}
          <div className="rounded-xl border border-white/[0.1] bg-[#111621] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#F8FAFC]">Hybrid Sync Status</span>
              {connected && hybridGarmlinkLinked ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#22C55E]/15 px-2 py-0.5 text-[11px] font-medium text-[#22C55E]">
                  <CheckCircle2 className="h-3 w-3" />
                  Direct + Garmlink Active
                </span>
              ) : connected ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#1A9FFF]/15 px-2 py-0.5 text-[11px] font-medium text-[#1A9FFF]">
                  Direct Connected
                </span>
              ) : hybridGarmlinkLinked ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-[#22C55E]/15 px-2 py-0.5 text-[11px] font-medium text-[#22C55E]">
                  Garmlink Linked
                </span>
              ) : (
                <span className="text-[11px] text-[#94A3B8]">Not linked</span>
              )}
            </div>
            <p className="mt-1.5 leading-relaxed text-[#94A3B8]">
              Garmin Direct pulls unlimited 365-day runs, sleep, HRV, and raw .FIT splits instantly.
              Linking Garmlink alongside it also fills Training Readiness, 4-Week Load Focus,
              Lactate Threshold, Watch Race Forecast, Accepted PRs, and Shoe Mileage.
            </p>
            {persistenceLabel && (
              <div className="mt-2 flex items-center gap-1.5 border-t border-white/[0.08] pt-2 text-[11px] text-[#22C55E]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                <span>{persistenceLabel}</span>
              </div>
            )}
          </div>

          <ol className="space-y-2 rounded-xl border border-white/[0.09] bg-[#111621] p-3.5 text-[#CBD5E1]">
            <li className="flex items-start gap-2">
              <span className="font-semibold text-[#1A9FFF]">1.</span>
              <span>
                Open{' '}
                <a
                  href="https://connect.garmin.com/app/settings/personalApiToken"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-[#1A9FFF] underline underline-offset-2 hover:opacity-85"
                >
                  Garmin Personal API Settings
                  <ExternalLink className="h-3 w-3" />
                </a>{' '}
                while signed into Garmin Connect.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-semibold text-[#1A9FFF]">2.</span>
              <span>
                Click <strong>Create Key</strong>, pick <strong>1 year</strong>, and copy it (Garmin
                only shows it once).
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="font-semibold text-[#1A9FFF]">3.</span>
              <span>
                {signedIn
                  ? 'Paste it below — RaceKit encrypts it with AES-256-GCM and saves it to your signed-in Firebase account so it follows you across every device and deploy.'
                  : 'Paste it below — RaceKit encrypts it in a 1-year HttpOnly cookie on this browser. Sign in to sync your encrypted key across devices.'}
              </span>
            </li>
          </ol>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#FCA5A5]"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label
                htmlFor="garmin-personal-api-key"
                className="mb-1.5 block font-medium text-[#CBD5E1]"
              >
                Garmin Personal API Key
              </label>
              <input
                id="garmin-personal-api-key"
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="GCDC_..."
                className="rk-focus min-h-[44px] w-full rounded-lg border border-white/[0.12] bg-[#0B0F17] px-3 py-2.5 font-mono text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
              />
            </div>

            <div className="flex items-center gap-2 text-[11px] text-[#94A3B8]">
              <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#22C55E]" />
              <span>
                Encrypted with AES-256-GCM in a 1-year HttpOnly cookie and your signed-in account.
                Read-only access; revocable anytime in Garmin Connect.
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
              {connected && (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={async () => {
                    setSubmitting(true);
                    await onDisconnect();
                    setSubmitting(false);
                    onClose();
                  }}
                  className="mr-auto min-h-[42px] rounded-lg border border-[#EF4444]/35 bg-[#EF4444]/10 px-3 py-2 text-xs font-medium text-[#FCA5A5] hover:bg-[#EF4444]/20 disabled:opacity-50"
                >
                  Disconnect
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] rounded-lg border border-white/[0.11] px-3.5 py-2 text-xs font-medium text-[#CBD5E1] hover:text-[#F8FAFC]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !apiKey.trim()}
                className="rk-focus inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-[#1A9FFF] px-4 py-2 text-xs font-semibold text-[#0B0F17] hover:opacity-90 disabled:opacity-45"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {submitting
                  ? 'Verifying & Syncing…'
                  : connected
                    ? 'Update Key & Sync'
                    : 'Connect & Sync 365 Days'}
              </button>
            </div>
          </form>

          {onFallbackGarmlink && (
            <div className="border-t border-white/[0.09] pt-3">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onFallbackGarmlink();
                }}
                className="rk-focus flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-white/[0.11] bg-[#222C3D] px-3 py-2 text-xs font-medium text-[#F8FAFC] transition-colors hover:bg-white/[0.1]"
              >
                <Link2 className="h-3.5 w-3.5 text-[#1A9FFF]" />
                <span>
                  {hybridGarmlinkLinked
                    ? 'Reconnect Garmlink Companion (Hybrid Sync)'
                    : connected
                      ? 'Add Garmlink Companion for Readiness, Load & Shoes'
                      : 'Or Connect via Garmlink OAuth'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
