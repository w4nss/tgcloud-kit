import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';

export type Locale = 'en' | 'ru';

const STORAGE_KEY = 'tgcloud_kit_lang';

function detectInitialLocale(): Locale {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'ru') return saved;
  } catch {
    // Ignore storage access restrictions
  }
  const browserLang = (navigator.language || '').toLowerCase();
  return browserLang.startsWith('ru') ? 'ru' : 'en';
}

const EN = {
  common: {
    loadingApp: 'Loading tgcloud-kit...',
    copy: 'Copy',
    copied: 'Copied',
    cancel: 'Cancel',
    dismiss: 'Dismiss',
    refresh: 'Refresh',
    delete: 'Delete',
    pause: 'Pause',
    resume: 'Resume',
    guide: 'Guide',
    support: 'Support (@w4nss)',
    issues: 'Issues',
    all: 'All',
  },
  nav: {
    selfHosted: 'Self-Hosted',
    cloudBeta: 'Cloud · Public Beta',
    activeBot: 'Active Bot',
    projectsAndKeys: 'Projects & Keys',
    jobsAndCron: 'Jobs & Cron',
    broadcastsAndLogs: 'Broadcasts & Logs',
    swaggerDocs: 'Swagger API Docs',
    userGuide: 'User Guide',
    quota: 'Quota',
    upgradeLimit: 'Increase limit',
    logout: 'Log out',
    contactAuthorTitle: 'Message author on Telegram',
    reportIssueTitle: 'Report a bug or suggest a feature on GitHub',
  },
  auth: {
    subtitle: 'Cron, delayed timers & safe broadcasts for Telegram Serverless',
    singleModeHint: 'Self-Hosted mode: enter ADMIN_SECRET from your server .env file.',
    signInDashboard: 'Sign in to dashboard',
    checking: 'Checking...',
    publicBetaPrefix: 'Public Beta',
    publicBetaFree: 'free',
    publicBetaUpTo: (limit: string) => `up to ${limit} messages/mo`,
    publicBetaNoCard: 'No credit card required.',
    loginTab: 'Sign in',
    registerTab: 'Sign up',
    registrationClosed: 'Public registration is currently closed by the administrator.',
    email: 'Email',
    password: 'Password',
    passwordMinHint: '(min 8 chars)',
    wait: 'Please wait...',
    createAccount: 'Create account',
    signIn: 'Sign in',
    loginErrorFallback: 'Could not sign in. Please check your credentials.',
  },
  projects: {
    title: 'Projects & API Keys',
    subtitle:
      'Each project is one Telegram bot with an AES-256-GCM encrypted token and an independent rate limit.',
    connectBot: 'Connect Bot',
    emptyTitle: 'No bots connected yet',
    emptyDescription:
      'Add your first Telegram bot with its BOT_TOKEN — we verify it via getMe, encrypt it at rest, and issue an API key for tgcloud.',
    connectFirstBot: 'Connect first bot',
    tokenRejected: 'Telegram rejected token (401)',
    update: 'Update',
    tokenLabel: 'Token',
    limitLabel: 'Rate limit',
    selected: 'Selected',
    select: 'Select',
    tokenBtn: 'Token',
    keysTitle: (name: string) => `API Keys — ${name}`,
    keysSubtitle: 'Stored only as SHA-256 hashes. Send in the Authorization: Bearer header.',
    keyPlaceholder: 'Key name (e.g. prod-tgcloud)',
    issueKey: 'Issue key',
    noActiveKeys: 'No active API keys',
    lastUsed: 'Last used',
    revoke: 'Revoke',
    revokeConfirm: 'Revoke this API key? Bots using it will immediately lose access.',
    deleteConfirm: (name: string, username: string) =>
      `Delete project "${name}" (@${username})? All its cron rules and jobs will be removed.`,
    quickstartTitle: 'Quickstart for tgcloud.ai',
    quickstartSubtitle: 'Single zero-npm client file using only built-in sdk/fetch.',
    createModalTitle: 'Connect Telegram Bot',
    projectNameLabel: 'Project name',
    projectNamePlaceholder: 'My Reminder Bot',
    botTokenLabel: 'BOT_TOKEN from @BotFather',
    botTokenHint: 'Verified immediately via Telegram getMe and encrypted with AES-256-GCM.',
    rateLimitLabel: 'Send rate limit (msg/s, recommended 25)',
    verifyingGetMe: 'Verifying getMe...',
    createProjectBtn: 'Create project',
    saveKeyModalTitle: 'Save your API Key',
    saveKeyWarningLead: 'This key is shown ',
    saveKeyWarningBold: 'exactly once',
    saveKeyWarningTail:
      '. Only its SHA-256 hash is stored in the database — if you lose it, just issue a new one.',
    keyBoxLabel: (name: string) => `Key (${name})`,
    savedKeyBtn: 'I saved the key',
    rotateModalTitle: (name: string) => `Rotate BOT_TOKEN — ${name}`,
    newBotTokenLabel: 'New BOT_TOKEN',
    rotateHint: 'After a successful getMe check, invalid_token status automatically returns to active.',
    saveAndVerify: 'Save & verify',
    errCreate: 'Failed to create project',
    errIssueKey: 'Failed to issue API key',
    errRevokeKey: 'Failed to revoke API key',
    errRotateToken: 'Could not verify bot token',
    errTogglePause: 'Failed to update project status',
    errDeleteProject: 'Failed to delete project',
    snippetComment: '// 1. Copy client/tgcloud-kit.js to tgcloud/lib/tgcloud-kit.js',
    snippetKeyPlaceholder: 'tgck_live_PASTE_YOUR_API_KEY',
    snippetText: 'Reminder after 1 minute!',
    snippetReply: 'Scheduled! ID:',
  },
  jobs: {
    selectProjectTitle: 'Select a project',
    selectProjectDesc:
      'Connect or select a bot on the "Projects & Keys" tab to view its delayed timers and cron schedules.',
    title: (name: string) => `Jobs & Cron — ${name}`,
    subtitle: 'Recurring schedules (PUT /v1/crons/:name) and delayed timers (POST /v1/jobs).',
    cronsHeading: (count: number) => `Cron Schedules (${count})`,
    noCronsPrefix: 'No active cron rules yet. Create one via ',
    colName: 'Name',
    colScheduleTz: 'Schedule / TZ',
    colMethodChat: 'Method / Chat ID',
    colNextRun: 'Next run',
    colStatus: 'Status',
    colActions: 'Actions',
    jobsHeading: (count: number) => `Job Queue (${count})`,
    noJobs: 'No jobs with this status yet.',
    colSourceMethod: 'Source / Method',
    colChatId: 'Chat ID',
    colRunAt: 'Run at',
    colAttempts: 'Attempts',
    colStatusError: 'Status / Error',
    colAction: 'Action',
    deleteCronConfirm: (name: string) => `Delete cron rule "${name}"?`,
    errLoad: 'Failed to load jobs and cron rules',
    errToggleCron: 'Failed to update cron rule',
    errDeleteCron: 'Failed to delete cron rule',
    errCancelJob: 'Failed to cancel job',
  },
  broadcasts: {
    selectProjectTitle: 'Select a project',
    selectProjectDesc:
      'Select a connected bot on the "Projects & Keys" tab to monitor broadcast progress and export blocked_chats.csv.',
    title: (name: string) => `Broadcasts & Logs — ${name}`,
    subtitle: 'Safe campaign delivery (25 msg/s), automatic 403 block collection, and CSV export.',
    downloadCsv: 'Download blocked_chats.csv',
    emptyTitle: 'No broadcasts yet',
    emptyDesc:
      "Start a safe broadcast from tgcloud via kit.broadcast({ chatIds, method: 'copyMessage', payload }) — live progress will appear here.",
    cancelConfirm: 'Stop this broadcast? Unsent messages will be cancelled and quota refunded.',
    defaultName: (idPrefix: string) => `Broadcast ${idPrefix}`,
    methodLabel: 'Method',
    createdLabel: 'Created',
    finishedLabel: 'Finished',
    stopBtn: 'Stop',
    statQueued: 'Queued',
    statDelivered: 'Delivered',
    statBlocked: '403 Blocked',
    statFailed: 'Failed',
    statSkipped: 'Skipped (blocked)',
    errLoad: 'Failed to load broadcasts',
    errCancel: 'Failed to cancel broadcast',
  },
} as const;

type DeepWiden<T> = T extends (...args: infer A) => infer R
  ? (...args: A) => R
  : T extends string
    ? string
    : { readonly [K in keyof T]: DeepWiden<T[K]> };

type Dictionary = DeepWiden<typeof EN>;

const RU: Dictionary = {
  common: {
    loadingApp: 'Загрузка tgcloud-kit...',
    copy: 'Копировать',
    copied: 'Скопировано',
    cancel: 'Отмена',
    dismiss: 'Скрыть',
    refresh: 'Обновить',
    delete: 'Удалить',
    pause: 'Пауза',
    resume: 'Включить',
    guide: 'Руководство',
    support: 'Поддержка (@w4nss)',
    issues: 'Issues',
    all: 'Все',
  },
  nav: {
    selfHosted: 'Self-Hosted',
    cloudBeta: 'Cloud · Public Beta',
    activeBot: 'Активный бот',
    projectsAndKeys: 'Проекты и ключи',
    jobsAndCron: 'Задачи и Cron',
    broadcastsAndLogs: 'Рассылки и логи',
    swaggerDocs: 'Swagger API Docs',
    userGuide: 'Руководство',
    quota: 'Квота',
    upgradeLimit: 'Увеличить лимит',
    logout: 'Выйти',
    contactAuthorTitle: 'Написать автору в Telegram',
    reportIssueTitle: 'Сообщить о баге или предложить идею на GitHub',
  },
  auth: {
    subtitle: 'Cron, отложенные таймеры и безопасные рассылки для Telegram Serverless',
    singleModeHint: 'Режим Self-Hosted: введите ADMIN_SECRET из файла .env вашего сервера.',
    signInDashboard: 'Войти в дашборд',
    checking: 'Проверка...',
    publicBetaPrefix: 'Public Beta',
    publicBetaFree: 'бесплатно',
    publicBetaUpTo: (limit: string) => `до ${limit} сообщений/мес`,
    publicBetaNoCard: 'Без привязки карты.',
    loginTab: 'Вход',
    registerTab: 'Регистрация',
    registrationClosed: 'Открытая регистрация временно закрыта администратором.',
    email: 'Email',
    password: 'Пароль',
    passwordMinHint: '(минимум 8 символов)',
    wait: 'Подождите...',
    createAccount: 'Создать аккаунт',
    signIn: 'Войти',
    loginErrorFallback: 'Не удалось выполнить вход. Проверьте данные.',
  },
  projects: {
    title: 'Проекты и API-ключи',
    subtitle:
      'Каждый проект — это один Telegram-бот с зашифрованным токеном (AES-256-GCM) и независимым лимитом скорости.',
    connectBot: 'Подключить бота',
    emptyTitle: 'Пока нет подключённых ботов',
    emptyDescription:
      'Добавьте своего первого Telegram-бота по BOT_TOKEN — мы проверим его через getMe, зашифруем токен и выдадим API-ключ для tgcloud.',
    connectFirstBot: 'Подключить первого бота',
    tokenRejected: 'Telegram отклонил токен (401)',
    update: 'Обновить',
    tokenLabel: 'Токен',
    limitLabel: 'Лимит',
    selected: 'Выбран',
    select: 'Выбрать',
    tokenBtn: 'Токен',
    keysTitle: (name: string) => `API-ключи проекта «${name}»`,
    keysSubtitle: 'Хранятся в БД только как SHA-256 хэш. Передаются в заголовке Authorization: Bearer.',
    keyPlaceholder: 'Название ключа (например, prod-tgcloud)',
    issueKey: 'Выпустить',
    noActiveKeys: 'Активных ключей нет',
    lastUsed: 'Использован',
    revoke: 'Отозвать',
    revokeConfirm: 'Отозвать этот API-ключ? Боты с ним сразу потеряют доступ.',
    deleteConfirm: (name: string, username: string) =>
      `Удалить проект «${name}» (@${username})? Все его cron и задачи будут удалены.`,
    quickstartTitle: 'Быстрый старт для tgcloud',
    quickstartSubtitle: 'Однофайловый zero-npm клиент, использует только встроенный sdk/fetch.',
    createModalTitle: 'Подключить Telegram-бота',
    projectNameLabel: 'Название проекта',
    projectNamePlaceholder: 'Мой квиз-бот',
    botTokenLabel: 'BOT_TOKEN от @BotFather',
    botTokenHint: 'Сервер сразу проверит токен через getMe и зашифрует его AES-256-GCM.',
    rateLimitLabel: 'Лимит скорости отправки (msg/s, рекомендуется 25)',
    verifyingGetMe: 'Проверка getMe...',
    createProjectBtn: 'Создать проект',
    saveKeyModalTitle: 'Сохраните ваш API-ключ',
    saveKeyWarningLead: 'Этот ключ показывается ',
    saveKeyWarningBold: 'ровно один раз',
    saveKeyWarningTail:
      '. В базе хранится только его SHA-256 хэш — если потеряете, просто выпустите новый.',
    keyBoxLabel: (name: string) => `Ключ (${name})`,
    savedKeyBtn: 'Я сохранил ключ',
    rotateModalTitle: (name: string) => `Обновить BOT_TOKEN — ${name}`,
    newBotTokenLabel: 'Новый BOT_TOKEN',
    rotateHint: 'После успешной проверки через getMe статус invalid_token автоматически переключится в active.',
    saveAndVerify: 'Сохранить и проверить',
    errCreate: 'Ошибка создания проекта',
    errIssueKey: 'Не удалось выпустить API-ключ',
    errRevokeKey: 'Не удалось отозвать API-ключ',
    errRotateToken: 'Не удалось проверить токен',
    errTogglePause: 'Не удалось изменить статус проекта',
    errDeleteProject: 'Не удалось удалить проект',
    snippetComment: '// 1. Скопируйте client/tgcloud-kit.js в tgcloud/lib/tgcloud-kit.js',
    snippetKeyPlaceholder: 'tgck_live_ВСТАВЬТЕ_ВАШ_КЛЮЧ',
    snippetText: 'Напоминание через 1 минуту!',
    snippetReply: 'Готово! ID:',
  },
  jobs: {
    selectProjectTitle: 'Выберите проект',
    selectProjectDesc:
      'Подключите или выберите бота на вкладке «Проекты и ключи», чтобы видеть его таймеры и cron-расписания.',
    title: (name: string) => `Задачи и Cron — ${name}`,
    subtitle: 'Регулярные расписания (PUT /v1/crons/:name) и отложенные таймеры (POST /v1/jobs).',
    cronsHeading: (count: number) => `Cron-расписания (${count})`,
    noCronsPrefix: 'Нет активных cron-правил. Создайте правило через ',
    colName: 'Имя',
    colScheduleTz: 'Расписание / TZ',
    colMethodChat: 'Метод / Chat ID',
    colNextRun: 'След. запуск',
    colStatus: 'Статус',
    colActions: 'Действия',
    jobsHeading: (count: number) => `Очередь задач (${count})`,
    noJobs: 'Задач с таким статусом пока нет.',
    colSourceMethod: 'Источник / Метод',
    colChatId: 'Chat ID',
    colRunAt: 'Время запуска',
    colAttempts: 'Попытки',
    colStatusError: 'Статус / Ошибка',
    colAction: 'Действие',
    deleteCronConfirm: (name: string) => `Удалить cron-правило «${name}»?`,
    errLoad: 'Не удалось загрузить задачи и cron',
    errToggleCron: 'Не удалось обновить cron-правило',
    errDeleteCron: 'Не удалось удалить cron-правило',
    errCancelJob: 'Не удалось отменить задачу',
  },
  broadcasts: {
    selectProjectTitle: 'Выберите проект',
    selectProjectDesc:
      'Выберите подключённого бота на вкладке «Проекты и ключи», чтобы видеть прогресс рассылок и выгружать blocked_chats.csv.',
    title: (name: string) => `Рассылки и логи — ${name}`,
    subtitle: 'Прогресс кампаний (25 msg/s), автоматический сбор 403-блокировок и выгрузка в CSV.',
    downloadCsv: 'Скачать blocked_chats.csv',
    emptyTitle: 'Рассылок пока нет',
    emptyDesc:
      "Запустите безопасную массовую рассылку из tgcloud через kit.broadcast({ chatIds, method: 'copyMessage', payload }) — здесь появится прогресс в реальном времени.",
    cancelConfirm: 'Остановить эту рассылку? Неотправленные сообщения не уйдут, квота вернётся.',
    defaultName: (idPrefix: string) => `Рассылка ${idPrefix}`,
    methodLabel: 'Метод',
    createdLabel: 'Создана',
    finishedLabel: 'Завершена',
    stopBtn: 'Остановить',
    statQueued: 'В очереди',
    statDelivered: 'Доставлено',
    statBlocked: '403 Блок',
    statFailed: 'Ошибки',
    statSkipped: 'Пропущено (блок)',
    errLoad: 'Не удалось загрузить рассылки',
    errCancel: 'Не удалось остановить рассылку',
  },
};

const DICTIONARIES: Record<Locale, Dictionary> = { en: EN, ru: RU };

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: Dictionary;
  formatNumber: (n: number) => string;
  formatDateTime: (iso: string | null) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const value = useMemo<I18nContextValue>(() => {
    const intlLocale = locale === 'ru' ? 'ru-RU' : 'en-US';
    return {
      locale,
      setLocale,
      t: DICTIONARIES[locale],
      formatNumber: (n: number) => n.toLocaleString(intlLocale),
      formatDateTime: (iso: string | null) => {
        if (!iso) return '—';
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return iso;
        return d.toLocaleString(intlLocale, {
          day: '2-digit',
          month: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
      },
    };
  }, [locale, setLocale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}

export function LanguageSwitcher({ className = '' }: { className?: string }) {
  const { locale, setLocale } = useI18n();
  return (
    <div
      className={`inline-flex items-center rounded-lg border border-slate-800 bg-slate-950 p-0.5 text-[11px] font-medium ${className}`}
      role="group"
      aria-label="Language switcher"
    >
      <button
        type="button"
        onClick={() => setLocale('en')}
        className={`rounded-md px-2 py-0.5 transition cursor-pointer ${
          locale === 'en' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
        }`}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLocale('ru')}
        className={`rounded-md px-2 py-0.5 transition cursor-pointer ${
          locale === 'ru' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
        }`}
      >
        RU
      </button>
    </div>
  );
}
