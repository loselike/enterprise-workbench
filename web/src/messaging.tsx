import { useCallback, useDeferredValue, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDown, AtSign, Bell, Check, CheckCheck, ChevronRight, Download, FileText, ImagePlus,
  Eye, MessageCircle, PanelRight, Paperclip, Reply, Search, Send, SquarePen, Star, UsersRound, X } from 'lucide-react';
import { type Client, errorText, postJSON } from './api';
import { departmentName, type ChatAccess } from './directory-data';
import { ChatAttachmentPreview, CreateChatGroup } from './chat-dialogs';
import { Empty, Notice, SearchInput, Tabs } from './ui';
import type { Message } from './workspace-tools';

type Member = { name: string; department: string };
type Thread = { key: string; kind: 'group' | 'direct' | 'system'; title: string; members: Member[];
  contact?: { department: string; job: string; extension: string; online: boolean };
  last: string; lastAt: string | null; unread: number; mentions: number; canStart: boolean; canReply: boolean };
type ChatMessage = Message & { mentions: string[]; readBy: number; fileName: string; mediaType: string; fileSize: number; replyTo: number | null; replyText: string };
type ChatPage = { rows: ChatMessage[]; more: boolean };

const filters = [
  { id: 'all', text: '全部' }, { id: 'unread', text: '未读' }, { id: 'mentions', text: '@我' },
  { id: 'groups', text: '群聊' }, { id: 'favorites', text: '收藏' },
] as const;
type Filter = typeof filters[number]['id'];
const details = [{ id: 'info', text: '会话信息' }, { id: 'records', text: '文件与记录' }] as const;
type DetailTab = typeof details[number]['id'];
const days = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric' });
const clocks = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' });
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
const isImage = (row: ChatMessage) => ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(row.mediaType);
const fileSize = (size: number) => size < 1024 ? size + ' B' : Math.ceil(size / 1024) + ' KB';
const chatPath = (key: string) => '/chat/' + encodeURIComponent(key);
const detailsOverlay = '(max-width: 1119px)';

function dateLabel(value: string, showTime = false) {
  const date = new Date(value);
  if (calendar.format(date) === calendar.format(Date.now())) return showTime ? clocks.format(date) : '今天';
  if (calendar.format(date) === calendar.format(Date.now() - 86400000)) return '昨天';
  return days.format(date);
}

function loadFavorites(key: string): string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(items) ? items.filter(item => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export default function Messaging({ client, identity, department, target, initialThread, onContacts, onThreadChange }: {
  client: Client; identity: string; department: string; target?: string; initialThread?: string;
  onContacts: () => void; onThreadChange: (key: string) => void;
}) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [access, setAccess] = useState<ChatAccess>();
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [threadKey, setThreadKey] = useState(initialThread ?? 'department');
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [showDetails, setShowDetails] = useState(() => !window.matchMedia(detailsOverlay).matches);
  const [refresh, setRefresh] = useState(0);
  const favoriteKey = 'workbench.chat.favorites.v1.' + JSON.stringify([department, identity]);
  const [favorites, setFavorites] = useState(() => loadFavorites(favoriteKey));
  const reloadThreads = useCallback(() => setRefresh(value => value + 1), []);
  const needle = useDeferredValue(search.trim().toLowerCase());
  const active = threads?.find(row => row.key === threadKey) ?? threads?.find(row => row.key === 'department');
  const unread = threads?.reduce((sum, thread) => sum + thread.unread, 0) ?? 0;
  const list = (threads ?? []).filter(thread =>
    (filter === 'all' || (filter === 'unread' && thread.unread > 0) ||
      (filter === 'mentions' && thread.mentions > 0) || (filter === 'groups' && thread.kind === 'group') ||
      (filter === 'favorites' && favorites.includes(thread.key))) &&
    (!needle || [thread.title, thread.last, ...thread.members.map(member => member.name)].join(' ').toLowerCase().includes(needle)))
    .sort((a, b) => (b.lastAt ? Date.parse(b.lastAt) : -Infinity) - (a.lastAt ? Date.parse(a.lastAt) : -Infinity));
  const groups = (threads ?? []).filter(thread => thread.kind === 'group'
    && thread.members.some(member => member.name === active?.title));

  function openThread(key: string) {
    setThreadKey(key);
    onThreadChange(key);
  }

  function toggleFavorite(key: string) {
    const next = favorites.includes(key) ? favorites.filter(item => item !== key) : [...favorites, key];
    setFavorites(next);
    try {
      localStorage.setItem(favoriteKey, JSON.stringify(next));
    } catch {
      // Browser storage can be disabled; keep the current view usable.
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    let handle = 0;
    async function load() {
      try {
        const [rows, permissions] = await Promise.all([
          client.json<Thread[]>('/chat', { signal: controller.signal }),
          client.json<ChatAccess>('/chat/access', { signal: controller.signal }),
        ]);
        if (!controller.signal.aborted) {
          setThreads(rows);
          setAccess(permissions);
          setError('');
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorText(cause));
      } finally {
        if (!controller.signal.aborted) handle = window.setTimeout(load, 3000);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(handle); };
  }, [client, refresh]);

  return <section className={'surface chat-workspace' + (showDetails ? '' : ' chat-wide')} aria-label="即时通讯工作区">
    <aside className="chat-list" aria-label="会话导航">
      <header className="chat-list-header">
        <div><h2>会话列表</h2>{unread > 0 && <span className="unread-badge" aria-label={unread + ' 条未读消息'}>{Math.min(unread, 99)}{unread > 99 ? '+' : ''}</span>}</div>
        <div className="chat-list-actions">
          {access?.createGroup && <button className="icon-button" aria-label="创建群聊" title="创建群聊"
            onClick={() => setCreatingGroup(true)}><UsersRound size={18} /></button>}
          <button className="icon-button" aria-label="发起会话" title="发起会话" onClick={onContacts}><SquarePen size={18} /></button>
        </div>
      </header>
      <div className="chat-search"><SearchInput label="搜索会话、联系人或群组" value={search} onChange={setSearch}
        placeholder="搜索会话、联系人、群组" /></div>
      <Tabs items={filters} value={filter} onChange={setFilter} label="会话筛选" />
      {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
      {!threads && !error && <Empty loading>正在读取会话…</Empty>}
      {threads && !list.length && <Empty>{needle ? '没有找到匹配的会话' : filter === 'favorites' ? '点击会话顶部的星标添加收藏' : '暂无符合条件的会话'}</Empty>}
      <ul className="conversation-list" aria-label="会话列表">
        {list.map(thread => <li key={thread.key}><button className={thread.unread > 0 ? 'conversation-unread' : undefined}
          aria-current={thread.key === active?.key ? 'true' : undefined}
          onClick={() => openThread(thread.key)}>
          <ThreadIcon thread={thread} />
          <span className="conversation-copy">
            <span className="conversation-line">
              <strong title={thread.title}>{thread.title}</strong>
              {thread.lastAt && <time dateTime={thread.lastAt}>{dateLabel(thread.lastAt, true)}</time>}
            </span>
            <span className="conversation-line">
              <small>{thread.last || '暂无消息'}</small>
              <span className="conversation-markers">
                {favorites.includes(thread.key) && <Star size={12} className="favorite-mark" aria-hidden="true" />}
                {thread.mentions > 0 && <AtSign size={13} aria-label="有人提醒你" />}
                {thread.unread > 0 && <span className="unread-badge" aria-label={thread.unread + ' 条未读'}>{Math.min(thread.unread, 99)}{thread.unread > 99 ? '+' : ''}</span>}
              </span>
            </span>
          </span>
        </button></li>)}
      </ul>
    </aside>
    {active && <Conversation key={active.key} client={client} thread={active} identity={identity} department={department}
      target={active.key === 'department' ? target : undefined} showDetails={showDetails} setDetails={setShowDetails}
      refresh={reloadThreads} favorite={favorites.includes(active.key)} toggleFavorite={() => toggleFavorite(active.key)}
      groups={groups} openThread={openThread} access={access} />}
    {creatingGroup && <CreateChatGroup client={client} close={() => setCreatingGroup(false)} created={key => {
      setCreatingGroup(false);
      setFilter('all');
      setSearch('');
      openThread(key);
      reloadThreads();
    }} />}
  </section>;
}

function ThreadIcon({ thread, size = 18 }: { thread: Thread; size?: number }) {
  const Icon = thread.kind === 'system' ? Bell : UsersRound;
  return <span className={'channel-icon thread-' + thread.kind} aria-hidden="true">
    {thread.kind === 'direct' ? thread.title.slice(-2) : <Icon size={size} />}
    {thread.contact?.online && <i />}
  </span>;
}

function Conversation({ client, thread, identity, department, target, showDetails, setDetails, refresh, favorite, toggleFavorite, groups, openThread, access }: {
  client: Client; thread: Thread; identity: string; department: string; target?: string;
  showDetails: boolean; setDetails: (visible: boolean) => void; refresh: () => void;
  favorite: boolean; toggleFavorite: () => void; groups: Thread[]; openThread: (key: string) => void;
  access?: ChatAccess;
}) {
  const [page, setPage] = useState<ChatPage | null>(null);
  const [older, setOlder] = useState<ChatMessage[]>([]);
  const [reply, setReply] = useState<ChatMessage>();
  const [detailTab, setDetailTab] = useState<DetailTab>('info');
  const [query, setQuery] = useState('');
  const [searchFocus, setSearchFocus] = useState(0);
  const [selected, setSelected] = useState(target);
  const [error, setError] = useState('');
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyMore, setHistoryMore] = useState<boolean | undefined>(undefined);
  const [pendingLatest, setPendingLatest] = useState(false);
  const scroller = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const through = useRef(0);
  const priorLast = useRef(0);
  const earlierOffset = useRef<{ height: number; position: number } | undefined>(undefined);
  const opened = useRef('');
  const path = chatPath(thread.key);
  const latest = page?.rows ?? [];
  const firstLatest = latest[0]?.id ?? Infinity;
  const shown = [...older.filter(row => row.id < firstLatest), ...latest];
  const currentID = page?.rows.at(-1)?.id ?? 0;
  const outgoing = thread.kind !== 'system';
  const readPeerCount = thread.members.filter(member => member.name !== identity).length;
  const contact = thread.contact;
  const peerDepartment = contact ? departmentName(contact.department) : department;
  const subtitle = thread.kind === 'system' ? '来自工作台 · 只读'
    : thread.kind === 'group' ? department + ' · ' + thread.members.length + ' 位成员'
      : contact ? (contact.online ? '在线' : '离线') + ' · ' + peerDepartment : peerDepartment;
  const recordQuery = useDeferredValue(query.trim().toLowerCase());
  const records = detailTab === 'records' ? shown.filter(row => (row.body || row.mentions.length) && (!recordQuery ||
    [row.body, row.sender, ...row.mentions].join(' ').toLowerCase().includes(recordQuery))).slice(recordQuery ? -12 : -8).reverse() : [];
  const files = detailTab === 'records' ? shown.filter(row => row.fileName &&
    (!recordQuery || [row.fileName, row.sender].join(' ').toLowerCase().includes(recordQuery))).reverse() : [];

  useEffect(() => {
    const controller = new AbortController();
    let handle = 0;
    async function load() {
      try {
        const result = await client.json<ChatPage>(path, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setPage(previous => {
            if (!previous) return result;
            if ((previous.rows.at(-1)?.id ?? 0) > (result.rows.at(-1)?.id ?? 0)) return previous;
            const start = result.rows[0]?.id;
            if (start === undefined || !previous.rows.some(row => row.id === start)) return result;
            return { rows: [...previous.rows.filter(row => row.id < start), ...result.rows], more: previous.more };
          });
          setError('');
        }
      } catch (cause) {
        if (!controller.signal.aborted) setError(errorText(cause));
      } finally {
        if (!controller.signal.aborted) handle = window.setTimeout(load, 2200);
      }
    }
    void load();
    return () => { controller.abort(); window.clearTimeout(handle); };
  }, [client, path]);

  useEffect(() => {
    const area = scroller.current;
    if (!area || !page) return;
    if (earlierOffset.current) {
      const position = earlierOffset.current;
      area.scrollTop = position.position + area.scrollHeight - position.height;
      earlierOffset.current = undefined;
    } else if (selected && opened.current !== selected) {
      const row = document.getElementById('message-' + selected);
      if (row) {
        area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top - 12;
        opened.current = selected;
      }
    } else if (priorLast.current !== currentID) {
      if (atBottom.current) area.scrollTop = area.scrollHeight;
      else setPendingLatest(true);
    }
    priorLast.current = currentID;
  }, [page, older, selected, currentID]);

  const markRead = useCallback(() => {
    if (document.hidden || !atBottom.current || currentID <= through.current) return;
    through.current = currentID;
    void client.json(path + '/read', postJSON({ through: currentID })).then(refresh).catch(() => {
      if (through.current === currentID) through.current = 0;
    });
  }, [client, currentID, path, refresh]);

  useEffect(() => markRead(), [markRead, page]);

  useEffect(() => {
    document.addEventListener('visibilitychange', markRead);
    return () => document.removeEventListener('visibilitychange', markRead);
  }, [markRead]);

  async function loadOlder() {
    const earliest = shown[0]?.id;
    if (!earliest || historyBusy) return;
    setHistoryBusy(true);
    try {
      const result = await client.json<ChatPage>(path + '?before=' + earliest);
      const area = scroller.current;
      if (area) earlierOffset.current = { height: area.scrollHeight, position: area.scrollTop };
      setOlder(previous => [...result.rows, ...previous]);
      setHistoryMore(result.more);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setHistoryBusy(false);
    }
  }

  function jump(id: number) {
    setSelected(String(id));
    const area = scroller.current;
    const row = document.getElementById('message-' + id);
    if (area && row) {
      area.scrollTop += row.getBoundingClientRect().top - area.getBoundingClientRect().top - 12;
      opened.current = String(id);
      if (window.matchMedia(detailsOverlay).matches) setDetails(false);
      row.focus({ preventScroll: true });
    }
  }

  return <>
    <div className="chat-content">
      <header className="section-header chat-header">
        <ThreadIcon thread={thread} /><div className="chat-heading"><h2 title={thread.title}>{thread.title}</h2>
          <small>{subtitle}</small>
        </div>
        <div className="detail-actions push-end">
          <button className="icon-button" aria-label={favorite ? '取消收藏会话' : '收藏会话'} title={favorite ? '取消收藏会话' : '收藏会话'}
            aria-pressed={favorite} onClick={toggleFavorite}><Star size={18} className={favorite ? 'favorite-mark' : undefined} /></button>
          <button className="icon-button" aria-label="搜索聊天记录" title="搜索聊天记录"
            onClick={() => { setDetailTab('records'); setDetails(true); setSearchFocus(value => value + 1); }}><Search size={18} /></button>
          <button className="icon-button" aria-expanded={showDetails} aria-label="会话信息" title="会话信息"
            onClick={() => setDetails(!showDetails)}><PanelRight size={18} /></button>
        </div>
      </header>
      {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
      <ol className="chat-messages" ref={scroller} aria-label="聊天消息" aria-live="polite" tabIndex={0} onScroll={event => {
        const area = event.currentTarget;
        atBottom.current = area.scrollHeight - area.scrollTop - area.clientHeight < 72;
        if (atBottom.current) { setPendingLatest(false); markRead(); }
      }}>
        {(historyMore ?? page?.more) && <li className="chat-history"><button className="text-button" onClick={() => void loadOlder()} disabled={historyBusy}>
          {historyBusy ? '正在读取…' : '加载更早消息'}
        </button></li>}
        {!page && !error && <li><Empty loading>正在读取消息…</Empty></li>}
        {page && shown.length === 0 && <li><Empty>暂无消息</Empty></li>}
        {shown.map((row, i) => {
          const previous = shown[i - 1];
          const sameDay = previous && calendar.format(new Date(previous.createdAt)) === calendar.format(new Date(row.createdAt));
          const grouped = Boolean(sameDay && previous.sender === row.sender && !row.replyTo &&
            Date.parse(row.createdAt) - Date.parse(previous.createdAt) <= 5 * 60 * 1000);
          return <MessageRow key={row.id} client={client} path={path} row={row} own={row.sender === identity}
            access={access} grouped={grouped}
            date={sameDay ? undefined : dateLabel(row.createdAt)} selected={selected === String(row.id)} peers={readPeerCount}
            onReply={outgoing && thread.canReply && row.sender !== identity ? () => setReply(row) : undefined} />;
        })}
      </ol>
      {pendingLatest && <button className="button jump-latest" onClick={() => {
        const area = scroller.current;
        if (area) area.scrollTop = area.scrollHeight;
        atBottom.current = true;
        setPendingLatest(false);
        markRead();
      }}><ArrowDown size={15} />查看最新消息</button>}
      {outgoing && (thread.canStart || thread.canReply) ? <Composer client={client} path={path} members={thread.members.filter(member => member.name !== identity)}
        reply={reply} cancelReply={() => setReply(undefined)} canStart={thread.canStart} canReply={thread.canReply}
        sent={row => {
          setReply(undefined);
          atBottom.current = true;
          setSelected(undefined);
          setPage(previous => ({ rows: [...(previous?.rows ?? []).filter(previous => previous.id !== row.id), row], more: previous?.more ?? false }));
          refresh();
        }} /> : <div className="chat-readonly"><Bell size={15} />{thread.kind === 'system' ? '系统通知为只读' : '当前通信规则禁止发送和回复'}</div>}
    </div>
    {showDetails && <aside className="chat-info" aria-label="会话详情">
      <header className="section-header"><Tabs items={details} value={detailTab} onChange={setDetailTab}
        label="会话详情视图" /><button className="icon-button push-end" aria-label="关闭会话信息" onClick={() => setDetails(false)}><X size={16} /></button></header>
      {detailTab === 'info' ? <div className="chat-context">
        <div className="chat-profile"><ThreadIcon thread={thread} size={21} /><div><h3>{thread.title}</h3>
          <p className="muted">{contact ? [peerDepartment, contact.job].filter(Boolean).join(' · ') : subtitle}</p></div></div>
        {contact && <dl className="contact-facts">
          <div><dt>在线状态</dt><dd><span className={'presence-dot' + (contact.online ? ' online' : '')} />{contact.online ? '在线' : '离线'}</dd></div>
          {contact.extension && <div><dt>联系方式</dt><dd>分机 {contact.extension}</dd></div>}
        </dl>}
        {thread.kind === 'group' && <section className="chat-context-section">
          <h3>会话成员（{thread.members.length}）</h3><ul className="chat-people">
          {thread.members.map(member => <li key={member.name}><span className="avatar message-avatar" aria-hidden="true">{member.name.slice(-2)}</span>
            <span className="chat-person-name" title={member.name}>{member.name}</span>{member.name === identity && <small>自己</small>}</li>)}
        </ul></section>}
        {groups.length > 0 && <section className="chat-context-section"><h3>共同群组（{groups.length}）</h3><ul className="chat-records">
          {groups.map(group => <li key={group.key}><button onClick={() => openThread(group.key)}>
            <span className="chat-entry-icon"><UsersRound size={16} /></span>
            <span className="chat-entry-copy"><strong title={group.title}>{group.title}</strong></span><ChevronRight size={14} /></button></li>)}
        </ul></section>}
      </div> : <div className="chat-context">
        <SearchInput key={searchFocus} autoFocus={searchFocus > 0} label="搜索聊天记录" value={query} onChange={setQuery}
          placeholder="搜索已载入消息和文件" />
        <section className="chat-context-section" aria-labelledby="chat-records-title">
          <h3 id="chat-records-title">聊天记录</h3>
          {records.length ? <ul className="chat-records">{records.map(row => {
            const summary = row.body || row.mentions.map(name => '@' + name).join(' ');
            return <li key={row.id}><button onClick={() => jump(row.id)}><span className="chat-entry-icon"><MessageCircle size={15} /></span>
              <span className="chat-entry-copy"><strong title={summary}>{summary}</strong>
                <small>{row.sender === identity ? '我' : row.sender} · {dateLabel(row.createdAt, true)}</small></span>
              <ChevronRight size={14} /></button></li>;
          })}</ul> : <p className="chat-context-empty">{recordQuery ? '没有匹配的消息' : '暂无聊天记录'}</p>}
        </section>
        <section className="chat-context-section" aria-labelledby="chat-files-title">
          <header><h3 id="chat-files-title">共享文件</h3>{files.length > 0 && <small>{files.length} 个</small>}</header>
          {files.length ? <ul className="chat-records">{files.map(row =>
            <li key={row.id}><button onClick={() => jump(row.id)}>
              <span className="chat-entry-icon entry-file"><FileText size={16} /></span>
              <span className="chat-entry-copy"><strong title={row.fileName}>{row.fileName}</strong>
                <small>{fileSize(row.fileSize)} · {dateLabel(row.createdAt, true)}</small></span>
              <ChevronRight size={14} /></button></li>
          )}</ul> : <p className="chat-context-empty">{recordQuery ? '没有匹配的文件' : '暂无共享文件'}</p>}
        </section>
      </div>}
    </aside>}
  </>;
}

function MessageRow({ row, own, date, client, path, selected, peers, onReply, access, grouped }: {
  row: ChatMessage; own: boolean; date?: string; client: Client; path: string; selected: boolean; peers: number;
  onReply?: () => void; access?: ChatAccess; grouped: boolean;
}) {
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState('');
  const route = path + '/attachments/' + row.id;
  const canPreview = access?.preview && (isImage(row) || row.mediaType === 'application/pdf');
  const previewLabel = isImage(row) ? '预览图片' : '在线预览 PDF';
  const previewOnly = canPreview && !access.download;
  const classes = ['chat-item', grouped && 'grouped', selected && 'highlighted'].filter(Boolean).join(' ');
  return <li id={'message-' + row.id} className={classes} tabIndex={-1}>
    {date && <div className="chat-date"><span>{date}</span></div>}
    <div className={'chat-message' + (own ? ' own' : '')}>
      {!grouped && <span className="avatar message-avatar" aria-hidden="true">{row.sender.slice(-2)}</span>}
      <div className="message-body">
        <div className={grouped ? 'sr-only' : 'message-meta'}><strong>{own ? '我' : row.sender}</strong><time dateTime={row.createdAt}>{clocks.format(new Date(row.createdAt))}</time></div>
        {row.replyTo && <div className="chat-quoted">{row.replyText}</div>}
        {row.body && <p title={grouped ? clocks.format(new Date(row.createdAt)) : undefined}>{row.body}</p>}
        {row.mentions.length > 0 && <div className="message-mentions">{row.mentions.map(name => <span key={name} className="pill blue">@{name}</span>)}</div>}
        {row.fileName && <div className="message-attachment">
          <span className="result-icon">{isImage(row) ? <ImagePlus size={17} /> : <FileText size={17} />}</span>
          <div><strong title={row.fileName}>{row.fileName}</strong><small>
            {fileSize(row.fileSize)}{previewOnly ? ' · 仅可预览' : !canPreview && !access?.download ? ' · 无可用操作' : ''}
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
        {own && <small className="read-receipt">{row.readBy > 0 ? <CheckCheck size={15} /> : <Check size={15} />}
          {row.readBy > 0 ? (peers <= 1 ? '已读' : row.readBy + ' 人已读') : '已发送'}</small>}
      </div>
    </div>
  </li>;
}

function Composer({ client, path, members, sent, reply, cancelReply, canStart, canReply }: {
  client: Client; path: string; members: Member[]; sent: (row: ChatMessage) => void;
  reply?: ChatMessage; cancelReply: () => void; canStart: boolean; canReply: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [mentions, setMentions] = useState<string[]>([]);
  const [showMentions, setShowMentions] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attachment = useRef<HTMLInputElement>(null);
  const image = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const allowed = reply ? canReply : canStart;

  useEffect(() => { if (reply) textarea.current?.focus(); }, [reply]);

  function choose(value?: File) {
    if (!value) return;
    if (!value.size || value.size > 5 * 1024 * 1024) {
      setError('附件须为非空文件，大小不超过 5 MB。');
      return;
    }
    setError('');
    setFile(value);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!allowed || busy || (!draft.trim() && !file && !mentions.length)) return;
    setBusy(true);
    setError('');
    const form = new FormData();
    form.set('body', draft.trim());
    if (reply) form.set('replyTo', String(reply.id));
    for (const member of mentions) form.append('mention', member);
    if (file) form.set('file', file, file.name);
    try {
      const row = await client.json<ChatMessage>(path, { method: 'POST', body: form });
      sent(row);
      setDraft('');
      setFile(null);
      setMentions([]);
      setShowMentions(false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <div className="compose-area">
    {error && <Notice>{error}</Notice>}
    <form className="composer" onSubmit={submit}>
      {reply && <div className="chat-quoted compose-quote">
        <span>回复 {reply.sender} · {reply.body || reply.fileName}</span>
        <button className="icon-button" type="button" aria-label="取消回复" onClick={cancelReply}><X size={15} /></button>
      </div>}
      {!allowed && <p className="chat-permission-note">{reply ? '当前规则禁止回复' : '当前规则仅允许回复，请从对方的消息选择「回复」。'}</p>}
      <textarea ref={textarea} aria-label="消息内容" value={draft} onChange={event => setDraft(event.target.value)} maxLength={1000} disabled={busy}
        placeholder="输入消息…" onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      <div className="compose-actions"><div className="compose-tools">
        <input type="file" ref={attachment} hidden onChange={event => { choose(event.target.files?.[0]); event.target.value = ''; }} />
        <input type="file" ref={image} accept="image/png,image/jpeg,image/webp,image/gif" hidden
          onChange={event => { choose(event.target.files?.[0]); event.target.value = ''; }} />
        <button className="icon-button" type="button" aria-label="添加附件" title="添加附件" disabled={busy}
          onClick={() => attachment.current?.click()}><Paperclip size={18} /></button>
        <button className="icon-button" type="button" aria-label="添加图片" title="添加图片" disabled={busy}
          onClick={() => image.current?.click()}><ImagePlus size={18} /></button>
        {members.length > 0 && <button className="icon-button" type="button" aria-label="@提醒" title="@提醒" aria-expanded={showMentions}
          disabled={busy} onClick={() => setShowMentions(value => !value)}><AtSign size={18} /></button>}
      </div><small>Ctrl / ⌘ + Enter</small>
        <button className="button primary" disabled={!allowed || busy || (!draft.trim() && !file && !mentions.length)}>
          <Send size={16} />{busy ? '发送中…' : '发送'}
        </button></div>
      {showMentions && <div className="mention-picker">{members.map(member => <button key={member.name} type="button" className="button"
        aria-pressed={mentions.includes(member.name)} disabled={busy} onClick={() => setMentions(current => current.includes(member.name)
          ? current.filter(name => name !== member.name) : [...current, member.name])}>@{member.name}</button>)}</div>}
      {(file || mentions.length > 0) && <div className="compose-chips">
        {mentions.map(name => <span className="pill blue" key={name}>@{name}</span>)}
        {file && <button className="button" type="button" aria-label={'移除附件 ' + file.name} disabled={busy} onClick={() => setFile(null)}>{file.name}<X size={13} /></button>}
      </div>}
    </form>
  </div>;
}
