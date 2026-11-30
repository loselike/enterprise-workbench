import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { Check, ChevronDown, ChevronRight, Settings, X } from 'lucide-react';
import { displayTime, errorText, postJSON, type Client } from './api';
import { notificationDestination, type NotificationItem, type NotificationSnapshot } from './notifications';
import { Empty, Notice, PageControls, Tabs } from './ui';
import { workspaceHref, type AppDestination } from './workspace-location';

const categories = [
  { id: 'all', text: '全部' }, { id: 'direct', text: '私聊' }, { id: 'mention', text: '@我' },
  { id: 'group', text: '群聊' }, { id: 'announcements', text: '公告' },
] as const;

const labels: Record<NotificationItem['category'], string> = {
  direct: '私聊', mention: '@我', group: '群聊', company: '公司公告', 'group-announcement': '群公告',
};

const notificationDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
const notificationClock = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const notificationDate = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' });
const notificationYear = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric' });

function shortTime(value: string) {
  const date = new Date(value);
  const day = notificationDay.format(date);
  const today = notificationDay.format(Date.now());
  if (day === today) return notificationClock.format(date);
  return (day.slice(0, 4) === today.slice(0, 4) ? notificationDate : notificationYear).format(date);
}

type NotificationPage = { items: NotificationItem[]; nextCursor: string };

export function NotificationCenter({ anchor, client, snapshot, settingsError, close, refresh, settings, navigate, initialItem }: {
  anchor: RefObject<HTMLButtonElement | null>; client: Client; snapshot?: NotificationSnapshot; settingsError?: string;
  close: () => void; refresh: () => void; settings: () => void; navigate: (target: AppDestination) => void;
  initialItem?: NotificationItem;
}) {
  const popup = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [category, setCategory] = useState<typeof categories[number]['id']>(initialItem ? 'announcements' : 'all');
  const [cursors, setCursors] = useState(['']);
  const [expanded, setExpanded] = useState(initialItem?.key);
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState<{ key: string; data?: NotificationPage; error?: string }>();
  const [read, setRead] = useState(new Set<string>());
  const [saving, setSaving] = useState<string>();
  const [readError, setReadError] = useState('');
  const cursor = cursors.at(-1) ?? '';
  const queryKey = category + '/' + cursor;
  const current = response?.key === queryKey ? response : undefined;
  const rows = current?.data?.items ?? [];
  const selectedAlert = !cursor && category === 'announcements' && initialItem?.key === expanded &&
    snapshot?.items.some(item => item.key === initialItem?.key) ? initialItem : undefined;
  const visibleRows = (selectedAlert && rows.every(item => item.key !== selectedAlert.key) ? [selectedAlert, ...rows] : rows)
    .filter(item => !read.has(item.key));
  const pendingTotal = cursor ? undefined : snapshot?.pendingTotal;
  const newest = cursor ? undefined : snapshot?.items[0]?.key;

  useLayoutEffect(() => {
    const element = popup.current;
    const trigger = anchor.current;
    if (!element || !trigger) return;
    const position = () => {
      const box = trigger.getBoundingClientRect();
      element.style.setProperty('--notification-top', box.bottom + 6 + 'px');
      element.style.setProperty('--notification-right', window.innerWidth - box.right + 'px');
    };
    position();
    trigger.focus({ preventScroll: true });
    element.showPopover();
    heading.current?.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    const topbar = trigger.closest('.topbar');
    if (topbar) observer.observe(topbar);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
      if (element.matches(':popover-open')) element.hidePopover();
    };
  }, [anchor]);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ category });
    if (cursor) query.set('before', cursor);
    void client.json<NotificationPage>('/notifications?' + query, { signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setResponse({ key: queryKey, data });
      }).catch(error => {
        if (!controller.signal.aborted) setResponse({ key: queryKey, error: errorText(error) });
      });
    return () => controller.abort();
  }, [client, category, cursor, queryKey, revision, pendingTotal, newest]);

  function goToItem(event: MouseEvent<HTMLAnchorElement>, item: NotificationItem) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(notificationDestination(item));
  }

  function changeCategory(next: typeof category) {
    setCategory(next);
    setCursors(['']);
    setExpanded(undefined);
    setReadError('');
  }

  async function markRead(item: NotificationItem, trigger: HTMLButtonElement) {
    setSaving(item.key);
    setReadError('');
    try {
      if (item.category === 'company') {
        await client.blob('/home/announcements/' + encodeURIComponent(item.id ?? '') + '/read', { method: 'PUT' });
      } else {
        await client.json('/chat/' + encodeURIComponent(item.thread ?? '') + '/notification-announcement',
          { ...postJSON({ revision: item.createdAt }), method: 'PUT' });
      }
      const focus = document.activeElement;
      if (popup.current?.matches(':popover-open') && (focus === trigger || focus === document.body)) {
        heading.current?.focus({ preventScroll: true });
      }
      setRead(previous => new Set(previous).add(item.key));
      setRevision(value => value + 1);
      refresh();
    } catch (cause) {
      setReadError(errorText(cause));
    } finally {
      setSaving(undefined);
    }
  }

  return <div ref={popup} id="notification-center" className="notification-center" popover="auto" role="dialog"
    aria-labelledby="notification-center-heading" onToggle={event => {
      if (event.newState === 'closed') close();
    }}>
    <header className="detail-header notification-center-header">
      <h2 ref={heading} tabIndex={-1} id="notification-center-heading">通知中心</h2>
      <div className="notification-center-actions">
        <button type="button" className="icon-button" aria-label="消息通知设置" title="消息通知设置" onClick={settings}><Settings size={17} aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label="关闭" title="关闭" onClick={() => popup.current?.hidePopover()}><X size={17} aria-hidden="true" /></button>
      </div>
    </header>
    <div className="notification-center-tools"><Tabs items={categories} value={category} onChange={changeCategory} label="通知类型" /></div>
    {readError && <div className="notification-unavailable"><Notice>{readError}</Notice></div>}
    {settingsError && <div className="notification-unavailable"><Notice>{settingsError}</Notice>
      <button type="button" className="text-button" onClick={refresh}>重新读取通知设置</button></div>}
    {current?.error && <div className="notification-unavailable"><Notice>{current.error}</Notice>
      <button type="button" className="text-button" onClick={() => { setResponse(undefined); setRevision(value => value + 1); }}>重试</button></div>}
    {!current && !visibleRows.length && <Empty loading>正在读取通知…</Empty>}
    {current?.data && !visibleRows.length && <Empty>{cursor ? '这一页的通知已处理' : '暂无待处理的通知'}</Empty>}
    {visibleRows.length > 0 && <ul className="notice-list">{visibleRows.map(item => {
      const announcement = !item.messageId;
      const isExpanded = announcement && expanded === item.key;
      const details = <>
        <span className="notification-unread-dot" aria-hidden="true" />
        <span className="notice-main">
          <span className="notice-heading"><strong title={item.title}>{item.title}</strong>
            <span className="notice-type" data-category={item.category}>{labels[item.category]}</span></span>
          {!isExpanded && <small className="notice-preview">{item.thread && item.category !== 'direct' ? item.sender + ' · ' : ''}{item.preview}</small>}
        </span>
        <time dateTime={item.createdAt} title={displayTime(item.createdAt)}>{shortTime(item.createdAt)}</time>
        {isExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
      </>;
      return <li key={item.key} className="notice-item">
        <div className="notice-row">
          {announcement
            ? <button type="button" className="notice-entry" aria-expanded={isExpanded}
                onClick={() => setExpanded(isExpanded ? undefined : item.key)}>{details}</button>
            : <a className="notice-entry" href={workspaceHref(notificationDestination(item))} onClick={event => goToItem(event, item)}>{details}</a>}
          {announcement && <button type="button" className="icon-button notice-mark-read" title="标为已读"
            aria-label={'标为已读 ' + item.title} disabled={saving !== undefined} onClick={event => void markRead(item, event.currentTarget)}>
            <Check size={14} aria-hidden="true" /><span>标为已读</span>
          </button>}
        </div>
        {isExpanded && <div className="notification-announcement">
          <small>{item.sender} · {displayTime(item.createdAt)}</small>
          <div className="notification-announcement-body">{item.preview}</div>
          {item.thread && <a className="text-button" href={workspaceHref(notificationDestination(item))} onClick={event => goToItem(event, item)}>查看群公告</a>}
        </div>}
      </li>;
    })}</ul>}
    {(cursors.length > 1 || current?.data?.nextCursor) && <PageControls page={cursors.length}
      canNext={Boolean(current?.data?.nextCursor)} onPage={next => {
        const nextCursor = current?.data?.nextCursor;
        heading.current?.focus({ preventScroll: true });
        if (next < cursors.length) setCursors(cursors.slice(0, -1));
        else if (nextCursor) setCursors([...cursors, nextCursor]);
        setExpanded(undefined);
        setReadError('');
      }}><span>待处理通知</span></PageControls>}
  </div>;
}
