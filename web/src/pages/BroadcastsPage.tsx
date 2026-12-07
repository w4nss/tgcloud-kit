import { Download, Radio, RefreshCw, StopCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, EmptyState, StatusBadge } from '../components/ui';
import {
  type BroadcastItem,
  DashboardApiError,
  type ProjectItem,
  dashboardApi,
} from '../lib/api';
import { useI18n } from '../lib/i18n';

export function BroadcastsPage({ project }: { project: ProjectItem | null }) {
  const { t, formatDateTime, formatNumber } = useI18n();
  const [broadcasts, setBroadcasts] = useState<BroadcastItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadBroadcasts = useCallback(async () => {
    if (!project) return;
    setLoading(true);
    try {
      const res = await dashboardApi.listBroadcasts(project.id);
      setBroadcasts(res.items);
      setActionError(null);
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.broadcasts.errLoad);
    } finally {
      setLoading(false);
    }
  }, [project, t.broadcasts.errLoad]);

  useEffect(() => {
    void loadBroadcasts();
  }, [loadBroadcasts]);

  if (!project) {
    return (
      <EmptyState
        title={t.broadcasts.selectProjectTitle}
        description={t.broadcasts.selectProjectDesc}
      />
    );
  }

  const handleCancel = async (bc: BroadcastItem) => {
    if (!window.confirm(t.broadcasts.cancelConfirm)) {
      return;
    }
    setActionError(null);
    try {
      await dashboardApi.cancelBroadcast(project.id, bc.id);
      await loadBroadcasts();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.broadcasts.errCancel);
      await loadBroadcasts();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">{t.broadcasts.title(project.name)}</h2>
          <p className="text-sm text-slate-400">{t.broadcasts.subtitle}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={dashboardApi.blockedChatsCsvUrl(project.id)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5 text-sky-400" /> {t.broadcasts.downloadCsv}
          </a>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadBroadcasts()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> {t.common.refresh}
          </Button>
        </div>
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

      {broadcasts.length === 0 ? (
        <EmptyState title={t.broadcasts.emptyTitle} description={t.broadcasts.emptyDesc} />
      ) : (
        <div className="space-y-4">
          {broadcasts.map((b) => {
            const total = Math.max(1, b.totalCount);
            const sentPct = Math.round((b.sentCount / total) * 100);
            const blockedPct = Math.round((b.blockedCount / total) * 100);
            const failedPct = Math.round((b.failedCount / total) * 100);
            const canCancel = b.status === 'pending' || b.status === 'running';

            return (
              <Card key={b.id} className="p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <Radio className="h-4 w-4 text-sky-400" />
                      <span className="font-semibold text-white">
                        {b.name || t.broadcasts.defaultName(b.id.slice(0, 8))}
                      </span>
                      <StatusBadge status={b.status} />
                    </div>
                    <div className="mt-1 text-xs text-slate-400">
                      {t.broadcasts.methodLabel}:{' '}
                      <span className="font-mono text-sky-300">{b.method}</span> ·{' '}
                      {t.broadcasts.createdLabel}: {formatDateTime(b.createdAt)}
                      {b.finishedAt
                        ? ` · ${t.broadcasts.finishedLabel}: ${formatDateTime(b.finishedAt)}`
                        : ''}
                    </div>
                  </div>
                  {canCancel ? (
                    <Button size="sm" variant="danger" onClick={() => void handleCancel(b)}>
                      <StopCircle className="h-3.5 w-3.5" /> {t.broadcasts.stopBtn}
                    </Button>
                  ) : null}
                </div>

                {/* Multi-segment progress bar */}
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div className="flex h-full w-full">
                    <div className="bg-emerald-500 transition-all" style={{ width: `${sentPct}%` }} />
                    <div className="bg-amber-500 transition-all" style={{ width: `${blockedPct}%` }} />
                    <div className="bg-rose-500 transition-all" style={{ width: `${failedPct}%` }} />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">{t.broadcasts.statQueued}</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-white">
                      {formatNumber(b.totalCount)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">{t.broadcasts.statDelivered}</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-emerald-400">
                      {formatNumber(b.sentCount)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">{t.broadcasts.statBlocked}</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-amber-400">
                      {formatNumber(b.blockedCount)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">{t.broadcasts.statFailed}</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-rose-400">
                      {formatNumber(b.failedCount)}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">{t.broadcasts.statSkipped}</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-300">
                      {formatNumber(b.skippedBlockedCount)}
                    </div>
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
