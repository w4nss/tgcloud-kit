import { Clock, Pause, Play, RefreshCw, Trash2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, EmptyState, StatusBadge, formatDateTime } from '../components/ui';
import {
  type CronItem,
  DashboardApiError,
  type JobItem,
  type ProjectItem,
  dashboardApi,
} from '../lib/api';

const JOB_FILTERS = [
  { label: 'Все', value: '' },
  { label: 'scheduled', value: 'scheduled' },
  { label: 'queued', value: 'queued' },
  { label: 'sent', value: 'sent' },
  { label: 'failed_retryable', value: 'failed_retryable' },
  { label: 'blocked', value: 'blocked' },
  { label: 'failed_permanent', value: 'failed_permanent' },
  { label: 'cancelled', value: 'cancelled' },
];

export function JobsCronPage({ project }: { project: ProjectItem | null }) {
  const [crons, setCrons] = useState<CronItem[]>([]);
  const [jobs, setJobs] = useState<JobItem[]>([]);
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      const [cronRes, jobsRes] = await Promise.all([
        dashboardApi.listCrons(project.id),
        dashboardApi.listJobs(project.id, statusFilter || undefined),
      ]);
      setCrons(cronRes.items);
      setJobs(jobsRes.items);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : 'Не удалось загрузить задачи и cron');
    } finally {
      setLoading(false);
    }
  }, [project, statusFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!project) {
    return (
      <EmptyState
        title="Выберите проект"
        description="Подключите или выберите бота на вкладке «Проекты и ключи», чтобы видеть его таймеры и cron-расписания."
      />
    );
  }

  const handleToggleCron = async (cron: CronItem) => {
    setActionError(null);
    try {
      await dashboardApi.setCronEnabled(project.id, cron.name, !cron.enabled);
      await loadData();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : 'Не удалось обновить cron-правило');
      await loadData();
    }
  };

  const handleDeleteCron = async (cron: CronItem) => {
    if (!window.confirm(`Удалить cron-правило «${cron.name}»?`)) return;
    setActionError(null);
    try {
      await dashboardApi.deleteCron(project.id, cron.name);
      await loadData();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : 'Не удалось удалить cron-правило');
      await loadData();
    }
  };

  const handleCancelJob = async (job: JobItem) => {
    setActionError(null);
    try {
      await dashboardApi.cancelJob(project.id, job.id);
      await loadData();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : 'Не удалось отменить задачу');
      await loadData();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">Задачи и Cron — {project.name}</h2>
          <p className="text-sm text-slate-400">
            Регулярные расписания (`PUT /v1/crons/:name`) и отложенные таймеры (`POST /v1/jobs`).
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void loadData()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Обновить
        </Button>
      </div>

      {actionError ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-rose-300 underline hover:text-white cursor-pointer"
          >
            Скрыть
          </button>
        </div>
      ) : null}

      {/* Cron rules section */}
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Clock className="h-4 w-4 text-sky-400" /> Cron-расписания ({crons.length})
          </div>
        </div>
        {crons.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-400">
            Нет активных cron-правил. Создайте правило через <code className="text-sky-300">kit.upsertCron(...)</code>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Имя</th>
                  <th className="px-4 py-2.5 font-medium">Расписание / TZ</th>
                  <th className="px-4 py-2.5 font-medium">Метод / Chat ID</th>
                  <th className="px-4 py-2.5 font-medium">След. запуск</th>
                  <th className="px-4 py-2.5 font-medium">Статус</th>
                  <th className="px-4 py-2.5 text-right font-medium">Действия</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {crons.map((c) => (
                  <tr key={c.id} className="hover:bg-slate-800/30">
                    <td className="px-4 py-3 font-medium text-white">{c.name}</td>
                    <td className="px-4 py-3 font-mono text-slate-300">
                      {c.cron} <span className="font-sans text-slate-500">({c.timezone})</span>
                    </td>
                    <td className="px-4 py-3 text-slate-300">
                      <span className="font-mono text-sky-300">{c.method}</span> → {c.chatId}
                    </td>
                    <td className="px-4 py-3 tabular-nums text-slate-400">
                      {formatDateTime(c.nextRunAt)}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={c.status} />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => void handleToggleCron(c)}>
                          {c.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                          {c.enabled ? 'Пауза' : 'Включить'}
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => void handleDeleteCron(c)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Scheduled jobs section */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="font-semibold text-white">Очередь задач ({jobs.length})</div>
          <div className="flex flex-wrap gap-1.5">
            {JOB_FILTERS.map((f) => (
              <button
                key={f.value || 'all'}
                type="button"
                onClick={() => setStatusFilter(f.value)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  statusFilter === f.value
                    ? 'bg-sky-500 text-slate-950'
                    : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {jobs.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-400">
            Задач с таким статусом пока нет.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Источник / Метод</th>
                  <th className="px-4 py-2.5 font-medium">Chat ID</th>
                  <th className="px-4 py-2.5 font-medium">Время запуска</th>
                  <th className="px-4 py-2.5 font-medium">Попытки</th>
                  <th className="px-4 py-2.5 font-medium">Статус / Ошибка</th>
                  <th className="px-4 py-2.5 text-right font-medium">Действие</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {jobs.map((j) => {
                  const canCancel =
                    j.status === 'scheduled' ||
                    j.status === 'queued' ||
                    j.status === 'failed_retryable';
                  return (
                    <tr key={j.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300">
                          {j.source}
                        </span>{' '}
                        <span className="font-mono text-sky-300">{j.method}</span>
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-300">{j.chatId}</td>
                      <td className="px-4 py-3 tabular-nums text-slate-400">
                        {formatDateTime(j.runAt)}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-slate-300">{j.attempts}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-col gap-1">
                          <div>
                            <StatusBadge status={j.status} />
                          </div>
                          {j.lastErrorMessage ? (
                            <span className="max-w-xs truncate text-[11px] text-rose-300" title={j.lastErrorMessage}>
                              {j.lastErrorCode ? `[${j.lastErrorCode}] ` : ''}
                              {j.lastErrorMessage}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {canCancel ? (
                          <Button size="sm" variant="danger" onClick={() => void handleCancelJob(j)}>
                            <XCircle className="h-3.5 w-3.5" /> Отменить
                          </Button>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
