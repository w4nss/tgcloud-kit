import { Check, Copy, X } from 'lucide-react';
import { type ButtonHTMLAttributes, type ReactNode, useState } from 'react';
import { useI18n } from '../lib/i18n';

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  size?: 'sm' | 'md';
}) {
  const base =
    'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition focus:outline-none focus:ring-2 focus:ring-sky-500/40 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer';
  const sizes = {
    sm: 'px-3 py-1.5 text-xs',
    md: 'px-4 py-2 text-sm',
  };
  const variants = {
    primary: 'bg-sky-500 text-slate-950 hover:bg-sky-400',
    secondary: 'border border-slate-700 bg-slate-800/80 text-slate-100 hover:bg-slate-800',
    danger: 'border border-rose-500/40 bg-rose-500/15 text-rose-300 hover:bg-rose-500/25',
    ghost: 'text-slate-300 hover:bg-slate-800/80 hover:text-white',
  };
  return (
    <button className={`${base} ${sizes[size]} ${variants[variant]} ${className}`} {...props}>
      {children}
    </button>
  );
}

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`rounded-xl border border-slate-800/90 bg-slate-900/70 shadow-sm backdrop-blur ${className}`}
    >
      {children}
    </div>
  );
}

const STATUS_STYLES: Record<string, string> = {
  active: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
  sent: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
  completed: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300',
  scheduled: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
  queued: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
  pending: 'border-sky-500/30 bg-sky-500/15 text-sky-300',
  running: 'border-indigo-500/30 bg-indigo-500/15 text-indigo-300',
  processing: 'border-indigo-500/30 bg-indigo-500/15 text-indigo-300',
  paused: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
  blocked: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
  failed_retryable: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
  completed_with_errors: 'border-amber-500/30 bg-amber-500/15 text-amber-300',
  cancelled: 'border-slate-600/40 bg-slate-700/30 text-slate-300',
  deleted: 'border-slate-600/40 bg-slate-700/30 text-slate-400',
  invalid_token: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  failed: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  failed_permanent: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
};

export function StatusBadge({ status }: { status: string }) {
  const cls =
    STATUS_STYLES[status] ?? 'border-slate-700 bg-slate-800 text-slate-300';
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${cls}`}
    >
      {status}
    </span>
  );
}

export function CopyBox({ value, label }: { value: string; label?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="space-y-1.5">
      {label ? <div className="text-xs font-medium text-slate-400">{label}</div> : null}
      <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2">
        <code className="overflow-x-auto text-xs text-sky-300">{value}</code>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="shrink-0 rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
          title={t.common.copy}
        >
          {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
        </button>
      </div>
    </div>
  );
}

export function CodeBlock({ code, title }: { code: string; title?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-2">
        <span className="text-xs font-medium text-slate-400">{title ?? 'Code'}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-400" /> {t.common.copied}
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" /> {t.common.copy}
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-xs leading-relaxed text-slate-200">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <h3 className="text-base font-semibold text-white">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <Card className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <h3 className="text-base font-semibold text-white">{title}</h3>
      <p className="mt-1.5 max-w-md text-sm text-slate-400">{description}</p>
      {action ? <div className="mt-5">{action}</div> : null}
    </Card>
  );
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
