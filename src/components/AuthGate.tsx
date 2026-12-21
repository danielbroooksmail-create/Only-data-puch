import { useState, type FormEvent } from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import { api, ApiError, type AuthUser } from '../api/client.ts';

interface AuthGateProps {
  setupRequired: boolean;
  envPasscodeConfigured: boolean;
  onAuthenticated: (user: AuthUser) => void;
}

export function AuthGate({
  setupRequired,
  envPasscodeConfigured,
  onAuthenticated,
}: AuthGateProps) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [twoFactorChallenge, setTwoFactorChallenge] = useState<{
    challengeToken: string;
    email: string;
    expiresInSeconds: number;
  } | null>(null);
  const [totpCode, setTotpCode] = useState('');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    if (twoFactorChallenge) {
      const cleanCode = totpCode.replace(/\s+/g, '');
      if (!/^\d{6}$/.test(cleanCode)) {
        setError('Enter the 6-digit verification code from your authenticator app.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await api.verifyLoginTwoFactor({
          challengeToken: twoFactorChallenge.challengeToken,
          code: cleanCode,
        });
        if (res.user.role !== 'Admin') {
          try {
            await api.logout();
          } catch {
            // Ignore cleanup failure
          }
          setTwoFactorChallenge(null);
          setTotpCode('');
          setError('Only administrator sign-in is permitted.');
          return;
        }
        setTwoFactorChallenge(null);
        setTotpCode('');
        onAuthenticated(res.user);
      } catch (err) {
        const msg =
          err instanceof ApiError
            ? err.message
            : 'Invalid or expired verification code.';
        setError(msg);
        if (err instanceof ApiError && err.status === 401 && /expired|restart|locked/i.test(msg)) {
          setTwoFactorChallenge(null);
          setTotpCode('');
        }
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (setupRequired) {
      if (password.length < 8) {
        setError('Password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await api.setupInitialAdmin({
          name: name.trim() || undefined,
          email: email.trim() || undefined,
          password,
        });
        onAuthenticated(res.user);
      } catch (err) {
        setError(
          err instanceof ApiError
            ? err.message
            : 'Unable to complete admin setup. Please try again.'
        );
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!email.trim() || !password) {
      setError('Enter both your email and password.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.login({
        email: email.trim(),
        password,
      });
      if (res.requiresTwoFactor) {
        setTwoFactorChallenge({
          challengeToken: res.challengeToken,
          email: res.email,
          expiresInSeconds: res.expiresInSeconds,
        });
        setPassword('');
        setTotpCode('');
        return;
      }
      if (res.user.role !== 'Admin') {
        try {
          await api.logout();
        } catch {
          // Ignore cleanup failure
        }
        setError('Only administrator sign-in is permitted.');
        return;
      }
      onAuthenticated(res.user);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Unable to sign in. Please check your credentials.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 px-4 py-10 text-slate-900 dark:text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 shadow-sm">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-10 w-10 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 flex items-center justify-center shrink-0">
            {setupRequired || twoFactorChallenge ? (
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Lock className="h-5 w-5" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
              {twoFactorChallenge
                ? 'Two-Factor Verification'
                : setupRequired
                  ? 'Configure Admin Account'
                  : 'Admin Sign In'}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {twoFactorChallenge
                ? `Enter the 6-digit authenticator code for ${twoFactorChallenge.email}.`
                : setupRequired
                  ? 'Set the initial administrator password to protect this workspace.'
                  : 'Sign in with your administrator account to continue.'}
            </p>
          </div>
        </div>

        {envPasscodeConfigured && !setupRequired && !twoFactorChallenge && (
          <div className="mb-5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300">
            Administrator passcode sign-in is enabled for this environment.
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-400"
          >
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          {twoFactorChallenge ? (
            <>
              <div>
                <label
                  htmlFor="auth-totp"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  6-digit verification code
                </label>
                <input
                  id="auth-totp"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="w-full h-11 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-center text-lg font-mono tracking-[0.35em] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-slate-400 dark:focus:border-slate-500 focus:outline-none"
                />
                <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Open your authenticator app (e.g., Google Authenticator) to get the current code.
                </p>
              </div>
              <button
                type="submit"
                disabled={submitting || totpCode.length !== 6}
                className="w-full h-10 rounded-lg bg-slate-900 dark:bg-slate-100 text-sm font-medium text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {submitting ? 'Verifying...' : 'Verify & Sign In'}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setTwoFactorChallenge(null);
                  setTotpCode('');
                  setError(null);
                }}
                className="w-full h-9 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                Back to sign in
              </button>
            </>
          ) : (
            <>
              {setupRequired && (
                <div>
                  <label
                    htmlFor="auth-name"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Full name <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Rivera"
                    className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-slate-400 dark:focus:border-slate-500 focus:outline-none"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Email address{setupRequired ? ' ' : ''}
                  {setupRequired && (
                    <span className="text-slate-400 font-normal">(optional)</span>
                  )}
                </label>
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  required={!setupRequired}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@company.com"
                  className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-slate-400 dark:focus:border-slate-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  {setupRequired ? 'New admin password' : 'Password'}
                </label>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={setupRequired ? 'new-password' : 'current-password'}
                  required
                  minLength={setupRequired ? 8 : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={setupRequired ? 'At least 8 characters' : 'Enter password'}
                  className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-slate-400 dark:focus:border-slate-500 focus:outline-none"
                />
              </div>

              {setupRequired && (
                <div>
                  <label
                    htmlFor="auth-confirm-password"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                  >
                    Confirm password
                  </label>
                  <input
                    id="auth-confirm-password"
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Repeat password"
                    className="w-full h-10 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-slate-400 dark:focus:border-slate-500 focus:outline-none"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-10 rounded-lg bg-slate-900 dark:bg-slate-100 text-sm font-medium text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {submitting
                  ? setupRequired
                    ? 'Setting up...'
                    : 'Signing in...'
                  : setupRequired
                    ? 'Set Admin Password & Continue'
                    : 'Sign In as Admin'}
              </button>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
