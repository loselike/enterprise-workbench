import { Fragment, useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { ArrowDown, ArrowLeft, AtSign, Bell, Check, CheckCheck, ChevronDown, ChevronRight, Clipboard,
  Download, Eye, FileText, Folder, FolderPlus, Image, ImagePlus, ListFilter, Maximize2, Minimize2, MoreHorizontal, Pin, PinOff,
  Reply, Search, Send, Smile, SquareCheck, SquarePen, Star, UsersRound, X } from 'lucide-react';
import { type Client, errorText, postJSON, requestID } from './api';
import { emptyDraft, hasDraft, type ChatDraft, type ChatDrafts } from './chat-drafts';
import { departmentName, type ChatAccess } from './directory-data';
import { ChatAttachmentPreview, ChatContactProfile, CreateChatGroup, StartPrivateChat } from './chat-dialogs';
import { ChatHistory, chatFileSize } from './chat-history';
import { ChatGroupDetails } from './chat-group-details';
import { Empty, Modal, Notice, SearchInput, Tabs } from './ui';
import { ConversationContextMenu, type ConversationMenuAction, type ConversationMenuAnchor } from './chat-context-menu';
import { actionableUnread, ConversationNotificationSettings, NotificationThreadIcon, saveNotificationMode,
  type NotificationMode, type NotificationSnapshot } from './notifications';
import { type LiveStatus, useVisiblePolling } from './use-visible-polling';
import type { Message } from './workspace-tools';

type Member = { name: string; department: string };
type Thread = { key: string; kind: 'group' | 'direct' | 'system'; title: string; members: Member[]; imported?: boolean; crossDepartment?: boolean; rosterOnly?: boolean; liveMessages?: boolean;
  contact?: { department: string; job: string; extension: string; online: boolean };
  last: string; lastAt: string | null; pinnedAt?: string; unread: number; mentions: number; canStart: boolean; canReply: boolean };
type ChatMessage = Message & { mentions: string[]; readBy: number; fileName: string; mediaType: string; fileSize: number; replyTo: number | null; replyText: string };
type ChatPage = { rows: ChatMessage[]; more: boolean };
type ChatSnapshot = ChatPage & { readThrough: number; earlierUnread: boolean; visibleAfter: number };

function mergeChatRows(previous: ChatMessage[], incoming: ChatMessage[]) {
  const rows = new Map(previous.map(row => [row.id, row]));
  for (const row of incoming) rows.set(row.id, row);
  return Array.from(rows.values()).sort((left, right) => left.id - right.id);
}

function atChatBottom(area: HTMLElement) {
  return area.scrollHeight - area.scrollTop - area.clientHeight < 72;
}

const filters = [{ id: 'all', text: '全部' }, { id: 'unread', text: '未读' }, { id: 'mentions', text: '@我' }] as const;
type Filter = typeof filters[number]['id'];
const scopes = [
  { id: 'all', text: '全部会话' }, { id: 'direct', text: '私聊' },
  { id: 'groups', text: '群聊' }, { id: 'favorites', text: '收藏' },
] as const;
type Scope = typeof scopes[number]['id'];
const details = [{ id: 'info', text: '会话信息' }, { id: 'records', text: '聊天记录' }, { id: 'files', text: '共享文件' }] as const;
type DetailTab = typeof details[number]['id'];
const days = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric' });
const clocks = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' });
const shortDates = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' });
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
const isImage = (row: ChatMessage) => ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(row.mediaType);
const chatPath = (key: string) => '/chat/' + encodeURIComponent(key);
const detailsOverlay = '(max-width: 1199px)';
const emojiOptions = ['😀', '😊', '👍', '👏', '🙌', '🙏', '💡', '🎉', '✅', '👀', '🤔', '❤️'];

function dateLabel(value: string, showTime = false) {
  const date = new Date(value);
  if (calendar.format(date) === calendar.format(Date.now())) return showTime ? clocks.format(date) : '今天';
  if (calendar.format(date) === calendar.format(Date.now() - 86400000)) return '昨天';
  return (showTime ? shortDates : days).format(date);
}

function loadChatPreference(key: string): string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(items) ? items.filter(item => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function saveChatPreference(key: string, values: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(values));
  } catch {
    // The current view remains usable with browser storage disabled.
  }
}

export default function Messaging({ client, identity, department, target, initialThread, onThreadChange, unreadOnly, initialInfo, inbox, onNotificationChange, drafts, liveStatus, messageRefresh }: {
  client: Client; identity: string; department: string; target?: string; initialThread?: string;
  drafts: ChatDrafts;
  liveStatus: LiveStatus; messageRefresh: number;
  onThreadChange: (key: string) => void;
  unreadOnly: boolean; initialInfo: boolean; inbox?: NotificationSnapshot; onNotificationChange: () => void;
}) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [access, setAccess] = useState<ChatAccess>();
  const [accessError, setAccessError] = useState('');
  const summaryTag = useRef('');
  const [newConversation, setNewConversation] = useState<'private' | 'group'>();
  const newConversationMenu = useRef<HTMLDetailsElement>(null);
  const scopeMenu = useRef<HTMLDetailsElement>(null);
  const [threadKey, setThreadKey] = useState(initialThread ?? (unreadOnly ? '' : 'department'));
  const [mobileConversation, setMobileConversation] = useState(Boolean(initialThread || target));
  const [filter, setFilter] = useState<Filter>(unreadOnly ? 'unread' : 'all');
  const [scope, setScope] = useState<Scope>('all');
  const scopeLabel = scopes.find(item => item.id === scope)?.text;
  const [registeredOpen, setRegisteredOpen] = useState<boolean>();
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [menuError, setMenuError] = useState('');
  const [menu, setMenu] = useState<ConversationMenuAnchor>();
  const [threadDialog, setThreadDialog] = useState<{ key: string; kind: 'contact' | 'group' | 'notifications' }>();
  const [showDetails, setShowDetails] = useState(initialInfo);
  const [refresh, setRefresh] = useState(0);
  const identityKey = JSON.stringify([department, identity]);
  const favoriteKey = 'workbench.chat.favorites.v1.' + identityKey;
  const mutedKey = 'workbench.chat.muted.v1.' + identityKey;
  const [favorites, setFavorites] = useState(() => loadChatPreference(favoriteKey));
  const [legacyMuted, setLegacyMuted] = useState(() => loadChatPreference(mutedKey));
  const allowed = inbox?.threads;
  const modeByThread = new Map(allowed?.map(thread => [thread.key, thread.mode]));
  const reloadThreads = useCallback(() => { setRefresh(value => value + 1); onNotificationChange(); }, [onNotificationChange]);
  const laggingPreferences = useRef(false);
  useEffect(() => {
    if (!allowed || laggingPreferences.current) return;
    const migrate = legacyMuted.filter(key => allowed.some(thread => thread.key === key));
    if (!migrate.length) return;
    laggingPreferences.current = true;
    void Promise.allSettled(migrate.map(key => saveNotificationMode(client, key, 'mute', true))).then(results => {
      laggingPreferences.current = false;
      const copied = migrate.filter((_, index) => results[index].status === 'fulfilled');
      if (!copied.length) return;
      const uncopied = legacyMuted.filter(key => !copied.includes(key));
      saveChatPreference(mutedKey, uncopied);
      setLegacyMuted(uncopied);
      onNotificationChange();
    });
  }, [allowed, client, legacyMuted, mutedKey, onNotificationChange]);

  function modeFor(thread: Thread): NotificationMode {
    return modeByThread.get(thread.key) ?? (legacyMuted.includes(thread.key) ? 'mute' : thread.kind === 'group' ? 'mentions' : 'all');
  }
  const needle = useDeferredValue(search.trim().toLowerCase());
  const active = threads?.find(row => row.key === threadKey);
  const matching = (threads ?? []).filter(thread =>
    (scope === 'all' || (scope === 'direct' && thread.kind === 'direct') || (scope === 'groups' && thread.kind === 'group') ||
      (scope === 'favorites' && favorites.includes(thread.key))) &&
    (!needle || [thread.title, thread.last, ...thread.members.map(member => member.name)].join(' ').toLowerCase().includes(needle)));
  const unread = matching.filter(thread => thread.unread > 0).length;
  const list = matching.filter(thread => filter === 'all' || (filter === 'unread' ? thread.unread > 0 : thread.mentions > 0));
  const registered = list.filter(thread => thread.rosterOnly);
  const showRegistered = registeredOpen ?? Boolean(needle || active?.rosterOnly);
  const pinned = list.filter(thread => !thread.rosterOnly && thread.pinnedAt)
    .sort((a, b) => Date.parse(b.pinnedAt ?? '') - Date.parse(a.pinnedAt ?? ''));
  const recent = list.filter(thread => !thread.rosterOnly && !thread.pinnedAt)
    .sort((a, b) => (b.lastAt ? Date.parse(b.lastAt) : -Infinity) - (a.lastAt ? Date.parse(a.lastAt) : -Infinity));
  const sections = [
    { title: '置顶会话', items: pinned },
    { title: '', items: recent },
    { title: '登记群组', items: registered, collapsible: true },
  ].filter(section => section.items.length > 0);
  const menuThread = list.find(thread => thread.key === menu?.key);
  const dialogThread = threads?.find(thread => thread.key === threadDialog?.key);
  const groups = (threads ?? []).filter(thread => thread.kind === 'group'
    && thread.members.some(member => member.name === active?.title));

  function openThread(key: string) {
    if (key !== threadKey) setShowDetails(Boolean(threads?.find(thread => thread.key === key)?.rosterOnly));
    setThreadKey(key);
    setMobileConversation(true);
    onThreadChange(key);
  }

  function startConversation(kind: 'private' | 'group') {
    const menu = newConversationMenu.current;
    if (menu?.open) {
      menu.querySelector('summary')?.focus();
      menu.open = false;
    }
    setNewConversation(kind);
  }

  function selectNewThread(key: string) {
    setNewConversation(undefined);
    setFilter('all');
    setScope('all');
    setSearch('');
    openThread(key);
    reloadThreads();
  }

  function toggleFavorite(key: string) {
    const next = favorites.includes(key) ? favorites.filter(item => item !== key) : [...favorites, key];
    setFavorites(next);
    saveChatPreference(favoriteKey, next);
  }

  const closeMenu = useCallback((restoreFocus = false) => {
    if (restoreFocus && menu?.trigger.isConnected) menu.trigger.focus({ preventScroll: true });
    setMenu(undefined);
  }, [menu]);

  function openMenu(thread: Thread, trigger: HTMLElement, point?: { x: number; y: number }) {
    const rect = trigger.getBoundingClientRect();
    setMenu({ key: thread.key, trigger, x: point?.x ?? rect.right, y: point?.y ?? rect.bottom });
  }

  async function changePin(thread: Thread) {
    setMenuError('');
    try {
      await client.json(chatPath(thread.key) + '/pin', { ...postJSON({ pinned: !thread.pinnedAt }), method: 'PUT' });
      reloadThreads();
    } catch (cause) {
      setMenuError(errorText(cause));
    }
  }

  async function markThreadRead(thread: Thread) {
    setMenuError('');
    try {
      const path = chatPath(thread.key);
      const page = await client.json<ChatPage>(path);
      const latest = page.rows.at(-1);
      if (latest) await client.json(path + '/read', postJSON({ through: latest.id }));
      reloadThreads();
    } catch (cause) {
      setMenuError(errorText(cause));
    }
  }

  function menuActions(thread: Thread): ConversationMenuAction[] {
    const actions: ConversationMenuAction[] = [];
    if (!thread.rosterOnly) {
      actions.push(
        { label: thread.pinnedAt ? '取消置顶' : '置顶会话', icon: thread.pinnedAt ? <PinOff size={16} /> : <Pin size={16} />,
          run: () => void changePin(thread) },
        { label: favorites.includes(thread.key) ? '取消收藏' : '收藏会话', icon: <Star size={16} />,
          run: () => toggleFavorite(thread.key) },
        { label: '标为已读', icon: <CheckCheck size={16} />, disabled: thread.unread === 0,
          run: () => void markThreadRead(thread) },
      );
      if (thread.kind !== 'system') actions.push({
        label: '会话提醒', icon: <NotificationThreadIcon mode={modeFor(thread)} />,
        run: () => setThreadDialog({ key: thread.key, kind: 'notifications' }),
      });
    }
    if (thread.kind === 'direct') actions.push({
      label: '查看联系人资料', icon: <UsersRound size={16} />, run: () => setThreadDialog({ key: thread.key, kind: 'contact' }),
    });
    if (thread.kind === 'group') actions.push({
      label: thread.key === 'department' ? '查看部门成员' : thread.rosterOnly ? '查看登记群资料' : '群资料与设置',
      icon: <UsersRound size={16} />, run: () => setThreadDialog({ key: thread.key, kind: 'group' }),
    });
    return actions;
  }

  useEffect(() => {
    function closeOutsideMenu(event: PointerEvent) {
      for (const menu of [newConversationMenu.current, scopeMenu.current]) {
        if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
      }
    }
    document.addEventListener('pointerdown', closeOutsideMenu);
    return () => document.removeEventListener('pointerdown', closeOutsideMenu);
  }, []);

  const loadThreads = useCallback(async (signal: AbortSignal) => {
    try {
      const result = await client.revalidate<Thread[]>('/chat', summaryTag.current, signal);
      if (signal.aborted) return;
      if (result) {
        summaryTag.current = result.etag;
        setThreads(result.data);
      }
      setError('');
    } catch (cause) {
      if (!signal.aborted) setError(errorText(cause));
    }
  }, [client]);
  const loadAccess = useCallback(async (signal: AbortSignal) => {
    try {
      const permissions = await client.json<ChatAccess>('/chat/access', { signal });
      if (!signal.aborted) { setAccess(permissions); setAccessError(''); }
    } catch (cause) {
      if (!signal.aborted) setAccessError(errorText(cause));
    }
  }, [client]);
  useVisiblePolling(loadThreads, liveStatus === 'live' ? 12000 : 3000, { refresh: refresh + messageRefresh });
  useVisiblePolling(loadAccess, 20000);

  return <section className={'surface chat-workspace' + (showDetails ? '' : ' chat-wide') +
    (mobileConversation && active ? ' mobile-conversation' : '')} aria-label="即时通讯工作区">
    <aside className="chat-list" aria-label="会话导航">
      <header className="chat-list-header">
        <h2 className="sr-only">会话列表</h2>
        <div className="chat-list-actions" role="group" aria-label="开始会话">
          <button className="button primary new-chat" onClick={() => startConversation('private')}><SquarePen size={16} />新建会话</button>
          <details className="new-chat-menu" ref={newConversationMenu} onBlur={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={event => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}>
            <summary className="button primary" aria-label="新建会话选项" title="新建会话选项"><ChevronDown size={17} /></summary>
            <div className="new-chat-options">
              <button type="button" onClick={() => startConversation('private')}><SquarePen size={16} />发起私聊</button>
              <button type="button" disabled={!access?.createGroup} onClick={() => startConversation('group')}>
                <UsersRound size={16} />创建群聊
              </button>
              {!access?.createGroup && <small>{access ? '请联系通信管理员开通建群权限' : '正在确认建群权限…'}</small>}
            </div>
          </details>
        </div>
      </header>
      <div className="chat-search"><SearchInput label="搜索会话、联系人或群组" value={search} onChange={value => {
        setSearch(value); setRegisteredOpen(undefined);
      }}
        placeholder="搜索会话、联系人、群组" /></div>
      <div className="chat-filters">
        <Tabs items={filters.map(item => item.id === 'unread' && unread > 0
          ? { ...item, text: <>未读 <span className="unread-badge" aria-label={unread + ' 个未读会话'}>{Math.min(unread, 99)}{unread > 99 ? '+' : ''}</span></> }
          : item)} value={filter} onChange={setFilter} label="会话筛选" />
        <details className="chat-scope-menu" ref={scopeMenu} onBlur={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }} onKeyDown={event => {
          if (event.key !== 'Escape' || !event.currentTarget.open) return;
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus();
        }}>
          <summary className="button" data-filtered={scope !== 'all'}
            aria-label={scope === 'all' ? '筛选会话' : '筛选会话，当前为' + scopeLabel}>
            <ListFilter size={14} aria-hidden="true" />{scope === 'all' ? '筛选' : scopeLabel}
          </summary>
          <div className="chat-scope-options" aria-label="会话范围">
            {scopes.map(item => <button key={item.id} type="button" aria-pressed={scope === item.id} onClick={() => {
              setScope(item.id);
              const menu = scopeMenu.current;
              if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); }
            }}>{item.text}{scope === item.id && <Check size={14} aria-hidden="true" />}</button>)}
          </div>
        </details>
      </div>
      {(error || accessError || menuError) && <div className="pane-inset"><Notice>{menuError || error || accessError}</Notice></div>}
      {!threads && !error && <Empty loading>正在读取会话…</Empty>}
      {threads && !list.length && <Empty>{needle ? '没有找到匹配的会话' : scope === 'favorites' && filter === 'all'
        ? '可从会话菜单添加收藏' : '暂无符合条件的会话'}</Empty>}
      <ul className="conversation-list" aria-label="会话列表">
        {sections.map(section => <Fragment key={section.title}>
          {section.collapsible ? <li className="conversation-section">
            <button type="button" className="registered-groups-toggle" aria-expanded={showRegistered}
              onClick={() => setRegisteredOpen(!showRegistered)}>
              {showRegistered ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
              {section.title}<small>{section.items.length}</small>
            </button>
          </li> : section.title && <li className="conversation-section">{section.title}</li>}
          {(!section.collapsible || showRegistered) && section.items.map(thread => {
            const mode = modeFor(thread);
            const reminders = actionableUnread(thread, mode);
            return <li key={thread.key} className="conversation-row" onContextMenu={event => {
              if (event.defaultPrevented) return;
              const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.conversation-open');
              if (!trigger) return;
              event.preventDefault();
              openMenu(thread, trigger, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined);
            }}><button type="button" className={'conversation-open' + (reminders > 0 ? ' conversation-unread' : '')}
              aria-current={thread.key === active?.key ? 'true' : undefined}
              aria-keyshortcuts="Shift+F10"
              onKeyDown={event => {
                if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                event.preventDefault();
                openMenu(thread, event.currentTarget);
              }}
              onClick={() => openThread(thread.key)}>
              <ThreadIcon thread={thread} />
              <span className="conversation-copy">
                <span className="conversation-line">
                  <strong title={thread.title}>{thread.title}</strong>
                  {thread.lastAt ? <time dateTime={thread.lastAt}>{dateLabel(thread.lastAt, true)}</time> : <span className="conversation-no-time" />}
                </span>
                <span className="conversation-line">
                  {thread.rosterOnly ? <small>{thread.members.length} 位登记成员</small> :
                    thread.kind === 'system' || (!thread.canStart && !thread.canReply)
                      ? <small>{thread.last || '暂无消息'}</small>
                      : <DraftPreview drafts={drafts} path={chatPath(thread.key)} last={thread.last} />}
                  <span className="conversation-markers">
                    {thread.pinnedAt && <Pin size={13} aria-label="已置顶" />}
                    {favorites.includes(thread.key) && <Star size={12} className="favorite-mark" aria-hidden="true" />}
                    {thread.mentions > 0 && <span className="conversation-mention" data-muted={mode === 'mute'}>@我</span>}
                    {thread.unread > 0 && (!reminders
                      ? <span className="muted-unread" aria-label={thread.unread + ' 条静默未读'} />
                      : <span className="unread-badge" aria-label={reminders + ' 条提醒'}>{reminders > 99 ? '99+' : reminders}</span>)}
                  </span>
                </span>
              </span>
            </button>
            <button type="button" className="icon-button conversation-options" aria-label={'会话操作 ' + thread.title}
              aria-haspopup="menu" aria-expanded={menu?.key === thread.key}
              onClick={event => { if (menu?.key === thread.key) closeMenu(true); else openMenu(thread, event.currentTarget); }}>
              <MoreHorizontal size={17} aria-hidden="true" />
            </button>
          </li>;
          })}
        </Fragment>)}
      </ul>
    </aside>
    {active ? <Conversation key={active.key} client={client} thread={active} identity={identity} department={department}
      target={active.key === (initialThread ?? 'department') ? target : undefined} showDetails={showDetails} setDetails={setShowDetails}
      refresh={reloadThreads} favorite={favorites.includes(active.key)} toggleFavorite={() => toggleFavorite(active.key)}
      notificationMode={modeFor(active)} onNotificationChange={onNotificationChange}
      mobileConversation={mobileConversation} backToThreads={() => { setShowDetails(false); setMobileConversation(false); }}
      groups={groups} openThread={openThread} openPrivateChat={selectNewThread} access={access} drafts={drafts} liveStatus={liveStatus} messageRefresh={messageRefresh} /> : <div className="chat-content">
      <Empty loading={!threads && !error}>{!threads && !error ? '正在读取会话…' : '请从左侧选择会话'}</Empty>
    </div>}
    {menu && menuThread && <ConversationContextMenu title={menuThread.title} anchor={menu}
      actions={menuActions(menuThread)} close={closeMenu} />}
    {dialogThread && threadDialog?.kind === 'notifications' && <ConversationNotificationSettings client={client}
      title={dialogThread.title} thread={dialogThread.key} mode={modeFor(dialogThread)} changed={onNotificationChange}
      close={() => setThreadDialog(undefined)} />}
    {dialogThread && threadDialog?.kind === 'contact' && <ChatContactProfile client={client} sender={dialogThread.title}
      close={() => setThreadDialog(undefined)} open={key => { setThreadDialog(undefined); selectNewThread(key); }} />}
    {dialogThread && threadDialog?.kind === 'group' && <Modal title={dialogThread.title} close={() => setThreadDialog(undefined)}>
      <div className="chat-context conversation-group-dialog">
        {dialogThread.key === 'department' ? <section className="chat-context-section">
          <h3>部门成员（{dialogThread.members.length}）</h3>
          <ul className="chat-people">{dialogThread.members.map(member => <li key={member.name}>
            <span className="chat-person-name">{member.name}</span><small className="chat-member-detail">{departmentName(member.department)}</small>
          </li>)}</ul>
        </section> : <ChatGroupDetails client={client} path={chatPath(dialogThread.key)} refreshThreads={reloadThreads} />}
      </div>
    </Modal>}
    {newConversation === 'private' && <StartPrivateChat client={client} close={() => setNewConversation(undefined)} open={selectNewThread} />}
    {newConversation === 'group' && <CreateChatGroup client={client} crossDepartment={Boolean(access?.crossDepartment)} close={() => setNewConversation(undefined)} created={selectNewThread} />}
  </section>;
}

function DraftPreview({ drafts, path, last }: { drafts: ChatDrafts; path: string; last: string }) {
  const preview = useSyncExternalStore(drafts.subscribe, () => {
    const draft = drafts.snapshot().get(path) ?? emptyDraft;
    if (!hasDraft(draft)) return '';
    return draft.text.trim() || draft.file?.name || draft.reply?.body || draft.mentions.map(name => '@' + name).join(' ') || '待发送的回复';
  });
  return <small>{preview ? <><span className="chat-draft-label">[草稿] </span>{preview}</> : last || '暂无消息'}</small>;
}

function ThreadIcon({ thread, size = 18 }: { thread: Thread; size?: number }) {
  const initials = Array.from(thread.title.replace(/[^\p{L}\p{N}]/gu, ''));
  const tone = thread.kind === 'group' ? Array.from(thread.key).reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 6, 0) : undefined;
  return <span className={'channel-icon thread-' + thread.kind} data-tone={tone} aria-hidden="true">
    {thread.kind === 'system' ? <Bell size={size} /> : thread.kind === 'direct' ? initials.slice(-2).join('') || <UsersRound size={size} />
      : initials.slice(0, 2).join('') || <UsersRound size={size} />}
    {thread.contact?.online && <i />}
  </span>;
}

function Conversation({ client, thread, identity, department, target, showDetails, setDetails, refresh,
  favorite, toggleFavorite, notificationMode, onNotificationChange, mobileConversation, backToThreads, groups, openThread, openPrivateChat, access, drafts, liveStatus, messageRefresh }: {
  client: Client; thread: Thread; identity: string; department: string; target?: string;
  showDetails: boolean; setDetails: (visible: boolean) => void; refresh: () => void;
  favorite: boolean; toggleFavorite: () => void; groups: Thread[]; openThread: (key: string) => void;
  openPrivateChat: (key: string) => void;
  notificationMode: NotificationMode; onNotificationChange: () => void; mobileConversation: boolean; backToThreads: () => void;
  access?: ChatAccess; drafts: ChatDrafts;
  liveStatus: LiveStatus; messageRefresh: number;
}) {
  const [page, setPage] = useState<ChatPage | null>(null);
  const [showNotificationSettings, setShowNotificationSettings] = useState(false);
  const [profileSender, setProfileSender] = useState<string>();
  const [older, setOlder] = useState<ChatMessage[]>([]);
  const [detailTab, setDetailTab] = useState<DetailTab>('info');
  const [historyWindow, setHistoryWindow] = useState<ChatPage | null>(null);
  const [jumpError, setJumpError] = useState('');
  const [searchFocus, setSearchFocus] = useState(0);
  const [selected, setSelected] = useState(target);
  const [error, setError] = useState('');
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyMore, setHistoryMore] = useState<boolean | undefined>(undefined);
  const [pendingLatest, setPendingLatest] = useState(false);
  const scroller = useRef<HTMLOListElement>(null);
  const pageTag = useRef('');
  const synchronized = useRef<{ through: number; visibleAfter: number } | null>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const detailsTrigger = useRef<HTMLElement | null>(null);
  const resizeAnchor = useRef<{ row: HTMLElement; offset: number }>(undefined);
  const more = useRef<HTMLDetailsElement>(null);
  const atBottom = useRef(true);
  const through = useRef(0);
  const priorLast = useRef(0);
  const earlierOffset = useRef<{ height: number; position: number } | undefined>(undefined);
  const pendingAnchor = useRef(target);
  const navigation = useRef<AbortController | null>(null);
  const path = chatPath(thread.key);
  const latest = page?.rows ?? [];
  const firstLatest = latest[0]?.id ?? Infinity;
  const shown = historyWindow?.rows ?? [...older.filter(row => row.id < firstLatest), ...latest];
  const currentID = page?.rows.at(-1)?.id ?? 0;
  const outgoing = thread.kind !== 'system' && !thread.rosterOnly;
  const readPeerCount = thread.members.filter(member => member.name !== identity).length;
  const contact = thread.contact;
  const showSenderProfiles = thread.kind === 'group' && !thread.rosterOnly;
  const peerDepartment = contact ? departmentName(contact.department) : department;
  const subtitle = thread.kind === 'system' ? '来自工作台 · 只读'
    : thread.kind === 'group' ? (thread.key === 'department' ? department : '群聊') + ' · ' + thread.members.length + ' 位成员'
      : contact ? (contact.online ? '在线' : '离线') + ' · ' + peerDepartment : peerDepartment;
  const loadMessages = useCallback(async (signal: AbortSignal) => {
    try {
      const update = await client.revalidate<ChatSnapshot>(path, pageTag.current, signal);
      if (signal.aborted) return;
      setError('');
      if (!update) return;
      const result = update.data;
      const previousSync = synchronized.current;
      const newVisibility = previousSync !== null && previousSync.visibleAfter !== result.visibleAfter;
      const initial = !previousSync || newVisibility;
      const cursor = initial ? Math.max(result.readThrough, result.visibleAfter) : previousSync.through;
      const last = result.rows.at(-1)?.id ?? result.visibleAfter;
      const first = result.rows[0]?.id ?? last;
      const catchUp = last > cursor && first > cursor && (initial ? result.earlierUnread : result.more);
      let rows = result.rows;
      let more = result.more;
      if (catchUp) {
        const missing: ChatMessage[] = [];
        let after = cursor;
        while (after < last) {
          const batch = await client.json<ChatPage>(path + '?after=' + after + '&until=' + last, { signal });
          if (signal.aborted) return;
          const end = batch.rows.at(-1)?.id;
          if (end === undefined || end <= after || (end < last && !batch.more)) {
            throw new Error('正在补齐消息，请稍后重试。');
          }
          missing.push(...batch.rows);
          after = end;
        }
        rows = mergeChatRows(missing, result.rows);
        more = cursor > result.visibleAfter;
      }
      if (newVisibility) {
        navigation.current?.abort();
        setHistoryWindow(null);
        setOlder([]);
        setHistoryBusy(false);
        setHistoryMore(undefined);
        setSelected(undefined);
        pendingAnchor.current = undefined;
        earlierOffset.current = undefined;
        through.current = 0;
      }
      pageTag.current = update.etag;
      synchronized.current = { through: last, visibleAfter: result.visibleAfter };
      setPage(previous => {
        if (!previous || newVisibility) return { rows, more };
        return { rows: mergeChatRows(previous.rows, rows), more: initial ? more : previous.more };
      });
    } catch (cause) {
      if (!signal.aborted) setError(errorText(cause));
    }
  }, [client, path]);
  useVisiblePolling(loadMessages, thread.liveMessages && liveStatus === 'live' ? 12000 : 2200, {
    enabled: !thread.rosterOnly, refresh: messageRefresh,
  });

  const focusMessage = useCallback((id: string) => {
    const area = scroller.current;
    const row = document.getElementById('message-' + id);
    if (!area || !row || !area.contains(row)) return false;
    area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top - 12;
    row.focus({ preventScroll: true });
    return true;
  }, []);

  useLayoutEffect(() => {
    const area = scroller.current;
    if (!area || (!page && !historyWindow)) return;
    if (earlierOffset.current) {
      const position = earlierOffset.current;
      area.scrollTop = position.position + area.scrollHeight - position.height;
      earlierOffset.current = undefined;
    } else if (pendingAnchor.current && focusMessage(pendingAnchor.current)) {
      pendingAnchor.current = undefined;
    } else if (!historyWindow && atBottom.current) {
      area.scrollTop = area.scrollHeight;
    } else if (!historyWindow && priorLast.current !== currentID) {
      setPendingLatest(true);
    }
    if (!historyWindow) priorLast.current = currentID;
  }, [page, older, historyWindow, currentID, focusMessage]);

  useLayoutEffect(() => {
    const anchor = resizeAnchor.current;
    resizeAnchor.current = undefined;
    const area = scroller.current;
    if (anchor && area?.contains(anchor.row)) {
      area.scrollTop += anchor.row.getBoundingClientRect().top - area.getBoundingClientRect().top - anchor.offset;
    }
  }, [showDetails]);

  const viewingHistory = historyWindow !== null;
  useLayoutEffect(() => {
    const area = scroller.current;
    if (!area || viewingHistory) return;
    const resize = new ResizeObserver(() => {
      if (atBottom.current && !pendingAnchor.current && !earlierOffset.current) area.scrollTop = area.scrollHeight;
    });
    resize.observe(area);
    return () => resize.disconnect();
  }, [viewingHistory]);

  useEffect(() => () => navigation.current?.abort(), []);

  const markRead = useCallback(() => {
    const readID = Math.min(currentID, synchronized.current?.through ?? 0);
    const area = scroller.current;
    if (historyWindow || document.hidden || !area?.getClientRects().length || !atBottom.current ||
      !atChatBottom(area) || readID <= through.current) return;
    through.current = readID;
    void client.json(path + '/read', postJSON({ through: readID })).then(refresh).catch(() => {
      if (through.current === readID) through.current = 0;
    });
  }, [client, currentID, historyWindow, path, refresh]);

  useEffect(() => markRead(), [markRead, page, mobileConversation]);

  useLayoutEffect(() => {
    const area = scroller.current;
    if (mobileConversation && atBottom.current && area) area.scrollTop = area.scrollHeight;
  }, [mobileConversation]);

  useEffect(() => {
    document.addEventListener('visibilitychange', markRead);
    return () => document.removeEventListener('visibilitychange', markRead);
  }, [markRead]);

  async function loadOlder() {
    const earliest = shown[0]?.id;
    if (!earliest || historyBusy) return;
    navigation.current?.abort();
    const request = new AbortController();
    navigation.current = request;
    setHistoryBusy(true);
    setJumpError('');
    try {
      const result = await client.json<ChatPage>(path + '?before=' + earliest, { signal: request.signal });
      if (request.signal.aborted) return;
      const area = scroller.current;
      if (area) earlierOffset.current = { height: area.scrollHeight, position: area.scrollTop };
      if (historyWindow) setHistoryWindow({ rows: [...result.rows, ...historyWindow.rows], more: result.more });
      else {
        setOlder(previous => [...result.rows, ...previous]);
        setHistoryMore(result.more);
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(errorText(cause));
    } finally {
      if (!request.signal.aborted) setHistoryBusy(false);
    }
  }

  const jump = useCallback(async (id: number) => {
    navigation.current?.abort();
    setHistoryBusy(false);
    setJumpError('');
    earlierOffset.current = undefined;
    const key = String(id);
    if (!focusMessage(key)) {
      const request = new AbortController();
      navigation.current = request;
      try {
        const result = await client.json<ChatPage>(path + '/context?message=' + id, { signal: request.signal });
        if (request.signal.aborted) return;
        pendingAnchor.current = key;
        setHistoryWindow(result);
        setPendingLatest(false);
      } catch (cause) {
        if (!request.signal.aborted) setJumpError(errorText(cause));
        return;
      }
    }
    setSelected(key);
    if (window.matchMedia(detailsOverlay).matches) setDetails(false);
  }, [client, focusMessage, path, setDetails]);

  useEffect(() => {
    if (target && /^[1-9][0-9]*$/.test(target)) void jump(Number(target));
  }, [jump, target]);

  function rememberMessagePosition() {
    const area = scroller.current;
    if (!area || (!historyWindow && atBottom.current)) return;
    const edge = area.getBoundingClientRect().top;
    for (const row of area.querySelectorAll<HTMLElement>('.chat-item')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom > edge) {
        resizeAnchor.current = { row, offset: rect.top - edge };
        break;
      }
    }
  }

  function openDetails(tab: DetailTab, trigger: HTMLElement | null) {
    if (!showDetails) rememberMessagePosition();
    detailsTrigger.current = trigger;
    setDetailTab(tab);
    setDetails(true);
  }

  function closeDetails(trigger?: HTMLElement) {
    rememberMessagePosition();
    setDetails(false);
    const previous = trigger ?? detailsTrigger.current;
    (previous?.isConnected ? previous : detailsButton.current)?.focus({ preventScroll: true });
  }

  function toggleInfo(trigger: HTMLElement) {
    if (showDetails && detailTab === 'info') closeDetails(trigger);
    else openDetails('info', trigger);
  }

  function closeMore() {
    const menu = more.current;
    if (!menu) return null;
    menu.open = false;
    const trigger = menu.querySelector('summary');
    trigger?.focus();
    return trigger;
  }

  function returnToLatest() {
    navigation.current?.abort();
    setHistoryBusy(false);
    setJumpError('');
    earlierOffset.current = undefined;
    pendingAnchor.current = undefined;
    setSelected(undefined);
    atBottom.current = true;
    setPendingLatest(false);
    if (historyWindow) {
      priorLast.current = -1;
      setHistoryWindow(null);
    } else {
      const area = scroller.current;
      if (area) area.scrollTop = area.scrollHeight;
      markRead();
    }
  }

  return <>
    <div className="chat-content">
      <header className="section-header chat-header">
        <button type="button" className="icon-button chat-back" aria-label="返回会话列表" onClick={backToThreads}><ArrowLeft size={19} /></button>
        <ThreadIcon thread={thread} size={19} /><div className="chat-heading"><h2>
          <button type="button" className="chat-heading-trigger" title={thread.title + ' · 查看会话信息'} onClick={event => toggleInfo(event.currentTarget)}
            aria-expanded={showDetails && detailTab === 'info'}
            aria-controls={showDetails ? 'conversation-details' : undefined}>{thread.title}</button>
        </h2>
          <small>{subtitle}{thread.liveMessages && <span role="status">{liveStatus === 'connecting' ? ' · 实时连接中' : liveStatus === 'polling' ? ' · 定时同步' : ''}</span>}</small>
        </div>
        <div className="detail-actions push-end chat-header-actions">
          {!thread.rosterOnly && <button className="icon-button" aria-label="搜索聊天记录" title="搜索聊天记录"
            onClick={event => { openDetails('records', event.currentTarget); setSearchFocus(value => value + 1); }}><Search size={17} /></button>}
          <button ref={detailsButton} className="icon-button" aria-expanded={showDetails && detailTab === 'info'} aria-label="会话信息栏"
            aria-controls={showDetails ? 'conversation-details' : undefined} title="会话信息"
            onClick={event => toggleInfo(event.currentTarget)}><UsersRound size={18} /></button>
          {!thread.rosterOnly && <details ref={more} className="chat-more" onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
          }} onKeyDown={event => {
            if (event.key === 'Escape') {
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}>
            <summary className="icon-button" aria-label="会话更多操作" title="会话更多操作"><MoreHorizontal size={20} /></summary>
            <div className="chat-more-menu">
              <button type="button" onClick={() => { toggleFavorite(); closeMore(); }}>
                <Star size={16} className={favorite ? 'favorite-mark' : undefined} />{favorite ? '取消收藏会话' : '收藏会话'}
              </button>
              <button type="button" onClick={() => openDetails('files', closeMore())}>
                <Folder size={16} />查看共享文件
              </button>
              {outgoing && <button type="button" onClick={() => {
                closeMore();
                setShowNotificationSettings(true);
              }}><NotificationThreadIcon mode={notificationMode} />会话提醒</button>}
            </div>
          </details>}
        </div>
      </header>
      {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
      {historyWindow && <div className="chat-history-location">
        <span>正在查看历史消息</span><button className="text-button" onClick={returnToLatest}><ArrowDown size={14} />回到最新消息</button>
      </div>}
      <ol className="chat-messages" ref={scroller} aria-label="聊天消息" aria-live="polite" tabIndex={0}
        data-notification-thread={!historyWindow && !pendingAnchor.current && page && !thread.rosterOnly ? thread.key : undefined} onScroll={event => {
        atBottom.current = atChatBottom(event.currentTarget);
        if (atBottom.current) { setPendingLatest(false); markRead(); }
      }}>
        {(historyWindow ? historyWindow.more : historyMore ?? page?.more) && <li className="chat-history"><button className="text-button" onClick={() => void loadOlder()} disabled={historyBusy}>
          {historyBusy ? '正在读取…' : '加载更早消息'}
        </button></li>}
        {thread.rosterOnly && !showDetails && <li className="chat-roster-entry">
          <button className="button" onClick={event => openDetails('info', event.currentTarget)}><UsersRound size={16} />查看群成员</button>
        </li>}
        {!thread.rosterOnly && !page && !historyWindow && !error && <li><Empty loading>正在读取消息…</Empty></li>}
        {(page || historyWindow) && shown.length === 0 && <li><Empty>暂无消息</Empty></li>}
        {shown.map((row, i) => {
          const previous = shown[i - 1];
          const sameDay = previous && calendar.format(new Date(previous.createdAt)) === calendar.format(new Date(row.createdAt));
          const grouped = Boolean(sameDay && previous.sender === row.sender && !row.replyTo &&
            Date.parse(row.createdAt) - Date.parse(previous.createdAt) <= 5 * 60 * 1000);
          return <MessageRow key={row.id} client={client} path={path} row={row} own={row.sender === identity}
            access={access} grouped={grouped}
            onProfile={showSenderProfiles && row.sender !== '工作台' ? () => setProfileSender(row.sender) : undefined}
            date={sameDay ? undefined : dateLabel(row.createdAt)} selected={selected === String(row.id)} peers={readPeerCount}
            onReply={outgoing && thread.canReply && row.sender !== identity ? () => drafts.update(path, current => current.sending ? current : {
              ...current, reply: { id: row.id, sender: row.sender, body: row.body, fileName: row.fileName }, error: undefined,
            }) : undefined} />;
        })}
      </ol>
      {!historyWindow && pendingLatest && <button className="button jump-latest" onClick={returnToLatest}>
        <ArrowDown size={15} />查看最新消息
      </button>}
      {outgoing && (thread.canStart || thread.canReply) ? <Composer client={client} path={path} members={thread.members.filter(member => member.name !== identity)}
        drafts={drafts} canStart={thread.canStart} canReply={thread.canReply}
        sent={row => {
          returnToLatest();
          setPage(previous => {
            if (previous?.rows.some(saved => saved.id === row.id)) return previous;
            return { rows: mergeChatRows(previous?.rows ?? [], [row]), more: previous?.more ?? false };
          });
          refresh();
        }} /> : <div className="chat-readonly"><Bell size={15} />{thread.kind === 'system' ? '系统通知为只读' : thread.rosterOnly ? '已启用的群成员可从自己的会话列表发消息' : '当前通信规则禁止发送和回复'}</div>}
    </div>
    {showNotificationSettings && <ConversationNotificationSettings client={client} title={thread.title}
      thread={thread.key} mode={notificationMode} changed={onNotificationChange} close={() => setShowNotificationSettings(false)} />}
    {profileSender && <ChatContactProfile client={client} sender={profileSender} close={() => setProfileSender(undefined)}
      open={openPrivateChat} />}
    {showDetails && <aside id="conversation-details" className="chat-info" aria-label="会话详情">
      <header className="section-header"><Tabs items={thread.rosterOnly ? details.slice(0, 1) : details} value={detailTab} onChange={setDetailTab}
        label="会话详情视图" /><button className="icon-button push-end" aria-label="关闭会话信息" title="收起会话信息" onClick={() => closeDetails()}><X size={16} /></button></header>
      {detailTab === 'info' ? <div className="chat-context">
        <div className="chat-profile"><ThreadIcon thread={thread} size={21} /><div><h3>{thread.title}</h3>
          <p className="muted">{contact ? [peerDepartment, contact.job].filter(Boolean).join(' · ') : subtitle}</p></div></div>
        {contact && <dl className="contact-facts">
          <div><dt>在线状态</dt><dd><span className={'presence-dot' + (contact.online ? ' online' : '')} />{contact.online ? '在线' : '离线'}</dd></div>
          {contact.extension && <div><dt>联系方式</dt><dd>分机 {contact.extension}</dd></div>}
        </dl>}
        {thread.kind === 'group' && thread.key !== 'department' && <ChatGroupDetails client={client} path={path} refreshThreads={refresh} />}
        {thread.key === 'department' && <section className="chat-context-section">
          <h3>会话成员（{thread.members.length}）</h3><ul className="chat-people">
          {thread.members.map(member => <li key={member.name}><span className="avatar message-avatar" aria-hidden="true">{member.name.slice(-2)}</span>
            <span className="chat-person-name" title={member.name}>{member.name}</span>
            {(thread.imported || member.name === identity) && <small className="chat-member-detail">
              {thread.imported ? departmentName(member.department) : '自己'}
            </small>}</li>)}
        </ul></section>}
        {groups.length > 0 && <section className="chat-context-section"><h3>共同群组（{groups.length}）</h3><ul className="chat-records">
          {groups.map(group => <li key={group.key}><button onClick={() => openThread(group.key)}>
            <span className="chat-entry-icon"><UsersRound size={16} /></span>
            <span className="chat-entry-copy"><strong title={group.title}>{group.title}</strong></span><ChevronRight size={14} /></button></li>)}
        </ul></section>}
      </div> : <ChatHistory key={detailTab} client={client} path={path} identity={identity} view={detailTab}
        focusSearch={detailTab === 'records' ? searchFocus : 0} activeId={selected} jump={id => void jump(id)} jumpError={jumpError} />}
    </aside>}
  </>;
}

function inlineMentions(body: string, names: string[]) {
  const unique = [...new Set(names)];
  if (!body || unique.length === 0) return { content: body, badges: unique };
  const alternatives = [...unique].sort((a, b) => b.length - a.length)
    .map(name => name.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&')).join('|');
  const token = new RegExp('@(' + alternatives + ')(?![\\p{L}\\p{N}_])', 'gu');
  const found = new Set<string>();
  const content = [];
  let end = 0;
  for (const match of body.matchAll(token)) {
    content.push(body.slice(end, match.index), <span className="chat-inline-mention" key={match.index}>{match[0]}</span>);
    found.add(match[1]);
    end = match.index + match[0].length;
  }
  content.push(body.slice(end));
  return { content, badges: unique.filter(name => !found.has(name)) };
}

function MessageRow({ row, own, date, client, path, selected, peers, onReply, onProfile, access, grouped }: {
  row: ChatMessage; own: boolean; date?: string; client: Client; path: string; selected: boolean; peers: number;
  onReply?: () => void; onProfile?: () => void; access?: ChatAccess; grouped: boolean;
}) {
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const route = path + '/attachments/' + row.id;
  const canPreview = access?.preview && (isImage(row) || row.mediaType === 'application/pdf');
  const previewLabel = isImage(row) ? '预览图片' : '在线预览 PDF';
  const previewOnly = canPreview && !access.download;
  const fileClass = row.mediaType === 'application/pdf' ? ' attachment-pdf' :
    /\.(xlsx?|csv|ods)$/i.test(row.fileName) ? ' attachment-spreadsheet' : '';
  const mentions = inlineMentions(row.body, row.mentions);
  const classes = ['chat-item', grouped && 'grouped', selected && 'highlighted'].filter(Boolean).join(' ');
  return <li id={'message-' + row.id} className={classes} tabIndex={-1}>
    {date && <div className="chat-date"><span>{date}</span></div>}
    <div className={'chat-message' + (own ? ' own' : '')}>
      {!grouped && !own && (onProfile ? <button type="button" className="avatar message-avatar" aria-haspopup="dialog"
        aria-label={'查看' + row.sender + '的资料'} title={'查看' + row.sender + '的资料'} onClick={onProfile}>
        {Array.from(row.sender)[0]}
      </button> : <span className="avatar message-avatar" aria-hidden="true">{Array.from(row.sender)[0]}</span>)}
      <div className="message-body">
        <div className={grouped && !own ? 'sr-only' : 'message-meta'}>
          <strong className={own ? 'sr-only' : undefined}>{own ? '我' : row.sender}</strong>
          <time dateTime={row.createdAt}>{clocks.format(new Date(row.createdAt))}</time>
          {own && <span className="read-receipt" title={row.readBy > 0 ? (peers <= 1 ? '已读' : row.readBy + ' 人已读') : '已发送'}>
            {row.readBy > 0 ? <CheckCheck size={16} /> : <Check size={16} />}
            <span className="sr-only">{row.readBy > 0 ? (peers <= 1 ? '已读' : row.readBy + ' 人已读') : '已发送'}</span>
          </span>}
        </div>
        {row.replyTo && <div className="chat-quoted">{row.replyText}</div>}
        {row.body && <p title={grouped ? clocks.format(new Date(row.createdAt)) : undefined}>{mentions.content}</p>}
        {mentions.badges.length > 0 && <div className="message-mentions">{mentions.badges.map(name => <span key={name} className="pill blue">@{name}</span>)}</div>}
        {row.fileName && <div className="message-attachment">
          <span className={'result-icon' + fileClass} aria-hidden="true">{isImage(row) ? <ImagePlus size={18} /> :
            fileClass === ' attachment-spreadsheet' ? <span className="spreadsheet-mark">X</span> : <FileText size={18} />}</span>
          <div><strong title={row.fileName}>{row.fileName}</strong><small>
            {chatFileSize(row.fileSize)}{previewOnly ? ' · 仅可预览' : !canPreview && !access?.download ? ' · 无可用操作' : ''}
          </small></div>
          {canPreview && <button className="icon-button" aria-label={previewLabel} title={previewLabel}
            onClick={() => setPreview(true)}><Eye size={17} /></button>}
          {access?.download && <button className="icon-button" aria-label="下载聊天附件" title="下载聊天附件"
            onClick={() => {
              setError('');
              void client.download(route, row.fileName).catch(cause => setError(errorText(cause)));
            }}><Download size={17} /></button>}
        </div>}
        {preview && canPreview && <ChatAttachmentPreview key={String(access.watermark)} client={client}
          route={route} name={row.fileName} close={() => setPreview(false)} />}
        {error && <Notice>{error}</Notice>}
        {onReply && <button className="text-button chat-reply" onClick={onReply}><Reply size={13} />回复</button>}
      </div>
    </div>
  </li>;
}

function Composer({ client, path, members, sent, drafts, canStart, canReply }: {
  client: Client; path: string; members: Member[]; sent: (row: ChatMessage) => void;
  drafts: ChatDrafts; canStart: boolean; canReply: boolean;
}) {
  const { text: draft, file, mentions, reply, sending: busy, error } = useSyncExternalStore(drafts.subscribe,
    () => drafts.snapshot().get(path) ?? emptyDraft);
  const [picker, setPicker] = useState<'emoji' | 'mentions'>();
  const [expanded, setExpanded] = useState(false);
  const [modifiedEnter, setModifiedEnter] = useState(false);
  const attachment = useRef<HTMLInputElement>(null);
  const image = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const allowed = reply ? canReply : canStart;

  useEffect(() => { if (reply) textarea.current?.focus(); }, [reply]);

  function edit(change: (current: ChatDraft) => Partial<ChatDraft>) {
    drafts.update(path, current => current.sending ? current : { ...current, ...change(current) });
  }

  function choose(value?: File) {
    if (!value) return;
    if (!value.size || value.size > 5 * 1024 * 1024) {
      edit(() => ({ error: '附件须为非空文件，大小不超过 5 MB。' }));
      return;
    }
    edit(() => ({ file: value, error: undefined }));
  }

  async function pasteImage() {
    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const type = item.types.find(value => ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(value));
        if (!type) continue;
        const image = await item.getType(type);
        choose(new File([image], '剪贴板图片.' + type.split('/')[1], { type }));
        return;
      }
      edit(() => ({ error: '剪贴板中没有图片。' }));
    } catch {
      edit(() => ({ error: '请在消息输入框中粘贴图片。' }));
      textarea.current?.focus();
    }
  }

  function insertText(text: string) {
    const field = textarea.current;
    if (!field) return;
    if (field.value.length - (field.selectionEnd - field.selectionStart) + text.length > field.maxLength) {
      edit(() => ({ error: '消息最多 1000 字符。' }));
      return;
    }
    field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
    edit(() => ({ text: field.value, error: undefined }));
    setPicker(undefined);
    field.focus();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const current = drafts.snapshot().get(path) ?? emptyDraft;
    const { file, mentions, reply, attempt: previous } = current;
    const body = current.text.trim();
    if (!(reply ? canReply : canStart) || current.sending || (!body && !file && !mentions.length)) return;
    const replyId = reply?.id;
    const isRetry = previous && previous.body === body && previous.file === file && previous.replyId === replyId &&
      previous.mentions.length === mentions.length && previous.mentions.every((name, index) => name === mentions[index]);
    const key = isRetry ? previous.key : requestID();
    drafts.update(path, () => ({ ...current, attempt: { key, body, file, mentions, replyId }, sending: true, error: undefined }));
    const form = new FormData();
    form.set('body', body);
    if (reply) form.set('replyTo', String(reply.id));
    for (const member of mentions) form.append('mention', member);
    if (file) form.set('file', file, file.name);
    try {
      const row = await client.json<ChatMessage>(path, { method: 'POST', body: form, headers: { 'Idempotency-Key': key } });
      drafts.update(path, () => emptyDraft);
      sent(row);
      setPicker(undefined);
    } catch (cause) {
      drafts.update(path, current => ({ ...current, sending: false, error: errorText(cause) }));
    }
  }

  return <div className="compose-area">
    {error && <Notice>{error}</Notice>}
    <form className={'composer' + (expanded ? ' composer-expanded' : '')} onSubmit={submit} onDragOver={event => {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    }} onDrop={event => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      if (busy || !allowed) return;
      if (event.dataTransfer.files.length === 1) choose(event.dataTransfer.files[0]);
      else edit(() => ({ error: '每条消息可添加一个附件。' }));
    }}>
      <div className="compose-toolbar" role="group" aria-label="消息工具">
        <div className="compose-tools">
          <input type="file" ref={attachment} hidden onChange={event => { choose(event.target.files?.[0]); event.target.value = ''; }} />
          <input type="file" ref={image} accept="image/png,image/jpeg,image/webp,image/gif" hidden
            onChange={event => { choose(event.target.files?.[0]); event.target.value = ''; }} />
          <button className="icon-button" type="button" aria-label="表情" title="表情" aria-expanded={picker === 'emoji'}
            disabled={busy || !allowed} onClick={() => setPicker(value => value === 'emoji' ? undefined : 'emoji')}><Smile size={19} /></button>
          <button className="icon-button" type="button" aria-label="添加图片" title="添加图片" disabled={busy || !allowed}
            onClick={() => { setPicker(undefined); image.current?.click(); }}><Image size={19} /></button>
          <button className="icon-button" type="button" aria-label="添加附件" title="添加附件" disabled={busy || !allowed}
            onClick={() => { setPicker(undefined); attachment.current?.click(); }}><FolderPlus size={19} /></button>
          {typeof navigator.clipboard?.read === 'function' && <button className="icon-button" type="button" aria-label="粘贴图片" title="粘贴图片"
            disabled={busy || !allowed} onClick={() => void pasteImage()}><Clipboard size={18} /></button>}
          {members.length > 0 && <button className="icon-button" type="button" aria-label="@提醒" title="@提醒" aria-expanded={picker === 'mentions'}
            disabled={busy || !allowed} onClick={() => setPicker(value => value === 'mentions' ? undefined : 'mentions')}><AtSign size={19} /></button>}
          <button className="icon-button" type="button" aria-label="使用 Ctrl 或 ⌘ 加 Enter 发送"
            title={modifiedEnter ? 'Ctrl / ⌘ + Enter 发送 · 点击使用 Enter' : 'Enter 发送 · 点击更改快捷键'}
            aria-pressed={modifiedEnter} onClick={() => { setModifiedEnter(value => !value); textarea.current?.focus(); }}><SquareCheck size={18} /></button>
          {allowed && picker === 'emoji' && <div className="mention-picker emoji-picker" role="group" aria-label="选择表情" onKeyDown={event => {
            if (event.key === 'Escape') { setPicker(undefined); textarea.current?.focus(); }
          }}>
            {emojiOptions.map(emoji => <button type="button" key={emoji} onClick={() => insertText(emoji)}>{emoji}</button>)}
          </div>}
          {allowed && picker === 'mentions' && <div className="mention-picker" role="group" aria-label="选择提醒成员" onKeyDown={event => {
            if (event.key === 'Escape') { setPicker(undefined); textarea.current?.focus(); }
          }}>
            {members.map(member => <button key={member.name} type="button" aria-label={'@' + member.name}
              aria-pressed={mentions.includes(member.name)} disabled={busy} onClick={() => {
                edit(({ mentions }) => ({ mentions: mentions.includes(member.name) ? mentions.filter(name => name !== member.name) : [...mentions, member.name] }));
                setPicker(undefined);
                textarea.current?.focus();
              }}>
              <span>{member.name}</span>{mentions.includes(member.name) && <Check size={15} aria-hidden="true" />}
            </button>)}
          </div>}
        </div>
        <button className="icon-button push-end" type="button" aria-label={expanded ? '收起输入区' : '展开输入区'}
          title={expanded ? '收起输入区' : '展开输入区'} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>
      </div>
      {reply && <div className="chat-quoted compose-quote">
        <span>回复 {reply.sender} · {reply.body || reply.fileName}</span>
        <button className="icon-button" type="button" aria-label="取消回复" disabled={busy}
          onClick={() => edit(() => ({ reply: undefined }))}><X size={15} /></button>
      </div>}
      {!allowed && <p className="chat-permission-note">{reply ? '当前规则禁止回复' : '当前规则仅允许回复，请从对方的消息选择「回复」。'}</p>}
      <textarea ref={textarea} aria-label="消息内容" value={draft} onChange={event => {
        const text = event.target.value;
        edit(() => ({ text }));
      }} maxLength={1000} disabled={busy || !allowed}
        placeholder="请输入消息…" onPaste={event => {
          const image = Array.from(event.clipboardData.files).find(item => item.type.startsWith('image/'));
          if (image) { event.preventDefault(); choose(image); }
        }} onKeyDown={event => {
          if (event.key === 'Escape') setPicker(undefined);
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.shiftKey || event.altKey) return;
          const modifier = event.metaKey || event.ctrlKey;
          if (modifier === modifiedEnter) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          } else if (modifier) {
            event.preventDefault();
            insertText('\n');
          }
        }} />
      {(file || mentions.length > 0) && <div className="compose-chips">
        {mentions.map(name => <button className="pill blue compose-mention" key={name} type="button" disabled={busy}
          aria-label={'移除提醒 ' + name} onClick={() => edit(({ mentions }) => ({ mentions: mentions.filter(member => member !== name) }))}>
          @{name}<X size={12} aria-hidden="true" />
        </button>)}
        {file && <button className="button" type="button" aria-label={'移除附件 ' + file.name} disabled={busy} onClick={() => edit(() => ({ file: null }))}>{file.name}<X size={13} /></button>}
      </div>}
      <div className="compose-actions">
        <button className="button primary" title={modifiedEnter ? 'Ctrl / ⌘ + Enter 发送' : 'Enter 发送'}
          disabled={!allowed || busy || (!draft.trim() && !file && !mentions.length)}>
          <Send size={17} />{busy ? '发送中…' : '发送'}
        </button>
      </div>
    </form>
  </div>;
}
