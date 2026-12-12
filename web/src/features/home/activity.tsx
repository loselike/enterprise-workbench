import { useState, type FormEvent } from 'react';
import { ArrowRight, ChevronRight, FileText, Megaphone, MessageSquare, MessagesSquare } from 'lucide-react';
import { displayTime, errorText, postJSON, type Client } from '../../api';
import type { AppDestination } from '../../workspace-location';
import { Modal, Notice, PageControls, Tabs } from '../../ui';
import type { Message, SharedFile } from '../../workspace-tools';
import { useHomeData } from './data';
type Icon = typeof Megaphone;
type Navigate = (to: AppDestination) => void;
const activityTabs = [
  { id: 'messages', text: '部门消息' }, { id: 'files', text: '最近文件' }, { id: 'notices', text: '公司公告' },
] as const;
export function ActivityPanel({ client, navigate, admin }: { client: Client; navigate: Navigate; admin: boolean }) {
  const [tab, setTab] = useState<typeof activityTabs[number]['id']>('messages');
  const messages = useHomeData<Message[]>(client, tab === 'messages' ? '/messages?limit=4' : null);
  const files = useHomeData<SharedFile[]>(client, tab === 'files' ? '/files?limit=4' : null);
  const rows = tab === 'files' ? files.data?.map(row => ({
    id: row.id, title: row.name, subtitle: row.uploader, createdAt: row.createdAt, icon: FileText,
  })) : messages.data?.slice().reverse().map(row => ({
    id: String(row.id), title: row.body, subtitle: row.sender, createdAt: row.createdAt, icon: MessageSquare,
  }));
  const state = tab === 'files' ? files : messages;

  return <section className="surface role-dashboard-panel role-dashboard-feed" aria-labelledby="home-activity">
    <header className="section-header"><h2 id="home-activity">工作动态</h2>
      {tab === 'messages' && <PanelLink label="进入会话" choose={() => navigate({ module: 'messages' })} />}
      {tab === 'files' && <PanelLink label="浏览文件" choose={() => navigate({ module: 'files' })} />}
    </header>
    <div className="role-dashboard-tabs"><Tabs items={admin ? activityTabs.slice(0, 2) : activityTabs} value={tab} onChange={setTab} label="工作动态视图" /></div>
    <div className="role-dashboard-panel-state" role="region" aria-label={activityTabs.find(item => item.id === tab)?.text}>
      {tab === 'notices' ? <Announcements client={client} />
        : state.error ? <PanelError message={state.error} retry={state.retry} />
          : !rows ? <State icon={tab === 'files' ? FileText : MessageSquare}>正在读取…</State>
            : rows.length === 0 ? <State icon={tab === 'files' ? FileText : MessagesSquare}>{tab === 'files' ? '暂无部门上传文件' : '暂无部门消息'}</State>
              : <ul className="role-dashboard-activity">{rows.map(({ id, title, subtitle, icon: Icon, createdAt }) => <li key={id}>
                <button onClick={() => navigate({ module: tab, item: id })}>
                  <span className={'role-dashboard-icon ' + (tab === 'files' ? 'teal' : 'blue')}><Icon size={15} aria-hidden="true" /></span>
                  <span className="role-dashboard-action-copy"><strong title={title}>{title}</strong><small>{subtitle}</small></span>
                  <time dateTime={createdAt}>{displayTime(createdAt)}</time><ChevronRight size={15} className="role-dashboard-arrow" aria-hidden="true" />
                </button>
              </li>)}</ul>}
    </div>
  </section>;
}

function PanelLink({ label, choose }: { label: string; choose: () => void }) {
  return <button className="text-button push-end" onClick={choose}>{label}<ArrowRight size={15} aria-hidden="true" /></button>;
}

export function PanelError({ message, retry }: { message: string; retry: () => void }) {
  return <Notice>{message} <button className="text-button" onClick={retry}>重试</button></Notice>;
}

function State({ icon: Icon, children }: { icon: Icon; children: string }) {
  return <p className="role-dashboard-status" role="status"><span className="role-dashboard-status-icon"><Icon aria-hidden="true" /></span>{children}</p>;
}

type Announcement = {
  id: string; title: string; body: string; publisher: string; publishedAt: string; read: boolean;
};

export function Announcements({ client }: { client: Client }) {
  const [page, setPage] = useState(1);
  const [selection, setSelection] = useState<Announcement>();
  const [composing, setComposing] = useState(false);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState('');
  const state = useHomeData<{ items: Announcement[]; hasNext: boolean; canPublish: boolean }>(client, '/home/announcements?page=' + page);

  async function open(row: Announcement) {
    setReadError('');
    setSelection(row);
    if (row.read) return;
    setReading(true);
    try {
      await client.blob('/home/announcements/' + encodeURIComponent(row.id) + '/read', { method: 'PUT' });
      setSelection({ ...row, read: true });
      state.retry();
    } catch (cause) {
      setReadError(errorText(cause));
    } finally {
      setReading(false);
    }
  }

  return <>
    {state.data?.canPublish && <div className="toolbar pane-inset"><button type="button" className="button push-end"
      onClick={() => setComposing(true)}><Megaphone size={16} />发布公告</button></div>}
    {state.error ? <PanelError message={state.error} retry={state.retry} />
      : !state.data ? <State icon={Megaphone}>正在读取公告…</State>
        : !state.data.items.length ? <State icon={Megaphone}>暂无公司公告</State>
          : <ul className="role-dashboard-activity">{state.data.items.map(row => <li key={row.id}>
            <button type="button" onClick={() => void open(row)}>
              <span className="role-dashboard-icon blue"><Megaphone size={15} aria-hidden="true" /></span>
              <span className="role-dashboard-action-copy"><strong title={row.title}>{row.title}</strong><small>{row.publisher}</small></span>
              {!row.read && <span className="pill blue">未读</span>}
              <time dateTime={row.publishedAt}>{displayTime(row.publishedAt)}</time>
              <ChevronRight size={15} className="role-dashboard-arrow" aria-hidden="true" />
            </button>
          </li>)}</ul>}
    {state.data && (page > 1 || state.data.hasNext) &&
      <PageControls page={page} canNext={state.data.hasNext} onPage={setPage} />}
    {selection && <Modal title={selection.title} close={() => setSelection(undefined)} closeDisabled={reading}>
      <div className="pane-inset">
        <p className="muted">{selection.publisher} · {displayTime(selection.publishedAt)}</p>
        <p className="role-dashboard-announcement-copy">{selection.body}</p>
        {readError && <PanelError message={readError} retry={() => void open(selection)} />}
      </div>
    </Modal>}
    {composing && <AnnouncementComposer client={client} close={() => setComposing(false)} published={() => {
      setComposing(false); setPage(1); state.retry();
    }} />}
  </>;
}

function AnnouncementComposer({ client, close, published }: { client: Client; close: () => void; published: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await client.json('/home/announcements', postJSON({ title: fields.get('title'), body: fields.get('body') }));
      published();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  return <Modal title="发布公司公告" close={close} closeDisabled={busy}>
    <form className="pane-inset role-dashboard-announcement-form" onSubmit={submit}>
      <label className="field">公告标题<input name="title" required maxLength={120} disabled={busy} /></label>
      <label className="field">公告正文<textarea name="body" rows={6} required maxLength={4000} disabled={busy} /></label>
      {error && <Notice>{error}</Notice>}
      <div className="toolbar"><button type="button" className="button push-end" disabled={busy} onClick={close}>取消</button>
        <button className="button primary" disabled={busy}>{busy ? '发布中…' : '发布给全体员工'}</button></div>
    </form>
  </Modal>;
}
