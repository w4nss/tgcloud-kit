import {
  ArrowUpRight,
  BookOpen,
  Bot,
  Clock,
  FileText,
  Github,
  LogOut,
  MessageCircle,
  Radio,
  ShieldCheck,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  type DashboardConfig,
  type MeProfile,
  type ProjectItem,
  dashboardApi,
} from './lib/api';
import { LanguageSwitcher, useI18n } from './lib/i18n';
import { AuthPage } from './pages/AuthPage';
import { BroadcastsPage } from './pages/BroadcastsPage';
import { JobsCronPage } from './pages/JobsCronPage';
import { ProjectsPage } from './pages/ProjectsPage';

type TabKey = 'projects' | 'jobs' | 'broadcasts';

export function App() {
  const { locale, t, formatNumber } = useI18n();
  const [config, setConfig] = useState<DashboardConfig | null>(null);
  const [me, setMe] = useState<MeProfile | null>(null);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>('projects');
  const [booting, setBooting] = useState(true);

  const loadAuthenticatedState = useCallback(async () => {
    try {
      const [profile, projRes] = await Promise.all([
        dashboardApi.getMe(),
        dashboardApi.listProjects(),
      ]);
      setMe(profile);
      setProjects(projRes.items);
      setSelectedProjectId((prev) => {
        if (prev && projRes.items.some((p) => p.id === prev)) return prev;
        return projRes.items[0]?.id ?? null;
      });
    } catch {
      setMe(null);
      setProjects([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const cfg = await dashboardApi.getConfig();
        if (!active) return;
        setConfig(cfg);
        await loadAuthenticatedState();
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadAuthenticatedState]);

  const handleLogout = async () => {
    try {
      await dashboardApi.logout();
    } catch {
      // Clear local UI session state even if network/session already expired
    } finally {
      setMe(null);
      setProjects([]);
      setSelectedProjectId(null);
    }
  };

  if (booting || !config) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-sm text-slate-400">
        {t.common.loadingApp}
      </div>
    );
  }

  if (!me) {
    return <AuthPage config={config} onAuthenticated={() => void loadAuthenticatedState()} />;
  }

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? projects[0] ?? null;
  const quotaPct =
    me.monthlyLimit && me.monthlyLimit > 0
      ? Math.min(100, Math.round((me.monthlyUsed / me.monthlyLimit) * 100))
      : 0;

  const guideUrl =
    locale === 'ru'
      ? 'https://github.com/w4nss/tgcloud-kit/blob/main/docs/GUIDE.ru.md'
      : 'https://github.com/w4nss/tgcloud-kit/blob/main/docs/GUIDE.md';

  return (
    <div className="flex min-h-screen flex-col bg-slate-950 lg:flex-row">
      {/* Sidebar */}
      <aside className="flex w-full flex-col justify-between border-b border-slate-800/90 bg-slate-900/50 p-4 lg:w-64 lg:border-r lg:border-b-0">
        <div className="space-y-6">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/10 text-sky-400">
                <ShieldCheck className="h-4 w-4" />
              </div>
              <div>
                <div className="text-sm font-bold text-white">tgcloud-kit</div>
                <div className="text-[11px] text-slate-500">
                  {me.authMode === 'single' ? t.nav.selfHosted : t.nav.cloudBeta}
                </div>
              </div>
            </div>
            <LanguageSwitcher />
          </div>

          {projects.length > 0 ? (
            <div className="space-y-1">
              <label className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                {t.nav.activeBot}
              </label>
              <select
                value={activeProject?.id ?? ''}
                onChange={(e) => setSelectedProjectId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white focus:border-sky-500 focus:outline-none"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} (@{p.botUsername})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => setTab('projects')}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition cursor-pointer ${
                tab === 'projects'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <Bot className="h-4 w-4" /> {t.nav.projectsAndKeys}
            </button>
            <button
              type="button"
              onClick={() => setTab('jobs')}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition cursor-pointer ${
                tab === 'jobs'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <Clock className="h-4 w-4" /> {t.nav.jobsAndCron}
            </button>
            <button
              type="button"
              onClick={() => setTab('broadcasts')}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition cursor-pointer ${
                tab === 'broadcasts'
                  ? 'bg-sky-500/15 text-sky-300'
                  : 'text-slate-300 hover:bg-slate-800/70'
              }`}
            >
              <Radio className="h-4 w-4" /> {t.nav.broadcastsAndLogs}
            </button>
            <a
              href="/docs"
              target="_blank"
              rel="noreferrer"
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-400 transition hover:bg-slate-800/70 hover:text-slate-200"
            >
              <BookOpen className="h-4 w-4" /> {t.nav.swaggerDocs}
            </a>
            <a
              href={guideUrl}
              target="_blank"
              rel="noreferrer"
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-400 transition hover:bg-slate-800/70 hover:text-slate-200"
            >
              <FileText className="h-4 w-4" /> {t.nav.userGuide}
            </a>
          </nav>
        </div>

        <div className="mt-6 space-y-4 border-t border-slate-800/80 pt-4">
          {me.monthlyLimit !== null ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">
                  {t.nav.quota} ({me.yearMonth})
                </span>
                <span className="tabular-nums font-medium text-slate-200">
                  {formatNumber(me.monthlyUsed)} / {formatNumber(me.monthlyLimit)}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full transition-all ${
                    quotaPct > 90 ? 'bg-rose-500' : 'bg-sky-500'
                  }`}
                  style={{ width: `${quotaPct}%` }}
                />
              </div>
              <a
                href="https://t.me/w4nss"
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between rounded-lg border border-sky-500/25 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-300 transition hover:bg-sky-500/20"
              >
                <span>{t.nav.upgradeLimit}</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </a>
            </div>
          ) : null}

          <div className="flex items-center gap-2 text-xs">
            <a
              href="https://t.me/w4nss"
              target="_blank"
              rel="noreferrer"
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-2 py-1.5 text-slate-300 transition hover:border-slate-700 hover:text-white"
              title={t.nav.contactAuthorTitle}
            >
              <MessageCircle className="h-3.5 w-3.5 text-sky-400" />
              <span>@w4nss</span>
            </a>
            <a
              href="https://github.com/w4nss/tgcloud-kit/issues"
              target="_blank"
              rel="noreferrer"
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/70 px-2 py-1.5 text-slate-300 transition hover:border-slate-700 hover:text-white"
              title={t.nav.reportIssueTitle}
            >
              <Github className="h-3.5 w-3.5 text-slate-400" />
              <span>{t.common.issues}</span>
            </a>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs text-slate-400" title={me.email}>
              {me.email}
            </span>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
              title={t.nav.logout}
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-y-auto p-5 lg:p-8">
        <div className="mx-auto max-w-6xl">
          {tab === 'projects' ? (
            <ProjectsPage
              projects={projects}
              selectedProjectId={activeProject?.id ?? null}
              onSelectProject={setSelectedProjectId}
              onProjectsChanged={loadAuthenticatedState}
            />
          ) : tab === 'jobs' ? (
            <JobsCronPage project={activeProject} />
          ) : (
            <BroadcastsPage project={activeProject} />
          )}
        </div>
      </main>
    </div>
  );
}
