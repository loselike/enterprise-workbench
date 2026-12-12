import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { type Client, defaultPerformanceMonth, downloadBlob, errorText, money } from './api';
import type { WorkbenchView } from './main';
import PerformanceOverview, { type PerformanceSort } from './modules/performance/overview';
import { collator, Empty, Notice, PageControls, SearchInput, SortHeading, Tabs, useRows } from './ui';

const PerformanceRules = lazy(() => import('./modules/performance/rules'));
const PerformanceImport = lazy(() => import('./modules/performance/import-snapshot'));
const CommissionSettlement = lazy(() => import('./modules/performance/settlement'));
const LegacyImports = lazy(() => import('./modules/performance/cpms-import'));

type Totals = { principalCents: number; recoveredCents: number; commissionCents: number };
type Row = Totals & { agent: string; recoveryBps: number; weightScore: number };
type ImportRow = { id: string; kind: string; filename: string; status: string; totalCount: number; successCount: number };
type Result = { canExport: boolean; canViewDepartment: boolean; totals: Totals & { weightScore: number }; currentPageRecoveryRate: string | null; rows: Row[]; imports: ImportRow[]; hasNext: boolean; page: number };
const percentage = (bps: number) => (bps / 100).toFixed(2) + '%';
const tabs = [
  { id: 'overview', text: '业绩总览' }, { id: 'ratio', text: '业务员比例' },
  { id: 'commission', text: '佣金表' }, { id: 'rules', text: '规则配置' }, { id: 'settlement', text: '佣金结算' }, { id: 'history', text: '导入历史' },
  { id: 'assignment', text: '委案导入' }, { id: 'repayment', text: '还款导入' },
] as const;
type Tab = typeof tabs[number]['id'];
const initialTabs: Partial<Record<WorkbenchView, Tab>> = {
  'performance-commission': 'commission',
  'performance-history': 'history',
  'performance-assignments': 'assignment',
  'performance-repayments': 'repayment',
};



type Department = { id: string; name: string };
type DepartmentOptions = { items: Department[]; current: string };

export default function Performance({ client, department, canSelectDepartment, initialView, initialMonth, initialJob }: {
  client: Client; department: string; canSelectDepartment: boolean; initialView?: WorkbenchView; initialMonth?: string; initialJob?: string;
}) {
  const [tab, setTab] = useState<Tab>((initialView && initialTabs[initialView]) || 'overview');
  const [month, setMonth] = useState(() => initialMonth ?? defaultPerformanceMonth());
  const [scope, setScope] = useState('');
  const [options, setOptions] = useState<DepartmentOptions>();
  const [scopeError, setScopeError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const selected = canSelectDepartment ? scope || options?.current || '' : '';
  const departmentName = options?.items.find(item => item.id === selected)?.name ?? department;
  const scopedClient = useMemo<Client>(() => {
    if (!canSelectDepartment || !scope) return client;
    const scoped = (path: string) => path + (path.includes('?') ? '&' : '?') + new URLSearchParams({ department: scope });
    return {
      json: (path, init) => client.json(scoped(path), init),
      blob: (path, init) => client.blob(scoped(path), init),
      revalidate: (path, etag, signal) => client.revalidate(scoped(path), etag, signal),
      download: (path, filename) => client.download(scoped(path), filename),
      upload: (path, file, signal, progress, headers) => client.upload(scoped(path), file, signal, progress, headers),
    };
  }, [client, canSelectDepartment, scope]);

  useEffect(() => {
    if (!canSelectDepartment) return;
    const controller = new AbortController();
    client.json<DepartmentOptions>('/performance/departments', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setOptions(data); setScopeError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setScopeError(errorText(cause)); });
    return () => controller.abort();
  }, [client, canSelectDepartment, attempt]);

  return <section className="surface" aria-label="业绩工作区">
    {canSelectDepartment && <div className="toolbar pane-inset performance-filter">
      {scopeError ? <Notice>{scopeError} <button className="text-button" onClick={() => setAttempt(value => value + 1)}>重试</button></Notice>
        : <label className="inline-field">业务部门<select value={selected} disabled={!options}
          onChange={event => setScope(event.target.value)}>
          {!options && <option value="">正在读取部门…</option>}
          {options?.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>}
    </div>}
    <PerformanceWorkspace initialJob={scope || !initialView || tab !== initialTabs[initialView] ? undefined : initialJob} key={scope} client={scopedClient} department={departmentName} month={month} setMonth={setMonth} tab={tab} setTab={setTab} />
  </section>;
}

function PerformanceWorkspace({ initialJob, client, department, month, setMonth, tab, setTab }: {
  client: Client; department: string; initialJob?: string; month: string; setMonth: (month: string) => void; tab: Tab; setTab: (tab: Tab) => void;
}) {
  const [sort, setSort] = useState<PerformanceSort>('recovery');
  const [page, setPage] = useState(1);
  const [agent, setAgent] = useState('');
  const [overviewAgent, setOverviewAgent] = useState('');
  const [detailAgent, setDetailAgent] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [importAccess, setImportAccess] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importedMonth, setImportedMonth] = useState<string>();
  const overview = tab === 'overview';
  const rules = tab === 'rules';
  const settlement = tab === 'settlement';
  const cpmsImport = tab === 'assignment' || tab === 'repayment';
  const report = !overview && !rules && !settlement && !cpmsImport;
  const commission = tab === 'commission';
  const rows = (result?.rows ?? []).filter(row => row.agent.toLowerCase().includes(agent.trim().toLowerCase()));

  useEffect(() => {
    if (!month || !report) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ month, sort, page: String(page), agent: detailAgent });
    client.json<Result>('/performance?' + query, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setResult(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, month, sort, page, revision, report, detailAgent]);

  useEffect(() => {
    if (tab !== 'history') return;
    const controller = new AbortController();
    client.json<{ canImport: boolean }>('/performance/import-access', { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setImportAccess(value.canImport); })
      .catch(() => { if (!controller.signal.aborted) setImportAccess(false); });
    return () => controller.abort();
  }, [client, tab]);

  async function exportReport() {
    setError('');
    setExporting(true);
    try {
      const query = new URLSearchParams({ month, sort, page: String(page), agent: detailAgent, match: agent,
        report: commission ? 'commission' : 'ratio', format: 'csv' });
      const blob = await client.blob('/performance?' + query);
      downloadBlob(blob, (commission ? '佣金明细' : '业务员比例') + '-' + month + '-当前页.csv');
    } catch (cause) { setError(errorText(cause)); } finally { setExporting(false); }
  }

  function resetResults() {
    setError('');
    setResult(null);
  }

  function updateSort(next: PerformanceSort) {
    if (next !== sort) {
      resetResults(); setSort(next); setPage(1);
    }
  }

  function updateMonth(next: string) {
    if (next !== month) {
      resetResults(); setMonth(next); setPage(1); setImportedMonth(undefined);
    }
  }

  function openDetails(code = '') {
    resetResults();
    setAgent('');
    setDetailAgent(code);
    setPage(1);
    setTab('ratio');
  }

  return <>
    <div className="module-tabs"><Tabs label="业绩管理视图" items={tabs} value={tab} onChange={next => {
      if (next === tab) return;
      setTab(next);
      setAgent('');
      if (detailAgent || !report || (next !== 'ratio' && next !== 'commission' && next !== 'history')) {
        resetResults(); setDetailAgent(''); setPage(1);
      }
    }} /></div>
    {cpmsImport ? <Suspense fallback={<Empty loading>正在打开明细导入…</Empty>}>
      <LegacyImports initialJob={initialJob} key={tab} kind={tab} client={client} department={department} />
    </Suspense> : overview ? <PerformanceOverview client={client} department={department} month={month} sort={sort} agent={overviewAgent}
      onMonth={updateMonth} onSort={updateSort} onAgent={setOverviewAgent} openDetails={openDetails} /> : rules ? <Suspense fallback={<Empty loading>正在打开规则配置…</Empty>}>
      <PerformanceRules client={client} department={department} />
    </Suspense> : settlement ? <Suspense fallback={<Empty loading>正在打开佣金结算…</Empty>}>
      <CommissionSettlement client={client} department={department} month={month} onMonth={updateMonth} />
    </Suspense> : <>
      {tab !== 'history' && <header className="section-header scope-heading">
        <h2>{commission ? '佣金金额' : '业务员比例'}</h2>
        <span className="pill blue">{department}</span>
        <span className="pill blue">{result?.canViewDepartment ? '部门明细' : '本人明细'}</span>
        <span className="muted">{month || '未选择数据月'}</span>
      </header>}
      <div className="toolbar pane-inset performance-filter">
        <label className="inline-field">数据月<input type="month" value={month} onChange={event => updateMonth(event.target.value)} /></label>
        {tab !== 'history' && <label className="inline-field">排序<select value={sort} onChange={event => updateSort(event.target.value as PerformanceSort)}>
          <option value="recovery">按回收率</option><option value="weight">按权重得分</option>
        </select></label>}
        {detailAgent && <button className="button" onClick={() => { resetResults(); setDetailAgent(''); setPage(1); }}>
          {detailAgent} · 清除业务员筛选</button>}
        {tab !== 'history' && !detailAgent && <SearchInput label="当前页业务员" value={agent} onChange={setAgent}
          placeholder="筛选当前页业务员" />}
        {tab !== 'history' && result?.canExport && <button className="button push-end" disabled={rows.length === 0 || exporting}
          onClick={() => void exportReport()}><Download size={16} />{agent.trim() ? '导出当前筛选结果 CSV' : '导出当前页 CSV'}</button>}
        {tab === 'history' && importAccess && <button className="button primary push-end" disabled={!month}
          onClick={() => { setImportedMonth(undefined); setShowImport(true); }}><Upload size={16} />导入月度业绩</button>}
      </div>
      {tab === 'history' && importedMonth === month && <div className="pane-inset"><Notice tone="success">月度业绩已入库</Notice></div>}
      {tab === 'history' && showImport && <Suspense fallback={<Empty loading>正在打开业绩导入…</Empty>}>
        <PerformanceImport key={month} client={client} month={month} department={department} close={() => setShowImport(false)}
          imported={() => { setShowImport(false); setImportedMonth(month); resetResults(); setRevision(value => value + 1); }} />
      </Suspense>}
      {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => {
        resetResults(); setRevision(value => value + 1);
      }}>重试</button></Notice></div>}
      {!month && <Empty>请选择数据月</Empty>}
      {month && !result && !error && <Empty loading>正在读取该月数据…</Empty>}
      {result && tab === 'history' && <ImportHistory initialJob={initialJob} rows={result.imports} />}
      {result && tab !== 'history' && <>
        <div className="table-scroll"><table aria-label={commission ? '佣金金额' : '业务员比例'}>
          <thead><tr><th scope="col">业务员编号</th><th scope="col" className="number">委托金额</th>
            <th scope="col" className="number">回收金额</th>
            <SortHeading numeric order={sort === 'recovery' ? 'descending' : undefined} onClick={() => updateSort('recovery')}>回收比例</SortHeading>
            <SortHeading numeric order={sort === 'weight' ? 'descending' : undefined} onClick={() => updateSort('weight')}>权重得分</SortHeading>
            {commission && <th scope="col" className="number">佣金金额</th>}
          </tr></thead>
          <tbody>{rows.map(row => <tr key={row.agent}>
            <td className="reference">{row.agent}</td>
            <td className="number">{money(row.principalCents)}</td><td className="number">{money(row.recoveredCents)}</td>
            <td className="number">{percentage(row.recoveryBps)}</td><td className="number">{row.weightScore}</td>
            {commission && <td className="number">{money(row.commissionCents)}</td>}
          </tr>)}</tbody>
          {result.rows.length > 0 && <tfoot><tr>
            <th scope="row">{agent.trim() ? '当前页合计（筛选前）' : '当前页合计'}</th>
            <td className="number">{money(result.totals.principalCents)}</td>
            <td className="number">{money(result.totals.recoveredCents)}</td>
            <td className="number">{commission ? '—' : result.currentPageRecoveryRate ?? '—'}</td>
            <td className="number">{commission ? '—' : result.totals.weightScore}</td>
            {commission && <td className="number">{money(result.totals.commissionCents)}</td>}
          </tr></tfoot>}
        </table></div>
        {rows.length === 0 && <Empty>{agent.trim() ? '当前页没有匹配业务员' : '该月份暂无业绩数据'}</Empty>}
        <PageControls page={page} canNext={result.hasNext} onPage={next => { resetResults(); setPage(next); }}>
          当前页显示 {rows.length} 条
        </PageControls>
      </>}
    </>}
  </>;
}

function ImportHistory({ rows, initialJob }: { rows: ImportRow[]; initialJob?: string }) {
  const [filter, setFilter] = useState(initialJob ?? '');
  const [kind, setKind] = useState('');
  const needle = filter.trim().toLowerCase();
  const data = rows.filter(row => (!kind || row.kind === kind) &&
    (row.filename.toLowerCase().includes(needle) || row.id.toLowerCase().includes(needle)));
  const table = useRows(data, 'id' as 'id' | 'filename',
    (a, b, key) => collator.compare(a[key], b[key]));

  return <>
    <div className="section-header"><h2>业绩导入历史</h2></div>
    <div className="toolbar pane-inset">
      <SearchInput label="搜索导入任务" value={filter} onChange={value => { setFilter(value); table.setPage(1); }}
        placeholder="任务号或文件名" />
      <select aria-label="导入类型" value={kind} onChange={event => { setKind(event.target.value); table.setPage(1); }}>
        <option value="">全部类型</option><option value="委案">委案</option><option value="还款">还款</option><option value="月度汇总">月度汇总</option>
      </select>
    </div>
    <div className="table-scroll"><table aria-label="业绩导入历史">
      <thead><tr><SortHeading order={table.order('id')} onClick={() => table.sort('id')}>任务</SortHeading><th scope="col">类型</th>
        <SortHeading order={table.order('filename')} onClick={() => table.sort('filename')}>文件</SortHeading>
        <th scope="col">处理状态</th><th scope="col">成功 / 总数</th></tr></thead>
      <tbody>{table.rows.map(row => <tr key={row.id}><td className="reference">{row.id}</td><td>{row.kind}</td><td>{row.filename}</td>
        <td><span className={'pill ' + (row.status === '已完成' ? 'green' : row.status === '部分成功' ? 'amber' : 'red')}>{row.status}</span></td>
        <td>{row.successCount} / {row.totalCount}</td></tr>)}</tbody>
    </table></div>
    {data.length === 0 && <Empty>暂无匹配导入记录</Empty>}
    <PageControls page={table.page} onPage={table.setPage} canNext={table.canNext}>共 {data.length} 条记录</PageControls>
  </>;
}
