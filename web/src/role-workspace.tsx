import { useState, useCallback } from 'react';
import { useVisiblePolling } from './use-visible-polling';
import { money, errorText } from './api';
import type { CaseRow } from './workspace-tools';
import { Tabs } from './ui';
import { ActivityPanel, Announcements, PanelError } from './features/home/activity';
import { useHomeData } from './features/home/data';
import { CaseQueue, type OperationProps } from './features/home/queue';
import { Followups } from './features/home/followups';
import './role-workspace.css';

type Access = { key: string; admin: boolean; audit: boolean; assign: boolean; importCases: boolean; settlement: boolean; detail: boolean; cpms: boolean };
type Props = OperationProps & { department: string; month: string; onMonth: (month: string) => void };
type Stats = { pending: number; total: number; assignedToday: number; people: { name: string; assigned: number }[] };
type Overview = { trend: { month: string; agentCount: number; recoveredCents: number }[] };
const labels = { admin: '协同管理', manager: '分案工作台', finance: '业绩工作台', personal: '个人工作台' };
type Role = keyof typeof labels;
const day = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', weekday: 'long' });
const valid = (month: string) => /^(?:19\d\d|[2-9]\d{3})-(0[1-9]|1[012])$/.test(month);

function initialRole(key: string, roles: Role[]) {
  try {
    const value = localStorage.getItem(key);
    return roles.find(role => role === value) ?? roles[0];
  } catch { return roles[0]; }
}

export default function RoleWorkspace(props: Props) {
  const [access, setAccess] = useState<Access>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const current = await props.client.json<Access>('/home/access', { signal });
      if (!signal.aborted) { setAccess(current); setError(''); }
    } catch (cause) {
      if (!signal.aborted) { setError(errorText(cause)); setAccess(undefined); }
    }
  }, [props.client]);
  useVisiblePolling(load, 120000, { refresh: attempt });
  if (error) return <div className="home-stack"><PanelError message={error} retry={() => setAttempt(n => n + 1)} />
    <section className="surface"><header className="section-header"><h2>公司公告</h2></header><Announcements client={props.client} /></section></div>;
  if (!access) return <p className="home-note" role="status">正在确认工作台权限…</p>;
  return <Workspace {...props} access={access} key={JSON.stringify(access)} />;
}

const personalTabs = new WeakMap<OperationProps['client'], boolean>();

function Workspace({ access, ...props }: Props & { access: Access }) {
  const { client, navigate, department, month, onMonth } = props;
  const roles: Role[] = [];
  if (access.admin) roles.push('admin');
  if (access.assign) roles.push('manager');
  if (access.settlement || access.cpms || access.detail) roles.push('finance');
  roles.push('personal');
  if (access.audit && !access.admin) roles.push('admin');
  const storage = 'workbench.role.' + access.key;
  const [role, setRole] = useState(() => initialRole(storage, roles));
  const [personal, setPersonal] = useState(() => personalTabs.get(client) ?? false);
  function showPersonal(value: boolean) {
    personalTabs.set(client, value);
    setPersonal(value);
  }
  const [target, setTarget] = useState<CaseRow>();
  const manager = role === 'manager';
  const finance = role === 'finance';
  const admin = role === 'admin';
  const mine = !manager || personal;
  const stats = useHomeData<Stats>(client, manager ? '/cases/assignment-workspace' : null);
  const showMonth = finance || (manager && access.detail);
  const overview = useHomeData<Overview>(client, showMonth && valid(month) ?
    '/performance/overview?sort=recovery&month=' + month : null);
  const item = overview.data?.trend.find(row => row.month === month);
  const metrics: [string, number | undefined, () => void][] = [
    ['部门待分案', stats.data?.pending, () => showPersonal(false)],
    ['今日已分案', stats.data?.assignedToday, () => navigate({ module: 'cases', view: 'cases-assignment', caseMode: 'tasks' })],
    ['部门案件（分案库）', stats.data?.total, () => navigate({ module: 'cases', view: 'cases-assignment' })],
    ['可分案人员', stats.data?.people.length, () => navigate({ module: 'cases', view: 'cases-assignment' })],
  ];
  const actions = <>
    {access.importCases && <><button className="button" onClick={() => navigate({ module: 'cases', view: 'cases-import', caseMode: 'history' })}>案件导入记录</button>
      <button className={'button' + (stats.data?.pending === 0 ? ' primary' : '')} onClick={() => navigate({ module: 'cases', view: 'cases-import' })}>案件导入</button></>}
    {manager && <button className="button" onClick={() => navigate({ module: 'cases', view: 'cases-batches' })}>委案批次</button>}
  </>;
  const monthly = showMonth && <section className="surface">
    <header className="section-header"><h2>部门月度业绩</h2>
      <input aria-label="业务数据月" className="push-end" type="month" min="1900-01" max="9999-12" value={month} onChange={e => onMonth(e.target.value)} /></header>
    {overview.error ? <PanelError message={overview.error} retry={overview.retry} /> :
      <div className="home-note home-stack">{!valid(month) ? '请选择数据月' : !overview.data ? '正在读取业绩…' : !item?.agentCount ? '所选月份暂无业绩数据' :
        <><span>回收金额 · 试运行快照</span><strong className="home-figure">{money(item.recoveredCents)}</strong></>}
        {valid(month) && <button className="text-button" onClick={() => navigate({ module: 'performance', month })}>查看月度业绩 →</button>}</div>}
  </section>;
  return <div className="role-dashboard home-stack">
    <header className="home-head toolbar">
      {roles.length === 1 ? <h2>{labels[role]}</h2> : <select aria-label="切换工作台" value={role} onChange={e => {
        const next = e.target.value as Role;
        setRole(next); showPersonal(false); setTarget(undefined);
        try { localStorage.setItem(storage, next); } catch { /* In-memory choice still applies. */ }
      }}>{roles.map(r => <option key={r} value={r}>{labels[r]}</option>)}</select>}
      <span className="muted">{department}　{day.format(new Date())}</span>
      <div className="toolbar push-end">{!admin && !finance && actions}
        {finance && <button className="button" onClick={() => navigate({ module: 'performance', view: 'performance-commission', month: valid(month) ? month : undefined })}>佣金表（样例）</button>}
        {!manager && !finance && !admin && <button className="button" onClick={() => navigate({ module: 'files', view: 'files-upload' })}>上传文件</button>}
      </div>
    </header>
    {manager && (stats.error ? <PanelError message={stats.error} retry={stats.retry} /> :
      <section className="surface home-stats" aria-label="本部门分案概览">
        {metrics.map(([title, value, choose]) => <button key={title} onClick={choose}><span>{title}　›</span>
          <strong className="home-figure">{value?.toLocaleString() ?? '—'}</strong></button>)}
      </section>)}
    <div className="home-grid">
      <div className="home-stack">
        {admin ? <>
          <section className="surface"><header className="section-header"><h2>公司公告</h2></header><Announcements client={client} /></section>
          <section className="surface"><header className="section-header"><h2>管理入口</h2></header>
            {([['accounts', '用户与部门管理'], ['roles', '角色与权限'], ['configuration', '配置状态'], ['operations', '操作日志']] as const)
              .filter(([id]) => id === 'operations' ? access.audit : access.admin)
              .map(([id, text]) => <button className="home-entry" key={id} onClick={() => navigate({ module: 'admin', adminTab: id })}>{text}<span>›</span></button>)}
          </section></> : finance ? <>
            {(access.settlement || access.cpms) ? <Imports {...props} access={access} /> : monthly}
          </> : <>
          <section className="surface home-cases">
            <header className="section-header"><h2>{manager ? '案件队列' : '我的案件'}</h2>
              {manager && <button className="text-button push-end" onClick={() => navigate({ module: 'cases', view: 'cases-assignment', caseMode: 'tasks' })}>分案记录 →</button>}</header>
            {manager && <Tabs label="案件范围" items={[{ id: 'pending', text: '部门待分案' }, { id: 'mine', text: '我的案件' }]}
              value={mine ? 'mine' : 'pending'} onChange={tab => showPersonal(tab === 'mine')} />}
            <CaseQueue {...props} key={String(mine)} mine={mine} scope={access.key} remind={setTarget} />
          </section>
          {access.importCases && <CaseExceptions {...props} />}
        </>}
      </div>
      <div className="home-stack">
        <Followups {...props} compact={admin || finance} target={target} clear={() => setTarget(undefined)} />
        {finance && (access.settlement || access.cpms) && monthly}
        <ActivityPanel key={role} {...props} admin={admin} />
        {manager && monthly}
      </div>
    </div>
  </div>;
}

type Job = { id: string; filename: string; totalCount: number; successCount: number; kind: string; status: string };
type FileJob = { id: string; filename: string; total: number; success: number; withdrawn: boolean };
function Imports({ access, client, month, navigate }: Props & { access: Access }) {
  const tabs = [
    ...(access.settlement ? [{ id: 'history', text: '业绩导入历史' }] : []),
    ...(access.cpms ? [{ id: 'assignment', text: '委案导入' }, { id: 'repayment', text: '还款导入' }] : []),
  ];
  const [kind, setKind] = useState(tabs[0].id);
  const history = kind === 'history';
  const view = history ? 'performance-history' : kind === 'assignment' ? 'performance-assignments' : 'performance-repayments';
  const summary = useHomeData<{ imports: Job[] }>(client, history && valid(month) ? '/performance?sort=recovery&month=' + month : null);
  const files = useHomeData<{ items: FileJob[] }>(client, !history ? '/performance/cpms-imports/' + kind + '?page=1' : null);
  const open = (id?: string) => navigate({ module: 'performance', month: valid(month) ? month : undefined, view, item: id });
  const state = history ? summary : files;
  const records = history ? summary.data?.imports : files.data?.items.map(row => ({
    id: row.id, filename: row.filename, totalCount: row.total, successCount: row.success,
    kind: tabs.find(t => t.id === kind)?.text, status: row.withdrawn ? '已撤销' : row.success === row.total ? '已完成' : '有失败行',
  }));
  return <section className="surface">
    <header className="section-header"><h2>导入核对</h2><button className="button primary push-end" onClick={() => open()}>进入导入管理</button></header>
    <Tabs label="导入类型" items={tabs} value={kind} onChange={setKind} />
    <p className="home-note">{history ? '所选数据月 · ' + month : '最近导入文件 · 不限数据月'}</p>
    {state.error ? <PanelError message={state.error} retry={state.retry} /> : history && !valid(month) ? <p className="home-note">请选择数据月</p>
      : !records ? <p className="home-note">正在读取导入记录…</p> : !records.length ? <p className="home-note">暂无导入记录</p>
      : <div className="table-scroll"><table aria-label="导入结果"><thead><tr><th>文件</th><th>类型</th><th>状态</th><th>成功 / 总数</th><th>操作</th></tr></thead>
        <tbody>{records.map(row => <tr key={row.id}><td title={row.filename}>{row.filename}</td><td>{row.kind}</td>
          <td><span className={'pill ' + (row.status === '已完成' ? 'green' : 'amber')}>{row.status}</span></td>
          <td>{row.successCount} / {row.totalCount}</td><td><button className="text-button" onClick={() => open(row.id)}>
            {history ? '定位记录' : '查看明细'}</button></td></tr>)}</tbody></table></div>}
  </section>;
}

function CaseExceptions({ client, navigate }: OperationProps) {
  const [status, setStatus] = useState('partial');
  const data = useHomeData<{ items: { id: string; filename: string; total: number; succeeded: number }[] }>(client, '/cases/import-center/jobs?status=' + status);
  if (data.error) return <PanelError message={data.error} retry={data.retry} />;
  return <section className="surface"><header className="section-header"><h2>案件导入异常</h2>
    <select aria-label="导入结果" className="push-end" value={status} onChange={e => setStatus(e.target.value)}>
      <option value="partial">部分成功</option><option value="failed">全部失败</option></select></header>
    {!data.data ? <p className="home-note">正在读取…</p> : !data.data.items.length ? <p className="home-note">暂无匹配记录</p> :
      data.data.items.slice(0, 4).map(row => <button key={row.id} className="home-entry" onClick={() =>
        navigate({ module: 'cases', view: 'cases-import', caseMode: 'history', item: row.id })}>
        <span>{row.filename}</span><span>失败 {row.total - row.succeeded} 行 · 核对明细 →</span></button>)}
  </section>;
}
