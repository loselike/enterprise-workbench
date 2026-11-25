import { useEffect, useState } from 'react';
import { ChartNoAxesColumnIncreasing, Download, FileBarChart2, Wallet } from 'lucide-react';
import { type Client, defaultPerformanceMonth, downloadBlob, errorText, money } from './api';
import type { WorkbenchView } from './main';
import { collator, Empty, Notice, PageControls, SearchInput, SortHeading, Tabs, useRows } from './ui';

type Totals = { principalCents: number; recoveredCents: number; commissionCents: number };
type Row = Totals & { agent: string; recoveryBps: number; weightScore: number };
type ImportRow = { id: string; kind: string; filename: string; status: string; totalCount: number; successCount: number };
type Result = { totals: Totals; rows: Row[]; imports: ImportRow[]; hasNext: boolean; page: number };
const percentage = (bps: number) => (bps / 100).toFixed(2) + '%';
const tabs = [
  { id: 'overview', text: '业绩总览' }, { id: 'ratio', text: '业务员比例' },
  { id: 'commission', text: '佣金表' }, { id: 'history', text: '导入历史' },
] as const;
type Tab = typeof tabs[number]['id'];
type Sort = 'weight' | 'recovery';

function csvCell(value: string | number) {
  if (typeof value === 'number') return String(value);
  const text = /^[\s]*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

function exportRows(rows: Row[], month: string, commission: boolean) {
  const headers = commission ? ['业务员', '回收金额（元）', '佣金样例（元）']
    : ['业务员', '委托金额（元）', '回收金额（元）', '回收比例', '权重得分'];
  const data = rows.map(row => commission ? [row.agent, row.recoveredCents / 100, row.commissionCents / 100]
    : [row.agent, row.principalCents / 100, row.recoveredCents / 100, percentage(row.recoveryBps), row.weightScore]);
  const csv = [headers, ...data].map(line => line.map(csvCell).join(',')).join('\r\n');
  downloadBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }),
    (commission ? '佣金样例' : '业务员比例') + '-' + month + '-当前页.csv');
}

export default function Performance({ client, initialView }: { client: Client; initialView?: WorkbenchView }) {
  const [tab, setTab] = useState<Tab>(initialView === 'performance-commission' ? 'commission' : initialView === 'performance-history' ? 'history' : 'overview');
  const [month, setMonth] = useState(defaultPerformanceMonth);
  const [sort, setSort] = useState<Sort>('recovery');
  const [page, setPage] = useState(1);
  const [agent, setAgent] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const commission = tab === 'commission';
  const rows = (result?.rows ?? []).filter(row => row.agent.toLowerCase().includes(agent.trim().toLowerCase()));

  useEffect(() => {
    if (!month) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ month, sort, page: String(page) });
    client.json<Result>('/performance?' + query, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setResult(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, month, sort, page, revision]);

  function resetResults() {
    setError('');
    setResult(null);
  }

  function updateSort(next: Sort) {
    if (next !== sort) {
      resetResults(); setSort(next); setPage(1);
    }
  }

  return <section className="surface" aria-label="业绩工作区">
    <div className="module-tabs"><Tabs label="业绩管理视图" items={tabs} value={tab} onChange={next => { setTab(next); setAgent(''); }} /></div>
    <div className="toolbar pane-inset performance-filter">
      <label className="inline-field">数据月<input type="month" value={month} onChange={event => {
        resetResults(); setMonth(event.target.value); setPage(1);
      }} /></label>
      {tab !== 'history' && <label className="inline-field">排序<select value={sort} onChange={event => updateSort(event.target.value as Sort)}>
        <option value="recovery">按回收率</option><option value="weight">按权重得分</option>
      </select></label>}
      {tab !== 'overview' && tab !== 'history' && <SearchInput label="当前页业务员" value={agent} onChange={setAgent}
        placeholder="筛选当前页业务员" />}
      {tab !== 'history' && <button className="button push-end" disabled={rows.length === 0}
        onClick={() => exportRows(rows, month, commission)}><Download size={16} />导出当前页 CSV</button>}
    </div>
    {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => {
      resetResults(); setRevision(value => value + 1);
    }}>重试</button></Notice></div>}
    {!month && <Empty>请选择数据月</Empty>}
    {month && !result && !error && <Empty loading>正在读取该月数据…</Empty>}
    {result && tab === 'overview' && <div className="summary-strip">
      <Metric icon={FileBarChart2} name="当前页委托金额" value={money(result.totals.principalCents)} />
      <Metric icon={ChartNoAxesColumnIncreasing} name="当前页回收金额" value={money(result.totals.recoveredCents)} />
      <Metric icon={Wallet} name="当前页佣金样例" value={money(result.totals.commissionCents)} />
    </div>}
    {result && tab === 'history' && <ImportHistory rows={result.imports} />}
    {result && tab !== 'history' && <>
      <header className="section-header"><h2>{commission ? '佣金样例' : '业务员比例'}</h2>
        {commission && <span className="pill amber">测试数据</span>}
      </header>
      <div className="table-scroll"><table aria-label={commission ? '佣金样例' : '业务员比例'}>
        <thead><tr><th scope="col">业务员编号</th><th scope="col" className="number">委托金额</th>
          <th scope="col" className="number">回收金额</th>
          <SortHeading order={sort === 'recovery' ? 'descending' : undefined} onClick={() => updateSort('recovery')}>回收比例</SortHeading>
          <SortHeading order={sort === 'weight' ? 'descending' : undefined} onClick={() => updateSort('weight')}>权重得分</SortHeading>
          {(commission || tab === 'overview') && <th scope="col" className="number">佣金样例</th>}
        </tr></thead>
        <tbody>{rows.map(row => <tr key={row.agent}>
          <td className="reference">{row.agent}</td>
          <td className="number">{money(row.principalCents)}</td><td className="number">{money(row.recoveredCents)}</td>
          <td>{percentage(row.recoveryBps)}</td><td>{row.weightScore}</td>
          {(commission || tab === 'overview') && <td className="number">{money(row.commissionCents)}</td>}
        </tr>)}</tbody>
        {result.rows.length > 0 && <tfoot><tr>
          <th scope="row">{agent.trim() ? '当前页合计（筛选前）' : '当前页合计'}</th>
          <td className="number">{money(result.totals.principalCents)}</td>
          <td className="number">{money(result.totals.recoveredCents)}</td><td>—</td><td>—</td>
          {(commission || tab === 'overview') && <td className="number">{money(result.totals.commissionCents)}</td>}
        </tr></tfoot>}
      </table></div>
      {rows.length === 0 && <Empty>{agent.trim() ? '当前页没有匹配业务员' : '该月份暂无业绩数据'}</Empty>}
      <PageControls page={page} canNext={result.hasNext} onPage={next => { resetResults(); setPage(next); }}>
        当前页显示 {rows.length} 条
      </PageControls>
    </>}
  </section>;
}

function Metric({ icon: Icon, name, value }: { icon: typeof Wallet; name: string; value: string }) {
  return <div className="metric"><span className="result-icon"><Icon size={17} /></span>
    <dl><dt>{name}</dt><dd>{value}</dd></dl></div>;
}

function ImportHistory({ rows }: { rows: ImportRow[] }) {
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState('');
  const needle = filter.trim().toLowerCase();
  const data = rows.filter(row => (!kind || row.kind === kind) &&
    (row.filename.toLowerCase().includes(needle) || row.id.toLowerCase().includes(needle)));
  const table = useRows(data, 'id' as 'id' | 'filename',
    (a, b, key) => collator.compare(a[key], b[key]));

  return <>
    <div className="section-header"><h2>委案与还款导入历史</h2></div>
    <div className="toolbar pane-inset">
      <SearchInput label="搜索导入任务" value={filter} onChange={value => { setFilter(value); table.setPage(1); }}
        placeholder="任务号或文件名" />
      <select aria-label="导入类型" value={kind} onChange={event => { setKind(event.target.value); table.setPage(1); }}>
        <option value="">全部类型</option><option value="委案">委案</option><option value="还款">还款</option>
      </select>
    </div>
    <div className="table-scroll"><table aria-label="委案与还款导入历史">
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
