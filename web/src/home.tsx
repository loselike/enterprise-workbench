import { useEffect, useState } from 'react';
import { ArrowRight, BriefcaseBusiness, CalendarDays, ChartNoAxesColumnIncreasing, ChevronDown, ChevronRight, ClipboardList, Coins,
  FileClock, FileText, FileUp, FolderOpen, Layers3, Megaphone, MessageSquare, Upload, UserRound, Wallet } from 'lucide-react';
import { displayTime, errorText, money, type Client } from './api';
import type { Destination } from './main';
import { Notice, Tabs } from './ui';
import type { CaseRow, Message, SharedFile } from './workspace-tools';
import './home.css';

type Read<T> = { data?: T; error?: string; retry: () => void };
type CaseSummary = { total: number };
type PendingCases = { total: number; rows: CaseRow[] };
type MonthSummary = { month: string; agentCount: number; recoveredCents: number; commissionCents: number };
type PerformanceSummary = { trend: MonthSummary[] };
type Icon = typeof Wallet;
type Link = { title: string; icon: Icon; color: string; destination: Destination };
type Navigate = (destination: Destination) => void;

const modules = [
  { title: '即时通讯', description: '会话与通讯录', icon: MessageSquare, color: 'blue', destination: { module: 'messages' } },
  { title: '文件共享', description: '目录与在线预览', icon: FolderOpen, color: 'teal', destination: { module: 'files' } },
  { title: '案件管理', description: '导入、分案与追溯', icon: BriefcaseBusiness, color: 'gold', destination: { module: 'cases' } },
  { title: '业绩管理', description: '回款与佣金结算', icon: ChartNoAxesColumnIncreasing, color: 'purple', destination: { module: 'performance' } },
] satisfies (Link & { description: string })[];

const shortcuts = [
  { title: '案件导入', icon: FileUp, color: 'blue', destination: { module: 'cases', view: 'cases-import' } },
  { title: '分案处理', icon: UserRound, color: 'blue', destination: { module: 'cases', view: 'cases-unassigned' } },
  { title: '委案批次', icon: Layers3, color: 'blue', destination: { module: 'cases', view: 'cases-batches' } },
  { title: '上传文件', icon: Upload, color: 'teal', destination: { module: 'files', view: 'files-upload' } },
  { title: '佣金表', icon: Coins, color: 'purple', destination: { module: 'performance', view: 'performance-commission' } },
  { title: '导入历史', icon: FileClock, color: 'purple', destination: { module: 'performance', view: 'performance-history' } },
] satisfies Link[];

const taskTabs = [{ id: 'department', text: '部门待分案' }, { id: 'personal', text: '我的待办' }] as const;
const activityTabs = [
  { id: 'messages', text: '部门消息' }, { id: 'files', text: '最近上传文件' }, { id: 'notices', text: '公司公告' },
] as const;
const pendingDestination = { module: 'cases', view: 'cases-unassigned' } satisfies Destination;
const calendar = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'long' });
const countFormat = new Intl.NumberFormat('zh-CN');
const monthPattern = /^(?:19\d{2}|[2-9]\d{3})-(?:0[1-9]|1[0-2])$/;

function useHomeData<T>(client: Client, path: string | null): Read<T> {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ path: string; revision: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    client.json<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setResult({ path, revision, data });
    }).catch(cause => {
      if (!controller.signal.aborted) setResult({ path, revision, error: errorText(cause) });
    });
    return () => controller.abort();
  }, [client, path, revision]);

  const current = result?.path === path && result?.revision === revision ? result : undefined;
  return { data: current?.data, error: current?.error, retry: () => setRevision(value => value + 1) };
}

export default function Home({ client, name, department, month, onMonth, navigate }: {
  client: Client; name: string; department: string; month: string; onMonth: (month: string) => void; navigate: Navigate;
}) {
  const cases = useHomeData<CaseSummary>(client, '/cases/assignment-workspace');
  const pending = useHomeData<PendingCases>(client, '/cases/workspace?ownership=unassigned');
  const validMonth = monthPattern.test(month);
  const performance = useHomeData<PerformanceSummary>(client, validMonth ? '/performance/overview?sort=recovery&month=' + month : null);
  const selected = performance.data?.trend.find(row => row.month === month);
  const recovery = selected?.agentCount ? money(selected.recoveredCents) : undefined;
  const commission = selected?.agentCount ? money(selected.commissionCents) : undefined;
  const monthlyFallback = !validMonth ? '请选择数据月' : performance.data ? '暂无数据' : undefined;

  function open(destination: Destination) {
    navigate(destination.module === 'performance' && validMonth ? { ...destination, month } : destination);
  }

  return <div className="dashboard">
    <section className="dashboard-welcome surface" aria-labelledby="home-welcome">
      <h2 id="home-welcome">你好，{name}</h2>
      <p className="dashboard-date"><CalendarDays size={15} aria-hidden="true" />{calendar.format(new Date())}</p>
      <p className="dashboard-department">{department}</p>
      <label className="inline-field dashboard-month push-end">业绩数据月
        <input type="month" min="1900-01" max="9999-12" value={month} onChange={event => onMonth(event.target.value)} />
      </label>
    </section>

    <div className="dashboard-columns">
      <TaskPanel pending={pending} navigate={open} />
      <section className="surface dashboard-panel" aria-labelledby="home-shortcuts">
        <header className="section-header"><h2 id="home-shortcuts">快捷操作</h2>
          <details className="dashboard-module-menu push-end">
            <summary className="button">全部模块<ChevronDown size={14} aria-hidden="true" /></summary>
            <nav aria-label="四大业务模块快捷入口" className="dashboard-modules">
              {modules.map(({ title, description, icon: Icon, color, destination }) => <button className="dashboard-module" key={title} onClick={() => open(destination)}>
                <span className={'dashboard-icon ' + color}><Icon size={17} aria-hidden="true" /></span>
                <span className="dashboard-action-copy"><strong>{title}</strong><small>{description}</small></span>
                <ChevronRight size={15} className="dashboard-arrow" aria-hidden="true" />
              </button>)}
            </nav>
          </details>
        </header>
        <div className="dashboard-actions">
          {shortcuts.map(({ title, icon: Icon, color, destination }) => <button key={title} onClick={() => open(destination)}>
            <span className={'dashboard-icon ' + color}><Icon size={17} aria-hidden="true" /></span>
            <span>{title}</span>
          </button>)}
        </div>
      </section>
    </div>

    <section className="surface dashboard-panel dashboard-overview" aria-labelledby="home-overview">
      <header className="section-header"><h2 id="home-overview">业务概览</h2></header>
      <div className="dashboard-stats">
        <Metric icon={BriefcaseBusiness} label="案件总数" color="blue" value={cases.data?.total} error={cases.error}
          scope="当前部门" choose={() => open({ module: 'cases' })} />
        <Metric icon={ClipboardList} label="待分案" color="gold" value={pending.data?.total} error={pending.error}
          scope="当前部门" choose={() => open(pendingDestination)} />
        <Metric icon={Wallet} label="回收金额" color="teal" value={recovery ?? monthlyFallback} error={performance.error}
          scope="所选数据月 · 部门合计" choose={() => open({ module: 'performance' })} />
        <Metric icon={Coins} label="佣金样例" color="purple" value={commission ?? monthlyFallback} error={performance.error}
          scope="所选数据月 · 部门合计" choose={() => open({ module: 'performance', view: 'performance-commission' })} />
      </div>
      {(cases.error || performance.error) && <div className="dashboard-overview-feedback">
        {cases.error && <PanelError message={'案件总数：' + cases.error} retry={cases.retry} />}
        {performance.error && <PanelError message={'月度业绩：' + performance.error} retry={performance.retry} />}
      </div>}
    </section>

    <ActivityPanel client={client} navigate={open} />
  </div>;
}

function Metric({ icon: Icon, label, value, scope, color, error, choose }: {
  icon: Icon; label: string; value?: string | number; scope: string; color: string; error?: string; choose: () => void;
}) {
  const text = typeof value === 'number' ? countFormat.format(value) : value;
  return <button className="dashboard-stat" type="button" onClick={choose}>
    <span className="dashboard-stat-top"><span className={'dashboard-icon ' + color}><Icon size={15} aria-hidden="true" /></span>
      <span>{label}</span><ChevronRight className="dashboard-arrow" size={15} aria-hidden="true" /></span>
    <strong className={error || !text || text === '暂无数据' || text === '请选择数据月' ? 'dashboard-metric-state' : undefined}>
      {error ? '读取失败' : text ?? '读取中…'}</strong>
    <small>{scope}</small>
  </button>;
}

function TaskPanel({ pending, navigate }: { pending: Read<PendingCases>; navigate: Navigate }) {
  const [tab, setTab] = useState<typeof taskTabs[number]['id']>('department');
  const rows = pending.data?.rows.slice(0, 3) ?? [];
  return <section className="surface dashboard-panel" aria-labelledby="home-tasks">
    <header className="section-header"><h2 id="home-tasks">待处理</h2>
      {tab === 'department' && <PanelLink label="进入分案队列" choose={() => navigate(pendingDestination)} />}
    </header>
    <div className="dashboard-tabs"><Tabs items={taskTabs} value={tab} onChange={setTab} label="待处理视图" /></div>
    {tab === 'personal' ? <div className="dashboard-panel-state" role="region" aria-label="我的待办"><State icon={ClipboardList}>个人待办待接入</State></div>
      : <div className="dashboard-panel-state" role="region" aria-label="部门待分案">
        {pending.error ? <PanelError message={pending.error} retry={pending.retry} />
          : !pending.data ? <State icon={ClipboardList}>正在读取待分案案件…</State>
            : rows.length === 0 ? <State icon={ClipboardList}>当前部门暂无待分案案件</State>
              : <ul className="dashboard-activity">{rows.map(row => <li key={row.id}>
                <button onClick={() => navigate({ ...pendingDestination, item: row.id })}>
                  <span className="dashboard-icon gold"><BriefcaseBusiness size={15} aria-hidden="true" /></span>
                  <span className="dashboard-action-copy"><strong>{row.sourceId}</strong><small>{row.batch}</small></span>
                  <span className="pill amber">待分案</span><ChevronRight size={15} className="dashboard-arrow" aria-hidden="true" />
                </button>
              </li>)}</ul>}
      </div>}
  </section>;
}

function ActivityPanel({ client, navigate }: { client: Client; navigate: Navigate }) {
  const [tab, setTab] = useState<typeof activityTabs[number]['id']>('messages');
  const messages = useHomeData<Message[]>(client, '/messages?limit=4');
  const files = useHomeData<SharedFile[]>(client, tab === 'files' ? '/files?limit=4' : null);
  const rows = tab === 'files' ? files.data?.map(row => ({
    id: row.id, title: row.name, subtitle: row.uploader, createdAt: row.createdAt, icon: FileText,
  })) : messages.data?.slice().reverse().map(row => ({
    id: String(row.id), title: row.body, subtitle: row.sender, createdAt: row.createdAt, icon: MessageSquare,
  }));
  const state = tab === 'files' ? files : messages;

  return <section className="surface dashboard-panel" aria-labelledby="home-activity">
    <header className="section-header"><h2 id="home-activity">工作动态</h2>
      {tab === 'messages' && <PanelLink label="进入会话" choose={() => navigate({ module: 'messages' })} />}
      {tab === 'files' && <PanelLink label="浏览文件" choose={() => navigate({ module: 'files' })} />}
    </header>
    <div className="dashboard-tabs"><Tabs items={activityTabs} value={tab} onChange={setTab} label="工作动态视图" /></div>
    <div className="dashboard-panel-state" role="region" aria-label={activityTabs.find(item => item.id === tab)?.text}>
      {tab === 'notices' ? <State icon={Megaphone}>公司公告待接入</State>
        : state.error ? <PanelError message={state.error} retry={state.retry} />
          : !rows ? <State icon={tab === 'files' ? FileText : MessageSquare}>正在读取…</State>
            : rows.length === 0 ? <State icon={tab === 'files' ? FileText : MessageSquare}>{tab === 'files' ? '暂无部门上传文件' : '暂无部门消息'}</State>
              : <ul className="dashboard-activity">{rows.map(({ id, title, subtitle, icon: Icon, createdAt }) => <li key={id}>
                <button onClick={() => navigate({ module: tab, item: id })}>
                  <span className={'dashboard-icon ' + (tab === 'files' ? 'teal' : 'blue')}><Icon size={15} aria-hidden="true" /></span>
                  <span className="dashboard-action-copy"><strong title={title}>{title}</strong><small>{subtitle}</small></span>
                  <time dateTime={createdAt}>{displayTime(createdAt)}</time><ChevronRight size={15} className="dashboard-arrow" aria-hidden="true" />
                </button>
              </li>)}</ul>}
    </div>
  </section>;
}

function PanelLink({ label, choose }: { label: string; choose: () => void }) {
  return <button className="text-button push-end" onClick={choose}>{label}<ArrowRight size={15} aria-hidden="true" /></button>;
}

function PanelError({ message, retry }: { message: string; retry: () => void }) {
  return <Notice>{message} <button className="text-button" onClick={retry}>重试</button></Notice>;
}

function State({ icon: Icon, children }: { icon: Icon; children: string }) {
  return <p className="dashboard-status" role="status"><Icon size={17} aria-hidden="true" />{children}</p>;
}
