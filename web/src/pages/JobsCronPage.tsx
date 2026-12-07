import { Clock, Pause, Play, RefreshCw, Trash2, XCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, EmptyState, StatusBadge } from '../components/ui';
import {
  type CronItem,
  DashboardApiError,
  type JobItem,
  type ProjectItem,
  dashboardApi,
} from '../lib/api';
import { useI18n } from '../lib/i18n';

const JOB_FILTER_VALUES = [
  '',
  'scheduled',
  'queued',
  'sent',
  'failed_retryable',
  'blocked',
  'failed_permanent',
  'cancelled',
] as const;

export function JobsCronPage({ project }: { project: ProjectItem | null }) {
  const { t, formatDateTime } = useI18n();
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
      setActionError(err instanceof DashboardApiError ? err.message : t.jobs.errLoad);
    } finally {
      setLoading(false);
    }
  }, [project, statusFilter, t.jobs.errLoad]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!project) {
    return (
      <EmptyState title={t.jobs.selectProjectTitle} description={t.jobs.selectProjectDesc} />
    );
  }

  const handleToggleCron = async (cron: CronItem) => {
    setActionError(null);
    try {
      await dashboardApi.setCronEnabled(project.id, cron.name, !cron.enabled);
      await loadData();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.jobs.errToggleCron);
      await loadData();
    }
  };

  const handleDeleteCron = async (cron: CronItem) => {
    if (!window.confirm(t.jobs.deleteCronConfirm(cron.name))) return;
    setActionError(null);
    try {
      await dashboardApi.deleteCron(project.id, cron.name);
      await loadData();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.jobs.errDeleteCron);
      await loadData();
    }
  };

  const handleCancelJob = async (job: JobItem) => {
    setActionError(null);
    try {
      await dashboardApi.cancelJob(project.id, job.id);
      await loadData();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.jobs.errCancelJob);
      await loadData();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">{t.jobs.title(project.name)}</h2>
          <p className="text-sm text-slate-400">{t.jobs.subtitle}</p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void loadData()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> {t.common.refresh}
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
            {t.common.dismiss}
          </button>
        </div>
      ) : null}

      {/* Cron rules section */}
      <Card className="overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Clock className="h-4 w-4 text-sky-400" /> {t.jobs.cronsHeading(crons.length)}
          </div>
        </div>
        {crons.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-400">
            {t.jobs.noCronsPrefix}
            <code className="text-sky-300">kit.upsertCron(...)</code>.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colName}</th>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colScheduleTz}</th>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colMethodChat}</th>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colNextRun}</th>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colStatus}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t.jobs.colActions}</th>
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
                          {c.enabled ? t.common.pause : t.common.resume}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={() => void handleDeleteCron(c)}
                          title={t.common.delete}
                        >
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
          <div className="font-semibold text-white">{t.jobs.jobsHeading(jobs.length)}</div>
          <div className="flex flex-wrap gap-1.5">
            {JOB_FILTER_VALUES.map((val) => (
              <button
                key={val || 'all'}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                  statusFilter === val
                    ? 'bg-sky-500 text-slate-950'
                    : 'bg-slate-800/80 text-slate-300 hover:bg-slate-800'
                }`}
              >
                {val || t.common.all}
              </button>
            ))}
          </div>
        </div>

        {jobs.length === 0 ? (
          <div className="p-6 text-center text-sm text-slate-400">{t.jobs.noJobs}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-slate-950/60 text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colSourceMethod}</th>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colChatId}</th>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colRunAt}</th>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colAttempts}</th>
                  <th className="px-4 py-2.5 font-medium">{t.jobs.colStatusError}</th>
                  <th className="px-4 py-2.5 text-right font-medium">{t.jobs.colAction}</th>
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
                            <XCircle className="h-3.5 w-3.5" /> {t.common.cancel}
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
