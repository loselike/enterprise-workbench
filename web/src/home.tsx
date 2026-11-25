import { useEffect, useState } from 'react';
import { ArrowRight, BriefcaseBusiness, ChartNoAxesColumnIncreasing, ChevronRight, ClipboardList, Coins,
  FileClock, FileUp, FolderOpen, Layers3, Megaphone, MessageSquare, Upload, UserRound, Wallet } from 'lucide-react';
import { defaultPerformanceMonth, displayTime, errorText, money, type Client } from './api';
import type { Destination } from './main';
import { Empty, Notice } from './ui';
import type { CaseRow, Message, SharedFile } from './workspace-tools';

type Read<T> = { data?: T; error?: string };
type PerformanceSummary = { rows: unknown[]; totals: { recoveredCents: number; commissionCents: number } };
type Link = { title: string; icon: typeof Wallet; color: string; destination: Destination };

const modules = [
  { title: '即时通讯', description: '部门会话 · 消息搜索', icon: MessageSquare, color: 'blue', destination: { module: 'messages' } },
  { title: '文件共享', description: '部门文件 · 上传下载', icon: FolderOpen, color: 'teal', destination: { module: 'files' } },
  { title: '案件管理', description: '案件导入 · 分案与追溯', icon: BriefcaseBusiness, color: 'gold', destination: { module: 'cases' } },
  { title: '业绩管理', description: '回收比例 · 佣金样例', icon: ChartNoAxesColumnIncreasing, color: 'purple', destination: { module: 'performance' } },
] satisfies (Link & { description: string })[];

const shortcuts = [
  { title: '案件导入', icon: FileUp, color: 'blue', destination: { module: 'cases', view: 'cases-import' } },
  { title: '分案处理', icon: UserRound, color: 'blue', destination: { module: 'cases', view: 'cases-unassigned' } },
  { title: '委案批次', icon: Layers3, color: 'blue', destination: { module: 'cases', view: 'cases-batches' } },
  { title: '上传文件', icon: Upload, color: 'teal', destination: { module: 'files', view: 'files-upload' } },
  { title: '佣金表', icon: Coins, color: 'gold', destination: { module: 'performance', view: 'performance-commission' } },
  { title: '导入历史', icon: FileClock, color: 'purple', destination: { module: 'performance', view: 'performance-history' } },
] satisfies Link[];

function useSummary<T>(client: Client, path: string): Read<T> {
  const [read, setRead] = useState<Read<T>>({});
  useEffect(() => {
    const controller = new AbortController();
    client.json<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setRead({ data });
    }).catch(cause => {
      if (!controller.signal.aborted) setRead({ error: errorText(cause) });
    });
    return () => controller.abort();
  }, [client, path]);
  return read;
}

export default function Home({ client, name, department, navigate }: {
  client: Client; name: string; department: string; navigate: (destination: Destination) => void;
}) {
  const messages = useSummary<Message[]>(client, '/messages');
  const files = useSummary<SharedFile[]>(client, '/files');
  const cases = useSummary<CaseRow[]>(client, '/cases');
  const performance = useSummary<PerformanceSummary>(client,
    '/performance?month=' + defaultPerformanceMonth + '&sort=recovery&page=1');
  const pending = cases.data?.filter(row => !row.assignee);
  const recentMessages = messages.data?.slice(-3).reverse() ?? [];
  const recentFiles = files.data?.slice(0, 3) ?? [];
  const recovered = performance.data?.rows.length ? money(performance.data.totals.recoveredCents) : '暂无';
  const commission = performance.data?.rows.length ? money(performance.data.totals.commissionCents) : '暂无';

  return <div className="dashboard">
    <section className="dashboard-welcome">
      <div><h2>你好，{name}</h2><p>{department} <span aria-hidden="true">·</span> 企业综合协同工作台</p></div>
    </section>
    <nav aria-label="四大业务模块快捷入口" className="dashboard-modules">
      {modules.map(({ title, description, icon: Icon, color, destination }) => <button className="surface dashboard-module" key={title}
        onClick={() => navigate(destination)}>
        <span className={'dashboard-icon ' + color}><Icon size={23} aria-hidden="true" /></span>
        <span className="dashboard-action-copy"><strong>{title}</strong><small>{description}</small></span>
        <ChevronRight size={17} className="dashboard-arrow" aria-hidden="true" />
      </button>)}
    </nav>
    <div className="dashboard-columns">
      <section className="surface dashboard-panel" aria-labelledby="home-todos">
        <header className="section-header"><h2 id="home-todos">我的待办</h2></header>
        <p className="dashboard-status"><ClipboardList size={17} aria-hidden="true" />个人待办待接入</p>
        <div className="dashboard-subhead"><h3>部门待分案</h3>
          <button className="text-button" onClick={() => navigate({ module: 'cases', view: 'cases-unassigned' })}>
            查看案件 <ArrowRight size={14} aria-hidden="true" />
          </button>
        </div>
        {cases.error && <div className="pane-inset"><Notice>{cases.error}</Notice></div>}
        {!cases.error && !pending && <p className="dashboard-status">正在读取案件…</p>}
        {pending?.length === 0 && <p className="dashboard-status">已载入案件中暂无待分案记录。</p>}
        <ul className="dashboard-activity">{pending?.slice(0, 3).map(row => <li key={row.id}>
          <button onClick={() => navigate({ module: 'cases', item: row.id })}>
            <span className="result-icon"><BriefcaseBusiness size={15} aria-hidden="true" /></span>
            <span className="dashboard-action-copy"><strong>{row.sourceId}</strong><small>{row.batch}</small></span>
            <span className="pill amber">未分配</span>
          </button>
        </li>)}</ul>
      </section>
      <section className="surface dashboard-panel" aria-label="业务概览">
        <header className="section-header"><h2>业务概览</h2><span className="overview-period">{defaultPerformanceMonth} · 业绩第 1 页</span></header>
        <div className="dashboard-stats">
          <Summary icon={BriefcaseBusiness} label="已载入案件" color="gold"
            value={cases.data?.length} error={cases.error} scope="当前部门" onClick={() => navigate({ module: 'cases' })} />
          <Summary icon={Wallet} label="回收金额" color="blue" value={performance.data ? recovered : undefined}
            error={performance.error} scope="当前页合计" onClick={() => navigate({ module: 'performance' })} />
          <Summary icon={Coins} label="佣金样例" color="purple" value={performance.data ? commission : undefined}
            error={performance.error} scope="当前页合计" onClick={() => navigate({ module: 'performance', view: 'performance-commission' })} />
        </div>
      </section>
      <section className="surface dashboard-panel" aria-labelledby="home-shortcuts">
        <header className="section-header"><h2 id="home-shortcuts">快捷操作</h2></header>
        <div className="dashboard-actions">
          {shortcuts.map(({ title, icon: Icon, color, destination }) => <button key={title} onClick={() => navigate(destination)}>
            <span className={'dashboard-icon ' + color}><Icon size={21} aria-hidden="true" /></span>
            <strong>{title}</strong>
          </button>)}
        </div>
      </section>
      <section className="surface dashboard-panel" aria-labelledby="home-notices">
        <header className="section-header"><h2 id="home-notices">公司公告</h2></header>
        <p className="dashboard-status"><Megaphone size={17} aria-hidden="true" />公司公告待接入</p>
        <div className="dashboard-subhead"><h3>近期部门消息</h3>
          <button className="text-button" onClick={() => navigate({ module: 'messages' })}>进入会话 <ArrowRight size={14} aria-hidden="true" /></button>
        </div>
        <ActivityState error={messages.error} pending={!messages.data} empty={recentMessages.length === 0} vacant="暂无部门消息" />
        <ul className="dashboard-activity">{recentMessages.map(row => <li key={row.id}>
          <button onClick={() => navigate({ module: 'messages', item: String(row.id) })}>
            <span className="avatar dashboard-avatar" aria-hidden="true">{row.sender.slice(-2)}</span>
            <span className="dashboard-action-copy"><strong>{row.body}</strong><small>{row.sender}</small></span>
            <time dateTime={row.createdAt}>{displayTime(row.createdAt)}</time>
          </button>
        </li>)}</ul>
      </section>
      {recentFiles.length > 0 && <section className="surface dashboard-panel dashboard-files" aria-labelledby="latest-files">
        <header className="section-header"><h2 id="latest-files">最近上传文件</h2>
          <button className="text-button push-end" onClick={() => navigate({ module: 'files' })}>浏览文件 <ArrowRight size={14} /></button>
        </header>
        <ul className="dashboard-activity">{recentFiles.map(row => <li key={row.id}>
          <button onClick={() => navigate({ module: 'files', item: row.id })}>
            <span className="result-icon"><FolderOpen size={16} aria-hidden="true" /></span>
            <span className="dashboard-action-copy"><strong>{row.name}</strong><small>{row.uploader}</small></span>
            <time dateTime={row.createdAt}>{displayTime(row.createdAt)}</time>
          </button>
        </li>)}</ul>
      </section>}
    </div>
  </div>;
}

function Summary({ icon: Icon, label, value, scope, color, error, onClick }: {
  icon: typeof Wallet; label: string; value?: string | number; scope: string; color: string; error?: string; onClick: () => void;
}) {
  return <button className="dashboard-stat" onClick={onClick}>
    <span className="dashboard-stat-top"><span className={'dashboard-icon ' + color}><Icon size={15} aria-hidden="true" /></span>
      <span>{label}</span></span>
    <strong>{error ? '读取失败' : value ?? '读取中…'}</strong>
    <small>{scope}</small>
  </button>;
}

function ActivityState({ pending, error, empty, vacant }: { pending: boolean; error?: string; empty: boolean; vacant: string }) {
  if (error) return <div className="pane-inset"><Notice>{error}</Notice></div>;
  if (pending) return <p className="dashboard-status">正在读取…</p>;
  return empty ? <Empty>{vacant}</Empty> : null;
}
