import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, BellOff, Check, ChevronRight, Settings, X } from 'lucide-react';
import type { LiveStatus } from './use-visible-polling';
import { displayTime, errorText, postJSON, type Client } from './api';
import { Empty, Modal, Notice, Tabs } from './ui';
import type { AppDestination } from './workspace-location';
import './notifications.css';

export const notificationModes = [
  { id: 'all', text: '全部新消息', description: '提醒此会话的所有新消息和公告。' },
  { id: 'mentions', text: '仅 @我', description: '提醒提及你的消息和群公告。' },
  { id: 'mute', text: '完全静音', description: '仅在会话列表保留未读提示。' },
] as const;
export type NotificationMode = typeof notificationModes[number]['id'];
type Preferences = { banner: boolean; desktop: boolean; sound: boolean; quietStart: string; quietEnd: string };
type Thread = { key: string; mode: NotificationMode; unread: number; mentions: number };
export type NotificationItem = {
  key: string; category: 'direct' | 'mention' | 'group' | 'company' | 'group-announcement';
  thread?: string; messageId?: string; id?: string; title: string; sender: string; preview: string; createdAt: string;
};
export type NotificationSnapshot = { account: string; preferences: Preferences; threads: Thread[]; items: NotificationItem[]; live: boolean; serverTime: string };

export function actionableUnread(thread: Pick<Thread, 'unread' | 'mentions'>, mode: NotificationMode) {
  return mode === 'all' ? thread.unread : mode === 'mentions' ? thread.mentions : 0;
}

function putJSON(value: unknown): RequestInit {
  return { ...postJSON(value), method: 'PUT' };
}

export function saveNotificationMode(client: Client, thread: string, mode: NotificationMode, legacy = false) {
  return client.json('/chat/' + encodeURIComponent(thread) + '/notification-mode', putJSON({ mode, legacy }));
}

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function quietNow(prefs: Preferences) {
  const { quietStart, quietEnd } = prefs;
  if (!quietStart || !quietEnd) return false;
  const now = clock.format(Date.now());
  return quietStart < quietEnd ? now >= quietStart && now < quietEnd : now >= quietStart || now < quietEnd;
}

function visibleLatest(item: NotificationItem) {
  if (!item.messageId || document.hidden || !document.hasFocus() || document.querySelector('dialog[open]')) return false;
  const list = document.querySelector<HTMLElement>('[data-notification-thread]');
  return list && list.dataset.notificationThread === item.thread && list.getClientRects().length > 0 &&
    list.scrollHeight - list.scrollTop - list.clientHeight < 72;
}

async function claimAlerts(account: string, items: NotificationItem[]): Promise<NotificationItem[]> {
  const key = 'workbench.notification-alerts.v1.' + account;
  const claim = () => {
    try {
      const now = Date.now();
      const stored = JSON.parse(localStorage.getItem(key) ?? '[]') as [string, number][];
      const seen = new Map(stored.filter(([, at]) => now - at < 10 * 60_000));
      const fresh = items.filter(item => !seen.has(item.key));
      for (const item of fresh) seen.set(item.key, now);
      localStorage.setItem(key, JSON.stringify([...seen].slice(-1200)));
      return fresh;
    } catch {
      return items;
    }
  };
  return navigator.locks ? navigator.locks.request(key, claim) : claim();
}

function itemTitle(item: NotificationItem) {
  if (item.category === 'mention') return item.sender + ' 在「' + item.title + '」中提到了你';
  if (item.category === 'group-announcement') return item.title + ' · 群公告';
  return item.title;
}

export function notificationDestination(item: NotificationItem): AppDestination {
  return { module: 'messages', chatThread: item.thread, item: item.messageId,
    view: item.category === 'group-announcement' ? 'messages-info' : undefined };
}

function playCue(context?: AudioContext) {
  if (!context || context.state !== 'running') return;
  const tone = context.createOscillator();
  const volume = context.createGain();
  const now = context.currentTime;
  tone.frequency.setValueAtTime(600, now);
  tone.frequency.setValueAtTime(800, now + 0.09);
  volume.gain.setValueAtTime(0.09, now);
  volume.gain.exponentialRampToValueAtTime(0.001, now + 0.23);
  tone.connect(volume);
  volume.connect(context.destination);
  tone.start(now);
  tone.stop(now + 0.24);
}

function desktopPermission() {
  return window.isSecureContext && 'Notification' in window ? Notification.permission : 'unsupported';
}

export function useWorkbenchNotifications(client: Client | undefined, navigate: (next: AppDestination) => void) {
  const [result, setResult] = useState<{ owner: Client; snapshot: NotificationSnapshot }>();
  const [loadError, setLoadError] = useState<{ owner: Client; message: string }>();
  const [toast, setToast] = useState<{ owner: Client; item: NotificationItem }>();
  const [delivery, setDelivery] = useState<{ owner: Client; status: LiveStatus; revision: number }>();
  const reload = useRef<() => void>(() => {});
  const openDestination = useRef(navigate);
  const audio = useRef<AudioContext>(undefined);
  const openDesktop = useRef(new Set<Notification>());
  const snapshot = result?.owner === client ? result?.snapshot : undefined;
  const error = loadError?.owner === client ? loadError?.message : undefined;

  useEffect(() => { openDestination.current = navigate; }, [navigate]);
  useEffect(() => {
    if (!client) return;
    function unlock() {
      if (!('AudioContext' in window)) return;
      try {
        const context = audio.current ?? new AudioContext();
        audio.current = context;
        if (context.state !== 'running') void context.resume().catch(() => {});
      } catch {
        // The browser can block audio in background or by policy.
      }
    }
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    const activeDesktop = openDesktop.current;
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
      if (audio.current) void audio.current.close().catch(() => {});
      audio.current = undefined;
      for (const notice of activeDesktop) notice.close();
      activeDesktop.clear();
    };
  }, [client]);

  useEffect(() => {
    if (!client) return;
    const owner = client;
    const controller = new AbortController();
    const { signal } = controller;
    let lastTime: number | undefined;
    let stream: EventSource | undefined;
    let streamReady = false;
    let streamRevision = 0;
    let timer: number;
    let pending = false;
    let needsRun = false;
    const localSeen = new Set<string>();

    async function notify(next: NotificationSnapshot, since: number) {
      const fresh = next.items.filter(item => Date.parse(item.createdAt) > since && !localSeen.has(item.key));
      if (!fresh.length) return;
      // Foreground tabs can claim and suppress alerts for the conversation being read.
      if (document.hidden || !document.hasFocus()) await new Promise(resolve => window.setTimeout(resolve, 450));
      if (signal.aborted) return;
      const claimed = await claimAlerts(next.account, fresh);
      if (signal.aborted) return;
      const hiddenByFocus = claimed.filter(item => !visibleLatest(item));
      if (!hiddenByFocus.length || quietNow(next.preferences)) return;
      const item = hiddenByFocus[0];
      const { banner, desktop, sound } = next.preferences;
      if (!document.hidden && banner) setToast({ owner, item });
      if ((document.hidden || !document.hasFocus()) && desktop && desktopPermission() === 'granted') {
        try {
          const notice = new Notification('企业协同工作台', {
            body: '你有新的消息或公告', tag: 'workbench:' + next.account + ':' + item.key,
          });
          openDesktop.current.add(notice);
          notice.onclose = () => openDesktop.current.delete(notice);
          notice.onclick = () => {
            if (signal.aborted) return;
            window.focus();
            if (item.category === 'company' || item.category === 'group-announcement') {
              window.dispatchEvent(new CustomEvent<NotificationItem>('workbench:open-notifications', { detail: item }));
            }
            else openDestination.current(notificationDestination(item));
            notice.close();
          };
        } catch {
          // The platform can restrict OS notifications even after granting permission.
        }
      }
      if (sound) playCue(audio.current);
    }

    async function pull() {
      if (signal.aborted) return;
      if (pending) {
        needsRun = true;
        return;
      }
      window.clearTimeout(timer);
      pending = true;
      needsRun = false;
      try {
        const next = await owner.json<NotificationSnapshot>('/notifications', { signal });
        if (signal.aborted) return;
        setResult({ owner, snapshot: next });
        setLoadError(undefined);
        if (lastTime) void notify(next, lastTime).catch(() => {});
        localSeen.clear();
        next.items.forEach(item => localSeen.add(item.key));
        // Two overlapping snapshots allow messages committed during an earlier inbox read.
        lastTime = Date.parse(next.serverTime) - 5000;
        if (next.live && !stream && 'EventSource' in window) {
          stream = new EventSource(new URL('api/chat/events', window.location.href));
          const onStream = (ready: boolean) => {
            streamReady = ready;
            setDelivery({ owner, status: ready ? 'live' : 'polling', revision: ++streamRevision });
            void pull();
          };
          stream.addEventListener('ready', () => onStream(true));
          stream.addEventListener('update', () => onStream(true));
          stream.onerror = () => onStream(false);
        }
      } catch (cause) {
        if (!signal.aborted) setLoadError({ owner, message: errorText(cause) });
      } finally {
        pending = false;
        if (!signal.aborted) timer = window.setTimeout(() => void pull(), needsRun ? 0 : streamReady ? 12_000 : 4000);
      }
    }
    const wake = () => { if (!document.hidden) void pull(); };
    reload.current = () => void pull();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    void pull();
    return () => {
      controller.abort();
      stream?.close();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
    };
  }, [client]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(undefined), 6500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return {
    snapshot, error,
    delivery: delivery?.owner === client ? delivery : undefined,
    toast: toast?.owner === client ? toast?.item : undefined,
    dismiss: () => setToast(undefined),
    refresh: useCallback(() => reload.current(), []),
  };
}

export function ConversationNotificationSettings({ client, title, thread, mode, close, changed }: {
  client: Client; title: string; thread: string; mode: NotificationMode; close: () => void; changed: () => void;
}) {
  const [choice, setChoice] = useState(mode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await saveNotificationMode(client, thread, choice);
      changed();
      close();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }
  return <Modal title="会话提醒" close={close} closeDisabled={busy} titleIcon={<Bell size={18} />}>
    <form className="notification-form" onSubmit={event => void save(event)}>
      <strong>{title}</strong>
      <fieldset className="notification-choices" disabled={busy}>
        <legend className="sr-only">提醒方式</legend>
        {notificationModes.map(option => <label key={option.id}>
          <input type="radio" name="notification-mode" checked={choice === option.id} onChange={() => setChoice(option.id)} />
          <span>{option.text}<small>{option.description}</small></span>
        </label>)}
      </fieldset>
      {error && <Notice>{error}</Notice>}
      <footer className="dialog-actions">
        <button type="button" className="button" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy}>{busy ? '正在保存…' : '保存'}</button>
      </footer>
    </form>
  </Modal>;
}

export function NotificationSettings({ client, preferences, close, changed }: {
  client: Client; preferences: Preferences; close: () => void; changed: () => void;
}) {
  const [form, setForm] = useState(preferences);
  const [quiet, setQuiet] = useState(Boolean(preferences.quietStart));
  const [permission, setPermission] = useState(desktopPermission);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function desktop(checked: boolean) {
    if (!checked) {
      setForm(previous => ({ ...previous, desktop: false }));
      return;
    }
    if (desktopPermission() === 'default') {
      const next = await Notification.requestPermission().catch(() => desktopPermission());
      setPermission(next);
    }
    setForm(previous => ({ ...previous, desktop: desktopPermission() === 'granted' }));
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await client.json('/notifications/preferences', putJSON(quiet ? form : { ...form, quietStart: '', quietEnd: '' }));
      changed();
      close();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }
  return <Modal title="消息通知设置" close={close} closeDisabled={busy} titleIcon={<Settings size={18} />}>
    <form className="notification-form" onSubmit={event => void save(event)}>
      <fieldset className="notification-choices" disabled={busy}>
        <legend className="sr-only">消息提醒渠道</legend>
        <label><input type="checkbox" checked={form.banner} onChange={event => setForm({ ...form, banner: event.target.checked })} />
          <span>站内横幅<small>在工作台页面提示新消息。</small></span></label>
        <label><input type="checkbox" checked={form.desktop} disabled={!form.desktop && (permission === 'denied' || permission === 'unsupported')}
          onChange={event => void desktop(event.target.checked)} />
          <span>桌面提醒<small>{permission === 'denied' ? '浏览器已禁止提醒，可在站点权限中开启。'
            : permission === 'unsupported' ? '桌面提醒需要受支持的浏览器和 HTTPS。'
              : permission === 'default' && form.desktop ? '此设备尚未授权，可重新启用桌面提醒。' : '工作台在后台时提示，仅显示通用提示。'}</small></span></label>
        <label><input type="checkbox" checked={form.sound} onChange={event => setForm({ ...form, sound: event.target.checked })} />
          <span>提示音</span></label>
        <label><input type="checkbox" checked={quiet} onChange={event => setQuiet(event.target.checked)} />
          <span>定时免打扰<small>北京时间。期间保留未读和通知中心记录。</small></span></label>
        {quiet && <div className="quiet-hours">
          <label>开始 <input type="time" required value={form.quietStart} onChange={event => setForm({ ...form, quietStart: event.target.value })} /></label>
          <label>结束 <input type="time" required value={form.quietEnd} onChange={event => setForm({ ...form, quietEnd: event.target.value })} /></label>
        </div>}
      </fieldset>
      {error && <Notice>{error}</Notice>}
      <footer className="dialog-actions">
        <button type="button" className="button" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy}>{busy ? '正在保存…' : '保存设置'}</button>
      </footer>
    </form>
  </Modal>;
}

const categories = [
  { id: 'all', text: '全部' }, { id: 'direct', text: '私聊' }, { id: 'mention', text: '@我' },
  { id: 'group', text: '群聊' }, { id: 'announcements', text: '公告' },
] as const;

export function NotificationCenter({ client, snapshot, error, close, refresh, settings, navigate, initialItem }: {
  client: Client; snapshot?: NotificationSnapshot; error?: string; close: () => void; refresh: () => void;
  settings: () => void; navigate: (target: AppDestination) => void; initialItem?: NotificationItem;
}) {
  const [category, setCategory] = useState<typeof categories[number]['id']>('all');
  const [selected, setSelected] = useState(initialItem);
  const [acknowledged, setAcknowledged] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const rows = snapshot?.items.filter(item => category === 'all' || item.category === category ||
    (category === 'announcements' && (item.category === 'company' || item.category === 'group-announcement'))) ?? [];

  function open(item: NotificationItem) {
    setActionError('');
    if (item.messageId) navigate(notificationDestination(item));
    else setSelected(item);
  }
  async function markRead(item: NotificationItem) {
    setBusy(true);
    setActionError('');
    try {
      if (item.category === 'company') {
        await client.blob('/home/announcements/' + encodeURIComponent(item.id ?? '') + '/read', { method: 'PUT' });
      } else {
        await client.json('/chat/' + encodeURIComponent(item.thread ?? '') + '/notification-announcement',
          putJSON({ revision: item.createdAt }));
      }
      setAcknowledged(item.key);
      refresh();
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return <Modal title="通知中心" close={close} closeDisabled={busy} titleIcon={<Bell size={18} />}>
    <div className="notification-center">
      {!selected && <>
        <div className="notification-center-tools">
          <Tabs items={categories} value={category} onChange={setCategory} label="通知类型" />
          <button type="button" className="icon-button" aria-label="消息通知设置" title="消息通知设置" onClick={settings}><Settings size={18} /></button>
        </div>
        {error && <div className="notification-unavailable"><Notice>{error}</Notice><button className="text-button" onClick={refresh}>重试</button></div>}
        {!snapshot && !error && <Empty loading>正在读取通知…</Empty>}
        {snapshot && !rows.length && <Empty>暂无此类待查看通知</Empty>}
        <ul className="notice-list">{rows.map(item => <li key={item.key}>
          <button type="button" onClick={() => open(item)}>
            <span><strong>{itemTitle(item)}</strong><small>{item.preview}</small></span>
            <time dateTime={item.createdAt}>{displayTime(item.createdAt)}</time><ChevronRight size={15} aria-hidden="true" />
          </button>
        </li>)}</ul>
      </>}
      {selected && <article className="notification-announcement">
        <button className="text-button" onClick={() => { setSelected(undefined); setActionError(''); }} disabled={busy}>返回通知列表</button>
        <h3>{itemTitle(selected)}</h3>
        <small>{selected.sender} · {displayTime(selected.createdAt)}</small>
        <div className="notification-announcement-body">{selected.preview}</div>
        {actionError && <Notice>{actionError}</Notice>}
        <footer className="dialog-actions">
          {selected.thread && <button className="button" onClick={() => navigate(notificationDestination(selected))} disabled={busy}>查看群公告</button>}
          <button className="button primary" disabled={busy || acknowledged === selected.key} onClick={() => void markRead(selected)}>
            <Check size={16} />{acknowledged === selected.key ? '已读' : '标为已读'}
          </button>
        </footer>
      </article>}
    </div>
  </Modal>;
}

export function NotificationBanner({ item, close, open }: { item: NotificationItem; close: () => void; open: (item: NotificationItem) => void }) {
  return <div className="notification-banner" role="status">
    <button type="button" className="notification-banner-message" onClick={() => open(item)}>
      <Bell size={18} aria-hidden="true" /><span><strong>{itemTitle(item)}</strong><small>{item.preview}</small></span>
    </button>
    <button type="button" className="icon-button" aria-label="关闭消息提醒" onClick={close}><X size={16} /></button>
  </div>;
}

export function NotificationThreadIcon({ mode }: { mode: NotificationMode }) {
  if (mode === 'mute') return <BellOff size={19} />;
  return <Bell size={19} />;
}
