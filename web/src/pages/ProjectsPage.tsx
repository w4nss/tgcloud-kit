import { AlertTriangle, Bot, Key, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import {
  Button,
  Card,
  CodeBlock,
  CopyBox,
  EmptyState,
  Modal,
  StatusBadge,
} from '../components/ui';
import {
  type ApiKeyItem,
  DashboardApiError,
  type IssuedApiKey,
  type ProjectItem,
  dashboardApi,
} from '../lib/api';
import { useI18n } from '../lib/i18n';

export function ProjectsPage({
  projects,
  selectedProjectId,
  onSelectProject,
  onProjectsChanged,
}: {
  projects: ProjectItem[];
  selectedProjectId: string | null;
  onSelectProject: (id: string) => void;
  onProjectsChanged: () => Promise<void>;
}) {
  const { t, formatDateTime } = useI18n();
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [botToken, setBotToken] = useState('');
  const [rateLimitPerSec, setRateLimitPerSec] = useState(25);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [revealedKey, setRevealedKey] = useState<IssuedApiKey | null>(null);
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [rotateTarget, setRotateTarget] = useState<ProjectItem | null>(null);
  const [rotateToken, setRotateToken] = useState('');
  const [rotateError, setRotateError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const closeRotateModal = () => {
    setRotateTarget(null);
    setRotateToken('');
    setRotateError(null);
  };

  const activeProject = projects.find((p) => p.id === selectedProjectId) ?? projects[0] ?? null;
  const serverOrigin = window.location.origin;

  const loadKeys = async (projectId: string) => {
    try {
      const res = await dashboardApi.listApiKeys(projectId);
      setKeys(res.items);
    } catch {
      setKeys([]);
    }
  };

  useEffect(() => {
    if (activeProject) {
      void loadKeys(activeProject.id);
    } else {
      setKeys([]);
    }
  }, [activeProject?.id]);

  const handleCreateProject = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const created = await dashboardApi.createProject({
        name: name.trim(),
        botToken: botToken.trim(),
        rateLimitPerSec,
      });
      setShowCreate(false);
      setName('');
      setBotToken('');
      setRateLimitPerSec(25);
      await onProjectsChanged();
      onSelectProject(created.project.id);
      setRevealedKey(created.apiKey);
    } catch (err) {
      setFormError(err instanceof DashboardApiError ? err.message : t.projects.errCreate);
    } finally {
      setSubmitting(false);
    }
  };

  const handleIssueKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeProject) return;
    setActionError(null);
    try {
      const issued = await dashboardApi.createApiKey(
        activeProject.id,
        newKeyName.trim() || 'API key',
      );
      setNewKeyName('');
      setRevealedKey(issued);
      await loadKeys(activeProject.id);
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.projects.errIssueKey);
    }
  };

  const handleRevokeKey = async (keyId: string) => {
    if (!activeProject) return;
    if (!window.confirm(t.projects.revokeConfirm)) return;
    setActionError(null);
    try {
      await dashboardApi.revokeApiKey(activeProject.id, keyId);
      await loadKeys(activeProject.id);
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.projects.errRevokeKey);
      await loadKeys(activeProject.id);
    }
  };

  const handleRotateToken = async (e: FormEvent) => {
    e.preventDefault();
    if (!rotateTarget) return;
    setRotateError(null);
    try {
      await dashboardApi.updateProject(rotateTarget.id, { botToken: rotateToken.trim() });
      closeRotateModal();
      await onProjectsChanged();
    } catch (err) {
      setRotateError(err instanceof DashboardApiError ? err.message : t.projects.errRotateToken);
    }
  };

  const handleTogglePause = async (project: ProjectItem) => {
    setActionError(null);
    const nextStatus = project.status === 'paused' ? 'active' : 'paused';
    try {
      await dashboardApi.updateProject(project.id, { status: nextStatus });
      await onProjectsChanged();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.projects.errTogglePause);
      await onProjectsChanged();
    }
  };

  const handleDeleteProject = async (project: ProjectItem) => {
    if (!window.confirm(t.projects.deleteConfirm(project.name, project.botUsername))) {
      return;
    }
    setActionError(null);
    try {
      await dashboardApi.deleteProject(project.id);
      await onProjectsChanged();
    } catch (err) {
      setActionError(err instanceof DashboardApiError ? err.message : t.projects.errDeleteProject);
      await onProjectsChanged();
    }
  };

  const quickstartSnippet = `${t.projects.snippetComment}
import { api } from 'sdk';
import { createKit } from 'lib/tgcloud-kit';

const kit = createKit({
  baseUrl: '${serverOrigin}',
  apiKey: '${revealedKey?.rawKey ?? t.projects.snippetKeyPlaceholder}',
});

export default async function (message) {
  const job = await kit.schedule({
    chatId: message.chat.id,
    delaySeconds: 60,
    method: 'sendMessage',
    payload: { text: '${t.projects.snippetText}' },
    idempotencyKey: \`remind_\${message.chat.id}_\${message.message_id}\`,
  });
  await api.sendMessage({ chat_id: message.chat.id, text: \`${t.projects.snippetReply} \${job.id}\` });
}`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">{t.projects.title}</h2>
          <p className="text-sm text-slate-400">{t.projects.subtitle}</p>
        </div>
        <Button onClick={() => setShowCreate(true)}>
          <Plus className="h-4 w-4" /> {t.projects.connectBot}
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

      {projects.length === 0 ? (
        <EmptyState
          title={t.projects.emptyTitle}
          description={t.projects.emptyDescription}
          action={
            <Button onClick={() => setShowCreate(true)}>
              <Plus className="h-4 w-4" /> {t.projects.connectFirstBot}
            </Button>
          }
        />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {projects.map((p) => {
              const isSelected = activeProject?.id === p.id;
              return (
                <Card
                  key={p.id}
                  className={`p-4 transition ${
                    isSelected ? 'border-sky-500/60 ring-1 ring-sky-500/30' : 'hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectProject(p.id)}
                      className="text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-2">
                        <Bot className="h-4 w-4 text-sky-400" />
                        <span className="font-semibold text-white">{p.name}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-400">@{p.botUsername}</div>
                    </button>
                    <StatusBadge status={p.status} />
                  </div>

                  {p.status === 'invalid_token' ? (
                    <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-xs text-rose-200">
                      <span className="inline-flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        {t.projects.tokenRejected}
                      </span>
                      <button
                        type="button"
                        onClick={() => setRotateTarget(p)}
                        className="font-medium underline hover:text-white cursor-pointer"
                      >
                        {t.projects.update}
                      </button>
                    </div>
                  ) : null}

                  <div className="mt-4 grid grid-cols-2 gap-2 border-t border-slate-800/80 pt-3 text-xs">
                    <div>
                      <div className="text-slate-500">{t.projects.tokenLabel}</div>
                      <div className="font-mono text-slate-300">{p.botTokenMasked}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">{t.projects.limitLabel}</div>
                      <div className="tabular-nums text-slate-300">{p.rateLimitPerSec} msg/s</div>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant={isSelected ? 'primary' : 'secondary'}
                      onClick={() => onSelectProject(p.id)}
                    >
                      {isSelected ? t.projects.selected : t.projects.select}
                    </Button>
                    <Button size="sm" variant="secondary" onClick={() => setRotateTarget(p)}>
                      <RefreshCw className="h-3.5 w-3.5" /> {t.projects.tokenBtn}
                    </Button>
                    {p.status !== 'invalid_token' ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void handleTogglePause(p)}
                      >
                        {p.status === 'paused' ? t.common.resume : t.common.pause}
                      </Button>
                    ) : null}
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => void handleDeleteProject(p)}
                      title={t.common.delete}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>

          {activeProject ? (
            <div className="grid gap-6 lg:grid-cols-2">
              <Card className="p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-semibold text-white">
                      {t.projects.keysTitle(activeProject.name)}
                    </h3>
                    <p className="text-xs text-slate-400">{t.projects.keysSubtitle}</p>
                  </div>
                  <Key className="h-4 w-4 text-slate-500" />
                </div>

                <form onSubmit={(e) => void handleIssueKey(e)} className="flex gap-2">
                  <input
                    type="text"
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    placeholder={t.projects.keyPlaceholder}
                    className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                  <Button type="submit" size="sm">
                    {t.projects.issueKey}
                  </Button>
                </form>

                <div className="divide-y divide-slate-800/80 rounded-lg border border-slate-800">
                  {keys.length === 0 ? (
                    <div className="p-4 text-center text-xs text-slate-400">
                      {t.projects.noActiveKeys}
                    </div>
                  ) : (
                    keys.map((k) => (
                      <div key={k.id} className="flex items-center justify-between gap-2 px-3 py-2.5 text-xs">
                        <div>
                          <div className="font-medium text-slate-200">{k.name}</div>
                          <div className="mt-0.5 font-mono text-slate-400">
                            {k.keyPrefix}••••••••
                            <span className="ml-2 font-sans text-slate-500">
                              {t.projects.lastUsed}: {formatDateTime(k.lastUsedAt)}
                            </span>
                          </div>
                        </div>
                        <Button size="sm" variant="danger" onClick={() => void handleRevokeKey(k.id)}>
                          {t.projects.revoke}
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </Card>

              <Card className="p-5 space-y-3">
                <div>
                  <h3 className="font-semibold text-white">{t.projects.quickstartTitle}</h3>
                  <p className="text-xs text-slate-400">{t.projects.quickstartSubtitle}</p>
                </div>
                <CodeBlock title="tgcloud/handlers/message.js" code={quickstartSnippet} />
              </Card>
            </div>
          ) : null}
        </>
      )}

      {showCreate ? (
        <Modal title={t.projects.createModalTitle} onClose={() => setShowCreate(false)}>
          <form onSubmit={(e) => void handleCreateProject(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">
                {t.projects.projectNameLabel}
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t.projects.projectNamePlaceholder}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">
                {t.projects.botTokenLabel}
              </label>
              <input
                type="password"
                required
                value={botToken}
                onChange={(e) => setBotToken(e.target.value)}
                placeholder="123456789:AAH..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
              />
              <p className="text-xs text-slate-500">{t.projects.botTokenHint}</p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">
                {t.projects.rateLimitLabel}
              </label>
              <input
                type="number"
                min={1}
                max={28}
                value={rateLimitPerSec}
                onChange={(e) => setRateLimitPerSec(Number(e.target.value))}
                className="w-32 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-sky-500 focus:outline-none"
              />
            </div>

            {formError ? (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {formError}
              </div>
            ) : null}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setShowCreate(false)}>
                {t.common.cancel}
              </Button>
              <Button type="submit" disabled={submitting}>
                {submitting ? t.projects.verifyingGetMe : t.projects.createProjectBtn}
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}

      {revealedKey ? (
        <Modal title={t.projects.saveKeyModalTitle} onClose={() => setRevealedKey(null)}>
          <div className="space-y-4">
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
              {t.projects.saveKeyWarningLead}
              <strong>{t.projects.saveKeyWarningBold}</strong>
              {t.projects.saveKeyWarningTail}
            </div>
            <CopyBox label={t.projects.keyBoxLabel(revealedKey.name)} value={revealedKey.rawKey} />
            <div className="flex justify-end">
              <Button onClick={() => setRevealedKey(null)}>{t.projects.savedKeyBtn}</Button>
            </div>
          </div>
        </Modal>
      ) : null}

      {rotateTarget ? (
        <Modal
          title={t.projects.rotateModalTitle(rotateTarget.name)}
          onClose={closeRotateModal}
        >
          <form onSubmit={(e) => void handleRotateToken(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-300">
                {t.projects.newBotTokenLabel}
              </label>
              <input
                type="password"
                required
                value={rotateToken}
                onChange={(e) => setRotateToken(e.target.value)}
                placeholder="123456789:AAH..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-white focus:border-sky-500 focus:outline-none"
              />
              <p className="text-xs text-slate-500">{t.projects.rotateHint}</p>
            </div>
            {rotateError ? (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {rotateError}
              </div>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={closeRotateModal}>
                {t.common.cancel}
              </Button>
              <Button type="submit">{t.projects.saveAndVerify}</Button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
