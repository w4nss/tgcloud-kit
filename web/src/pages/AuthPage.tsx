import { KeyRound, Lock, ShieldCheck, Sparkles } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button, Card } from '../components/ui';
import { type DashboardConfig, DashboardApiError, dashboardApi } from '../lib/api';
import { LanguageSwitcher, useI18n } from '../lib/i18n';

export function AuthPage({
  config,
  onAuthenticated,
}: {
  config: DashboardConfig;
  onAuthenticated: () => void;
}) {
  const { locale, t, formatNumber } = useI18n();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [secret, setSecret] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const guideUrl =
    locale === 'ru'
      ? 'https://github.com/w4nss/tgcloud-kit/blob/main/docs/GUIDE.ru.md'
      : 'https://github.com/w4nss/tgcloud-kit/blob/main/docs/GUIDE.md';

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (config.authMode === 'single') {
        await dashboardApi.loginSingle(secret);
      } else if (mode === 'register') {
        await dashboardApi.register(email, password);
      } else {
        await dashboardApi.loginMulti(email, password);
      }
      onAuthenticated();
    } catch (err) {
      setError(err instanceof DashboardApiError ? err.message : t.auth.loginErrorFallback);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-slate-950 px-4 py-12">
      <div className="absolute top-4 right-4">
        <LanguageSwitcher />
      </div>

      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border border-sky-500/30 bg-sky-500/10 text-sky-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">tgcloud-kit</h1>
          <p className="mt-1.5 text-sm text-slate-400">{t.auth.subtitle}</p>
        </div>

        <Card className="p-6">
          {config.authMode === 'single' ? (
            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
              <div className="flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs text-slate-400">
                <KeyRound className="h-4 w-4 shrink-0 text-sky-400" />
                <span>{t.auth.singleModeHint}</span>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium text-slate-300" htmlFor="admin-secret">
                  ADMIN_SECRET
                </label>
                <input
                  id="admin-secret"
                  type="password"
                  required
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="••••••••••••••••"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>

              {error ? (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {error}
                </div>
              ) : null}

              <Button type="submit" disabled={loading} className="w-full">
                <Lock className="h-4 w-4" />
                {loading ? t.auth.checking : t.auth.signInDashboard}
              </Button>
            </form>
          ) : (
            <div className="space-y-5">
              {config.allowRegistration ? (
                <div className="flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
                  <Sparkles className="h-4 w-4 shrink-0 text-sky-400" />
                  <span>
                    <strong>{t.auth.publicBetaPrefix}</strong> — {t.auth.publicBetaFree}
                    {config.freeMonthlyLimit && config.freeMonthlyLimit > 0
                      ? ` ${t.auth.publicBetaUpTo(formatNumber(config.freeMonthlyLimit))}`
                      : ''}
                    . {t.auth.publicBetaNoCard}
                  </span>
                </div>
              ) : null}

              <div className="grid grid-cols-2 rounded-lg border border-slate-800 bg-slate-950 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className={`rounded-md py-1.5 text-xs font-medium transition cursor-pointer ${
                    mode === 'login' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t.auth.loginTab}
                </button>
                <button
                  type="button"
                  disabled={!config.allowRegistration}
                  onClick={() => {
                    setMode('register');
                    setError(null);
                  }}
                  className={`rounded-md py-1.5 text-xs font-medium transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                    mode === 'register'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t.auth.registerTab}
                </button>
              </div>

              {!config.allowRegistration ? (
                <p className="text-xs text-slate-400">{t.auth.registrationClosed}</p>
              ) : null}

              <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-300" htmlFor="email">
                    {t.auth.email}
                  </label>
                  <input
                    id="email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="dev@example.com"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-300" htmlFor="password">
                    {t.auth.password} {mode === 'register' ? t.auth.passwordMinHint : ''}
                  </label>
                  <input
                    id="password"
                    type="password"
                    required
                    minLength={mode === 'register' ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                </div>

                {error ? (
                  <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                    {error}
                  </div>
                ) : null}

                <Button type="submit" disabled={loading} className="w-full">
                  {loading
                    ? t.auth.wait
                    : mode === 'register'
                      ? t.auth.createAccount
                      : t.auth.signIn}
                </Button>
              </form>
            </div>
          )}
        </Card>

        <div className="flex flex-wrap items-center justify-center gap-3 text-xs text-slate-500">
          <a
            href={guideUrl}
            target="_blank"
            rel="noreferrer"
            className="transition hover:text-slate-300"
          >
            {t.common.guide}
          </a>
          <span>·</span>
          <a
            href="https://github.com/w4nss/tgcloud-kit"
            target="_blank"
            rel="noreferrer"
            className="transition hover:text-slate-300"
          >
            GitHub (MIT)
          </a>
          <span>·</span>
          <a
            href="https://t.me/w4nss"
            target="_blank"
            rel="noreferrer"
            className="transition hover:text-slate-300"
          >
            {t.common.support}
          </a>
          <span>·</span>
          <a
            href="https://github.com/w4nss/tgcloud-kit/issues"
            target="_blank"
            rel="noreferrer"
            className="transition hover:text-slate-300"
          >
            {t.common.issues}
          </a>
        </div>
      </div>
    </div>
  );
}
