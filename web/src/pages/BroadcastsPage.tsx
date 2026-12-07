import { Download, Radio, RefreshCw, StopCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, EmptyState, StatusBadge, formatDateTime } from '../components/ui';
import {
  type BroadcastItem,
  DashboardApiError,
  type ProjectItem,
  dashboardApi,
} from '../lib/api';

export function BroadcastsPage({ project }: { project: ProjectItem | null }) {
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
      setActionError(err instanceof DashboardApiError ? err.message : 'Не удалось загрузить рассылки');
    } finally {
      setLoading(false);
    }
  }, [project]);

  useEffect(() => {
    void loadBroadcasts();
  }, [loadBroadcasts]);

  if (!project) {
    return (
      <EmptyState
        title="Выберите проект"
        description="Выберите подключённого бота на вкладке «Проекты и ключи», чтобы видеть прогресс рассылок и выгружать blocked_chats.csv."
      />
    );
  }

  const handleCancel = async (bc: BroadcastItem) => {
    if (!window.confirm('Остановить эту рассылку? Неотправленные сообщения не уйдут, квота вернётся.')) {
      return;
    }
    setActionError(null);
    try {
      await dashboardApi.cancelBroadcast(project.id, bc.id);
      await loadBroadcasts();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : 'Не удалось остановить рассылку');
      await loadBroadcasts();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">Рассылки и логи — {project.name}</h2>
          <p className="text-sm text-slate-400">
            Прогресс кампаний (25 msg/s), автоматический сбор 403-блокировок и выгрузка в CSV.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={dashboardApi.blockedChatsCsvUrl(project.id)}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5 text-sky-400" /> Скачать blocked_chats.csv
          </a>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void loadBroadcasts()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Обновить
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
            Скрыть
          </button>
        </div>
      ) : null}

      {broadcasts.length === 0 ? (
        <EmptyState
          title="Рассылок пока нет"
          description="Запустите безопасную массовую рассылку из tgcloud через kit.broadcast({ chatIds, method: 'copyMessage', payload }) — здесь появится прогресс в реальном времени."
        />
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
                        {b.name || `Рассылка ${b.id.slice(0, 8)}`}
                      </span>
                      <StatusBadge status={b.status} />
                    </div>
                    <div className="mt-1 text-xs text-slate-400">
                      Метод: <span className="font-mono text-sky-300">{b.method}</span> · Создана:{' '}
                      {formatDateTime(b.createdAt)}
                      {b.finishedAt ? ` · Завершена: ${formatDateTime(b.finishedAt)}` : ''}
                    </div>
                  </div>
                  {canCancel ? (
                    <Button size="sm" variant="danger" onClick={() => void handleCancel(b)}>
                      <StopCircle className="h-3.5 w-3.5" /> Остановить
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
                    <div className="text-slate-500">В очереди</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-white">
                      {b.totalCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">Доставлено</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-emerald-400">
                      {b.sentCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">403 Блок</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-amber-400">
                      {b.blockedCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">Ошибки</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-rose-400">
                      {b.failedCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
                    <div className="text-slate-500">Пропущено (блок)</div>
                    <div className="mt-0.5 text-base font-semibold tabular-nums text-slate-300">
                      {b.skippedBlockedCount}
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
