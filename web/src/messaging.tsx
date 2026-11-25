import { useDeferredValue, useEffect, useRef, useState, type FormEvent } from 'react';
import { AtSign, Bell, Check, CheckCheck, ChevronRight, Download, FileText, ImagePlus, Info,
  MessageCircle, Paperclip, Reply, Search, Send, UsersRound, X } from 'lucide-react';
import { type Client, displayTime, errorText, postJSON } from './api';
import { Empty, Notice, SearchInput, Tabs } from './ui';
import type { Message } from './workspace-tools';

type Member = { name: string; department: string };
type Thread = { key: string; kind: 'group' | 'direct' | 'system'; title: string; members: Member[];
  last: string; lastAt: string | null; unread: number; mentions: number; canStart: boolean; canReply: boolean };
type ChatMessage = Message & { mentions: string[]; readBy: number; fileName: string; mediaType: string; fileSize: number; replyTo: number | null; replyText: string };
type ChatPage = { rows: ChatMessage[]; more: boolean };

const filters = [
  { id: 'all', text: '全部' }, { id: 'unread', text: '未读' }, { id: 'mentions', text: '@我' }, { id: 'groups', text: '群聊' },
] as const;
type Filter = typeof filters[number]['id'];
const details = [{ id: 'info', text: '会话信息' }, { id: 'records', text: '文件与记录' }] as const;
type DetailTab = typeof details[number]['id'];
const days = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric' });
const clocks = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' });
const isImage = (row: ChatMessage) => ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(row.mediaType);
const fileSize = (size: number) => size < 1024 ? size + ' B' : Math.ceil(size / 1024) + ' KB';
const chatPath = (key: string) => '/chat/' + encodeURIComponent(key);

export default function Messaging({ client, identity, department, target, initialThread }: {
  client: Client; identity: string; department: string; target?: string; initialThread?: string;
}) {
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [threadKey, setThreadKey] = useState(initialThread ?? 'department');
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [showDetails, setShowDetails] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const needle = useDeferredValue(search.trim().toLowerCase());
  const active = threads?.find(row => row.key === threadKey) ?? threads?.find(row => row.key === 'department');
  const list = (threads ?? []).filter(thread =>
    (filter === 'all' || (filter === 'unread' && thread.unread > 0) ||
      (filter === 'mentions' && thread.mentions > 0) || (filter === 'groups' && thread.kind === 'group')) &&
    (!needle || [thread.title, thread.last, ...thread.members.map(member => member.name)].join(' ').toLowerCase().includes(needle)));

  useEffect(() => {
    const controller = new AbortController();
    let handle = 0;
    async function load() {
      try {
        const rows = await client.json<Thread[]>('/chat', { signal: controller.signal });
        if (!controller.signal.aborted) { setThreads(rows); setError(''); }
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
    <aside className="chat-list">
      <div className="pane-inset"><SearchInput label="搜索会话、联系人或群组" value={search} onChange={setSearch}
        placeholder="搜索会话、联系人或群组" /></div>
      <Tabs items={filters} value={filter} onChange={setFilter} label="会话筛选" />
      {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
      {!threads && !error && <Empty loading>正在读取会话…</Empty>}
      {threads && !list.length && <Empty>暂无匹配会话</Empty>}
      <ul className="conversation-list" aria-label="会话列表">
        {list.map(thread => <li key={thread.key}><button aria-current={thread.key === active?.key ? 'true' : undefined}
          onClick={() => setThreadKey(thread.key)}>
          <ThreadIcon thread={thread} /><span className="conversation-copy"><strong>{thread.title}</strong>
            <small>{thread.last || '暂无消息'}</small></span>
          <span className="conversation-meta">
            {thread.lastAt && <time dateTime={thread.lastAt}>{clocks.format(new Date(thread.lastAt))}</time>}
            {thread.unread > 0 && <span className="unread-badge" aria-label={thread.unread + ' 条未读'}>{Math.min(thread.unread, 99)}{thread.unread > 99 ? '+' : ''}</span>}
          </span>
        </button></li>)}
      </ul>
    </aside>
    {active && <Conversation key={active.key} client={client} thread={active} identity={identity} department={department}
      target={active.key === 'department' ? target : undefined} showDetails={showDetails} setDetails={setShowDetails} refresh={() => setRefresh(value => value + 1)} />}
  </section>;
}

function ThreadIcon({ thread, size = 18 }: { thread: Thread; size?: number }) {
  const Icon = thread.kind === 'group' ? UsersRound : thread.kind === 'system' ? Bell : MessageCircle;
  return <span className={'channel-icon thread-' + thread.kind}><Icon size={size} aria-hidden="true" /></span>;
}

function Conversation({ client, thread, identity, department, target, showDetails, setDetails, refresh }: {
  client: Client; thread: Thread; identity: string; department: string; target?: string;
  showDetails: boolean; setDetails: (visible: boolean) => void; refresh: () => void;
}) {
  const [page, setPage] = useState<ChatPage | null>(null);
  const [older, setOlder] = useState<ChatMessage[]>([]);
  const [reply, setReply] = useState<ChatMessage>();
  const [detailTab, setDetailTab] = useState<DetailTab>('info');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(target);
  const [error, setError] = useState('');
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyMore, setHistoryMore] = useState<boolean | undefined>(undefined);
  const scroller = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const through = useRef(0);
  const priorLast = useRef(0);
  const earlierOffset = useRef<{ height: number; position: number } | undefined>(undefined);
  const opened = useRef('');
  const path = chatPath(thread.key);
  const shown = [...older, ...(page?.rows ?? []).filter(row => !older.some(previous => previous.id === row.id))];
  const currentID = page?.rows.at(-1)?.id ?? 0;
  const outgoing = thread.kind !== 'system';
  const readPeerCount = thread.members.filter(member => member.name !== identity).length;

  useEffect(() => {
    const controller = new AbortController();
    let handle = 0;
    async function load() {
      try {
        const result = await client.json<ChatPage>(path, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setPage(previous => {
            if (!previous || (previous.rows.at(-1)?.id ?? 0) <= (result.rows.at(-1)?.id ?? 0)) return result;
            return previous;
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
    } else if (atBottom.current && priorLast.current !== currentID) {
      area.scrollTop = area.scrollHeight;
    }
    priorLast.current = currentID;
  }, [page, older, selected, currentID]);

  function markRead() {
    if (document.hidden || !atBottom.current || currentID <= through.current) return;
    through.current = currentID;
    void client.json(path + '/read', postJSON({ through: currentID })).then(refresh).catch(() => {
      if (through.current === currentID) through.current = 0;
    });
  }

  useEffect(() => {
    markRead();
    document.addEventListener('visibilitychange', markRead);
    return () => document.removeEventListener('visibilitychange', markRead);
  });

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
    }
  }

  return <>
    <div className="chat-content">
      <header className="section-header chat-header">
        <ThreadIcon thread={thread} /><div><h2>{thread.title}</h2>
          <small>{thread.kind === 'system' ? '来自工作台 · 只读' : thread.kind === 'group' ? department + ' · ' + thread.members.length + ' 位成员' : department}</small>
        </div>
        <div className="detail-actions push-end">
          <button className="icon-button" aria-label="搜索聊天记录" onClick={() => { setDetailTab('records'); setDetails(true); }}><Search size={18} /></button>
          <button className="icon-button" aria-expanded={showDetails} aria-label="会话信息"
            onClick={() => setDetails(!showDetails)}><Info size={18} /></button>
        </div>
      </header>
      {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
      <ol className="chat-messages" ref={scroller} aria-label="聊天消息" aria-live="polite" onScroll={event => {
        const area = event.currentTarget;
        atBottom.current = area.scrollHeight - area.scrollTop - area.clientHeight < 72;
        markRead();
      }}>
        {(historyMore ?? page?.more) && <li className="chat-history"><button className="text-button" onClick={() => void loadOlder()} disabled={historyBusy}>
          {historyBusy ? '正在读取…' : '加载更早消息'}
        </button></li>}
        {!page && !error && <li><Empty loading>正在读取消息…</Empty></li>}
        {page && shown.length === 0 && <li><Empty>暂无消息</Empty></li>}
        {shown.map((row, i) => {
          const date = days.format(new Date(row.createdAt));
          const previous = i > 0 ? days.format(new Date(shown[i - 1].createdAt)) : '';
          return <MessageRow key={row.id} client={client} path={path} row={row} own={row.sender === identity}
            date={date !== previous ? date : undefined} selected={selected === String(row.id)} peers={readPeerCount}
            onReply={outgoing && thread.canReply && row.sender !== identity ? () => setReply(row) : undefined} />;
        })}
      </ol>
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
    {showDetails && <aside className="chat-info">
      <header className="section-header"><Tabs items={details} value={detailTab} onChange={setDetailTab}
        label="会话详情视图" /><button className="icon-button push-end" aria-label="关闭会话信息" onClick={() => setDetails(false)}><X size={16} /></button></header>
      {detailTab === 'info' ? <div className="chat-context">
        <div className="chat-profile"><ThreadIcon thread={thread} size={21} /><div><h3>{thread.title}</h3><p className="muted">{thread.kind === 'system' ? '工作台' : department}</p></div></div>
        {outgoing && <><h3>会话成员（{thread.members.length}）</h3><ul className="chat-people">
          {thread.members.map(member => <li key={member.name}><span className="avatar message-avatar">{member.name.slice(-2)}</span>
            {member.name}{member.name === identity && <small>自己</small>}</li>)}
        </ul><h3>所在群组</h3>
        <div className="chat-group-label"><UsersRound size={16} />部门会话</div></>}
      </div> : <div className="chat-context">
        <h3>共享文件</h3>
        {shown.filter(row => row.fileName).length ? <ul className="chat-records">{shown.filter(row => row.fileName).reverse().map(row =>
          <li key={row.id}><button onClick={() => jump(row.id)}><FileText size={16} /><span>{row.fileName}</span><ChevronRight size={15} /></button></li>
        )}</ul> : <p className="muted">已载入消息中暂无共享文件</p>}
        <h3>聊天记录</h3>
        <SearchInput label="搜索聊天记录" value={query} onChange={setQuery} placeholder="搜索已载入消息" />
        <ul className="chat-records">{shown.filter(row => !query.trim() || [row.body, row.sender, row.fileName].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
          .slice(-8).reverse().map(row => <li key={row.id}><button onClick={() => jump(row.id)}><MessageCircle size={15} />
            <span>{row.body || row.fileName}</span><ChevronRight size={15} /></button></li>)}</ul>
      </div>}
    </aside>}
  </>;
}

function MessageRow({ row, own, date, client, path, selected, peers, onReply }: {
  row: ChatMessage; own: boolean; date?: string; client: Client; path: string; selected: boolean; peers: number; onReply?: () => void;
}) {
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const url = useRef('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => {
    controller.current?.abort();
    if (url.current) URL.revokeObjectURL(url.current);
  }, []);
  const route = path + '/attachments/' + row.id;
  async function openImage() {
    if (preview || busy) return;
    setBusy(true);
    setError('');
    const request = new AbortController();
    controller.current = request;
    try {
      const blob = await client.blob(route, { signal: request.signal });
      if (!request.signal.aborted) {
        url.current = URL.createObjectURL(blob);
        setPreview(url.current);
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(errorText(cause));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  return <li id={'message-' + row.id} className={'chat-item' + (selected ? ' highlighted' : '')}>
    {date && <div className="chat-date"><span>{date}</span></div>}
    <div className={'chat-message' + (own ? ' own' : '')}>
      <span className="avatar message-avatar" aria-hidden="true">{row.sender.slice(-2)}</span>
      <div className="message-body">
        <div className="message-meta"><strong>{row.sender}</strong><time dateTime={row.createdAt}>{displayTime(row.createdAt)}</time></div>
        {row.replyTo && <div className="chat-quoted">{row.replyText}</div>}
        {row.body && <p>{row.body}</p>}
        {row.mentions.length > 0 && <div className="message-mentions">{row.mentions.map(name => <span key={name} className="pill blue">@{name}</span>)}</div>}
        {row.fileName && <div className="message-attachment">
          <span className="result-icon">{isImage(row) ? <ImagePlus size={17} /> : <FileText size={17} />}</span>
          <div><strong>{row.fileName}</strong><small>{fileSize(row.fileSize)}</small></div>
          {isImage(row) && !preview && <button className="icon-button" aria-label="预览图片" title="预览图片"
            disabled={busy} onClick={() => void openImage()}><ImagePlus size={17} /></button>}
          <button className="icon-button" aria-label="下载聊天附件" title="下载聊天附件"
            onClick={() => void client.download(route, row.fileName).catch(cause => setError(errorText(cause)))}><Download size={17} /></button>
        </div>}
        {preview && <img className="chat-image-preview" src={preview} alt={row.fileName} />}
        {error && <Notice>{error}</Notice>}
        {onReply && <button className="text-button chat-reply" onClick={onReply}><Reply size={14} />回复</button>}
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
  const allowed = reply ? canReply : canStart;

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
      <div className="compose-tools">
        <input type="file" ref={attachment} hidden onChange={event => { choose(event.target.files?.[0]); event.target.value = ''; }} />
        <input type="file" ref={image} accept="image/png,image/jpeg,image/webp,image/gif" hidden
          onChange={event => { choose(event.target.files?.[0]); event.target.value = ''; }} />
        <button className="icon-button" type="button" aria-label="添加附件" title="添加附件" disabled={busy}
          onClick={() => attachment.current?.click()}><Paperclip size={18} /></button>
        <button className="icon-button" type="button" aria-label="添加图片" title="添加图片" disabled={busy}
          onClick={() => image.current?.click()}><ImagePlus size={18} /></button>
        {members.length > 0 && <button className="icon-button" type="button" aria-label="@提醒" title="@提醒" aria-expanded={showMentions}
          disabled={busy} onClick={() => setShowMentions(value => !value)}><AtSign size={18} /></button>}
      </div>
      {showMentions && <div className="mention-picker">{members.map(member => <button key={member.name} type="button" className="button"
        aria-pressed={mentions.includes(member.name)} disabled={busy} onClick={() => setMentions(current => current.includes(member.name)
          ? current.filter(name => name !== member.name) : [...current, member.name])}>@{member.name}</button>)}</div>}
      {(file || mentions.length > 0) && <div className="compose-chips">
        {mentions.map(name => <span className="pill blue" key={name}>@{name}</span>)}
        {file && <button className="button" type="button" aria-label={'移除附件 ' + file.name} disabled={busy} onClick={() => setFile(null)}>{file.name}<X size={13} /></button>}
      </div>}
      <textarea aria-label="消息内容" value={draft} onChange={event => setDraft(event.target.value)} maxLength={1000} disabled={busy}
        placeholder="输入消息…" onKeyDown={event => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
      <div className="compose-actions"><small>Ctrl / ⌘ + Enter 发送</small>
        <button className="button primary" disabled={!allowed || busy || (!draft.trim() && !file && !mentions.length)}>
          <Send size={16} />{busy ? '发送中…' : '发送'}
        </button></div>
    </form>
  </div>;
}
