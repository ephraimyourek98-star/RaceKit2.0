import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Lock,
  Mail,
  User,
  X,
} from 'lucide-react';
import {
  isSupabaseConfigured,
  resetUserPassword,
  signInWithEmailPassword,
  signInWithGoogle,
  signUpWithEmailPassword,
  startDemoModeSession,
  type UserProfile,
} from '../lib/supabaseClient';

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUserAuthenticated: (user: UserProfile) => void;
  currentUser: UserProfile | null;
  onSignOut: () => void;
}

export function AuthModal({
  isOpen,
  onClose,
  onUserAuthenticated,
  currentUser,
  onSignOut,
}: AuthModalProps) {
  const [mode, setMode] = useState<'login' | 'signup' | 'forgot'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setPassword('');
    setMode('login');
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    setLoading(true);
    try {
      const { error } = await signInWithGoogle();
      if (error) {
        setErrorMsg(error.message);
      }
      // When Supabase is configured, this initiates external Google OAuth redirect to accounts.google.com
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setLoading(true);

    try {
      if (mode === 'login') {
        const { user, error } = await signInWithEmailPassword(email, password);
        if (error) throw error;
        if (user) {
          onUserAuthenticated(user);
          onClose();
        }
      } else if (mode === 'signup') {
        const { user, error } = await signUpWithEmailPassword(email, password, name);
        if (error) throw error;
        if (user) {
          onUserAuthenticated(user);
          onClose();
        }
      } else if (mode === 'forgot') {
        const { error } = await resetUserPassword(email);
        if (error) throw error;
        setSuccessMsg(`Password reset instructions sent to ${email}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoMode = () => {
    const demo = startDemoModeSession();
    onUserAuthenticated(demo);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div
        className="fixed inset-0 bg-black/70 rk-fade-in"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className="relative z-10 w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl border border-white/[0.08] bg-[#19191b] p-6 text-[#ededed] shadow-[0_16px_48px_rgba(0,0,0,0.45)] rk-rise-in"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-modal-title"
      >
        {currentUser ? (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#232325] text-[#ededed]">
                  <User className="h-4 w-4" strokeWidth={1.5} />
                </div>
                <div className="min-w-0">
                  <h2 id="auth-modal-title" className="text-lg font-medium text-[#ededed] truncate">
                    {currentUser.name}
                  </h2>
                  <p className="text-xs text-[#85858b] truncate">
                    {currentUser.is_demo ? 'Guest demo account' : currentUser.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#85858b] hover:bg-[#232325] hover:text-[#ededed] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
                aria-label="Close"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#232325] p-4 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[#a1a1a6]">Account type</span>
                <span className="font-medium text-[#ededed]">
                  {currentUser.is_demo ? 'Sample account' : 'Signed-in runner'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[#a1a1a6]">Weekly target</span>
                <span className="font-mono tabular-nums font-medium text-[#ededed]">
                  {currentUser.weekly_target_miles} mpw
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[#a1a1a6]">Data isolation</span>
                <span className="font-medium text-[#4cc38a]">Private sandbox</span>
              </div>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  onSignOut();
                  setMode('login');
                }}
                className="flex-1 h-10 inline-flex items-center justify-center gap-2 rounded-lg border border-[#e5484d]/40 bg-[#e5484d]/10 px-4 text-xs font-medium text-[#ededed] hover:bg-[#e5484d]/20 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#e5484d]" aria-hidden="true" />
                <span>Sign out</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="flex-1 h-10 rounded-lg bg-[#FF5A36] px-4 text-xs font-medium text-[#0f0f10] hover:bg-[#FF5A36]/90 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
              >
                Continue
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <h2 id="auth-modal-title" className="text-lg font-medium text-[#ededed]">
                  {mode === 'login'
                    ? 'Sign in to RaceKit'
                    : mode === 'signup'
                      ? 'Create RaceKit account'
                      : 'Reset password'}
                </h2>
                <p className="text-xs text-[#85858b]">
                  {mode === 'forgot'
                    ? 'Enter your email to receive recovery instructions'
                    : 'Race predictions, critical speed modeling, and pacing zones'}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#85858b] hover:bg-[#232325] hover:text-[#ededed] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
                aria-label="Close"
              >
                <X className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>

            {!isSupabaseConfigured && (
              <div className="rounded-xl border border-white/[0.08] bg-[#d99b38]/10 p-3 text-xs space-y-1">
                <div className="flex items-center gap-2 font-medium text-[#d99b38]">
                  <AlertCircle className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                  <span>Supabase auth not configured</span>
                </div>
                <p className="text-xs text-[#a1a1a6] leading-relaxed">
                  Add <code className="rounded bg-[#141415] px-1 text-[#ededed] font-mono">VITE_SUPABASE_URL</code> and{' '}
                  <code className="rounded bg-[#141415] px-1 text-[#ededed] font-mono">VITE_SUPABASE_ANON_KEY</code> to{' '}
                  <code className="rounded bg-[#141415] px-1 text-[#ededed] font-mono">.env</code> to enable Google OAuth and email accounts, or try sample data below
                </p>
              </div>
            )}

            {errorMsg && (
              <div
                role="alert"
                className="flex items-center gap-2 rounded-xl border border-[#e5484d]/40 bg-[#e5484d]/10 p-3 text-xs text-[#ededed]"
              >
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#e5484d]" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
            )}

            {successMsg && (
              <div className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#4cc38a]/10 p-3 text-xs text-[#4cc38a]">
                <CheckCircle2 className="h-4 w-4 shrink-0" strokeWidth={1.5} />
                <span>{successMsg}</span>
              </div>
            )}

            {mode !== 'forgot' && (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={handleGoogleSignIn}
                  disabled={loading}
                  className="w-full h-10 flex items-center justify-center gap-3 rounded-lg bg-[#ededed] px-4 text-xs font-medium text-[#0f0f10] hover:bg-[#ededed]/90 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] disabled:opacity-60 rk-focus cursor-pointer"
                >
                  <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      fill="#4285F4"
                      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                    />
                  </svg>
                  <span>Continue with Google</span>
                </button>

                <div className="flex items-center gap-3">
                  <div className="h-px flex-1 bg-white/[0.08]" />
                  <span className="text-xs text-[#85858b]">Or with email</span>
                  <div className="h-px flex-1 bg-white/[0.08]" />
                </div>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3">
              {mode === 'signup' && (
                <div>
                  <label htmlFor="auth-name" className="block text-xs font-medium text-[#a1a1a6] mb-1">
                    Your name
                  </label>
                  <div className="relative">
                    <User
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#85858b]"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <input
                      id="auth-name"
                      type="text"
                      required
                      placeholder="Alex"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full h-10 rounded-lg border border-white/[0.08] bg-[#232325] pl-9 pr-3 text-xs text-[#ededed] placeholder-[#a1a1a6] focus:border-[#FF5A36] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus"
                    />
                  </div>
                </div>
              )}

              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-[#a1a1a6] mb-1">
                  Email address
                </label>
                <div className="relative">
                  <Mail
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#85858b]"
                    strokeWidth={1.5}
                    aria-hidden="true"
                  />
                  <input
                    id="auth-email"
                    type="email"
                    required
                    placeholder="runner@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full h-10 rounded-lg border border-white/[0.08] bg-[#232325] pl-9 pr-3 text-xs text-[#ededed] placeholder-[#a1a1a6] focus:border-[#FF5A36] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus"
                  />
                </div>
              </div>

              {mode !== 'forgot' && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="auth-password" className="block text-xs font-medium text-[#a1a1a6]">
                      Password
                    </label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        onClick={() => {
                          setMode('forgot');
                          setErrorMsg(null);
                        }}
                        className="rounded-lg text-xs font-medium text-[#FF5A36] hover:underline rk-focus cursor-pointer"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Lock
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#85858b]"
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <input
                      id="auth-password"
                      type="password"
                      required
                      placeholder="Enter password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full h-10 rounded-lg border border-white/[0.08] bg-[#232325] pl-9 pr-3 text-xs text-[#ededed] placeholder-[#a1a1a6] focus:border-[#FF5A36] transition-colors duration-150 ease-[var(--ease-rk)] rk-focus"
                    />
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={loading}
                className="w-full h-10 rounded-lg bg-[#FF5A36] px-4 text-xs font-medium text-[#0f0f10] hover:bg-[#FF5A36]/90 transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] disabled:opacity-60 rk-focus cursor-pointer"
              >
                {loading
                  ? 'Please wait…'
                  : mode === 'login'
                    ? 'Sign in'
                    : mode === 'signup'
                      ? 'Create account'
                      : 'Send reset link'}
              </button>
            </form>

            <div className="pt-1 text-center text-xs text-[#85858b]">
              {mode === 'login' ? (
                <span>
                  Don&apos;t have an account?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('signup');
                      setErrorMsg(null);
                    }}
                    className="rounded-lg font-medium text-[#FF5A36] hover:underline rk-focus cursor-pointer"
                  >
                    Sign up
                  </button>
                </span>
              ) : (
                <span>
                  Already have an account?{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setErrorMsg(null);
                    }}
                    className="rounded-lg font-medium text-[#FF5A36] hover:underline rk-focus cursor-pointer"
                  >
                    Sign in
                  </button>
                </span>
              )}
            </div>

            <div className="pt-3 border-t border-white/[0.08]">
              <button
                type="button"
                onClick={handleDemoMode}
                className="w-full h-10 inline-flex items-center justify-center rounded-lg border border-white/[0.08] bg-[#232325] px-4 text-xs font-medium text-[#ededed] hover:bg-white/[0.08] transition-colors duration-150 ease-[var(--ease-rk)] active:scale-[0.98] rk-focus cursor-pointer"
              >
                Try sample data
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
