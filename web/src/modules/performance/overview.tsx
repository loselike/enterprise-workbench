import { useEffect, useState } from 'react';
import { ChartNoAxesColumnIncreasing, FileBarChart2, Percent, Wallet } from 'lucide-react';
import { errorText, money, type Client } from '../../api';
import { Empty, Notice } from '../../ui';
import './overview.css';

export type PerformanceSort = 'weight' | 'recovery';

type Month = {
  month: string; agentCount: number; principalCents: number; recoveredCents: number; commissionCents: number;
};
type Position = { agent: string; position: number; recoveredCents: number; recoveryBps: number; weightScore: number };
type Overview = { canViewDepartment: boolean; trend: Month[]; agents: string[]; ranking: Position[] };
const percent = new Intl.NumberFormat('zh-CN', { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Props = {
  client: Client; department: string; month: string; sort: PerformanceSort; agent: string;
  onMonth: (month: string) => void; onSort: (sort: PerformanceSort) => void; onAgent: (agent: string) => void;
  openDetails: (agent?: string) => void;
};

export default function PerformanceOverview({ client, department, month, sort, agent, onMonth, onSort, onAgent, openDetails }: Props) {
  const [revision, setRevision] = useState(0);
  const query = new URLSearchParams({ month, sort, agent }).toString();
  const [response, setResponse] = useState<{ query: string; revision: number; data?: Overview; error?: string }>();
  const active = response?.query === query && response.revision === revision ? response : undefined;
  const data = active?.data;
  const lastOptions = response?.data?.agents ?? [];

  useEffect(() => {
    if (!month) return;
    const controller = new AbortController();
    client.json<Overview>('/performance/overview?' + query, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setResponse({ query, revision, data: value }); })
      .catch(cause => { if (!controller.signal.aborted) setResponse({ query, revision, error: errorText(cause) }); });
    return () => controller.abort();
  }, [client, month, query, revision]);

  const selected = data?.trend.find(row => row.month === month);
  const populated = !!selected?.agentCount;

  return <div className="performance-overview">
    <header className="section-header scope-heading">
      <h2>月度业绩概览</h2>
      <span className="pill blue">{department}</span>
      <span className="pill amber">试运行快照</span><span className="muted">{month || '未选择数据月'}</span>
      <span className="muted push-end">站点与结案数据待接入</span>
    </header>
    <div className="toolbar pane-inset performance-filter overview-filters">
      <label className="inline-field">数据月<input type="month" min="1900-01" value={month} onChange={event => onMonth(event.target.value)} /></label>
      <label className="inline-field">业务员<select value={agent} onChange={event => onAgent(event.target.value)}>
        <option value="">全部业务员</option>
        {agent && !lastOptions.includes(agent) && <option value={agent}>{agent}</option>}
        {lastOptions.map(code => <option key={code}>{code}</option>)}
      </select></label>
      <label className="inline-field">排序<select value={sort} onChange={event => onSort(event.target.value as PerformanceSort)}>
        <option value="recovery">按回收率</option><option value="weight">按权重得分</option>
      </select></label>
    </div>
    {!month && <Empty>请选择数据月</Empty>}
    {month && !active && <Empty loading>正在读取业绩总览…</Empty>}
    {active?.error && <div className="pane-inset"><Notice>{active.error} <button className="text-button"
      onClick={() => setRevision(value => value + 1)}>重试</button></Notice></div>}
    {data && selected && <>
      <div className="overview-metrics" aria-label="所选数据月汇总">
        <Metric icon={FileBarChart2} name="委托金额" value={populated ? money(selected.principalCents) : '—'} />
        <Metric icon={ChartNoAxesColumnIncreasing} name="回收金额" value={populated ? money(selected.recoveredCents) : '—'} />
        <Metric icon={Percent} name="综合回收率" value={populated && selected.principalCents !== 0
          ? percent.format(selected.recoveredCents / selected.principalCents) : '—'} />
        <Metric icon={Wallet} name="佣金金额" value={populated && (data.canViewDepartment || agent) ? money(selected.commissionCents) : '—'} />
      </div>
      <div className="overview-panels">
        <section className="overview-panel" aria-label="回款趋势">
          <header className="section-header"><h3>回款趋势</h3><span className="muted push-end">近 6 个月</span></header>
          <Trend trend={data.trend} selected={month} choose={onMonth} />
        </section>
        <section className="overview-panel" aria-label="部门排名">
          <header className="section-header">
            <h3>{data.canViewDepartment ? '部门排名' : '本人排名'}</h3><span className="muted">{month}</span>
            {populated && <button className="text-button push-end" onClick={() => openDetails(agent || undefined)}>查看明细</button>}
          </header>
          <Ranking rows={data.ranking} sort={sort} openDetails={openDetails} />
          {populated && data.canViewDepartment && <div className="pane-inset muted overview-panel-note">{agent
            ? '按业务员查看其部门名次' : `本月有 ${selected.agentCount} 名业务员${selected.agentCount > data.ranking.length ? ` · 显示前 ${data.ranking.length} 条` : ''}`}</div>}
        </section>
      </div>
    </>}
  </div>;
}

function Metric({ icon: Icon, name, value }: { icon: typeof Wallet; name: string; value: string }) {
  return <div className="metric"><span className="result-icon"><Icon size={17} aria-hidden="true" /></span>
    <dl><dt>{name}</dt><dd>{value}</dd></dl></div>;
}

function Trend({ trend, selected, choose }: { trend: Month[]; selected: string; choose: (month: string) => void }) {
  if (!trend.some(row => row.agentCount)) return <Empty>这 6 个月暂无回款数据</Empty>;
  const amounts = trend.map(row => row.recoveredCents);
  const max = Math.max(0, ...amounts), min = Math.min(0, ...amounts);
  const range = max - min || 1;
  const zero = max === 0 && min === 0 ? 100 : 100 * max / range;
  return <ol className="overview-trend" aria-label="月度回款金额，选择可查看该月">
    {trend.map(row => {
      const value = row.agentCount ? money(row.recoveredCents) : '暂无';
      const height = Math.abs(row.recoveredCents) / range * 100;
      const top = row.recoveredCents >= 0 ? zero - height : zero;
      return <li key={row.month}>
        <button aria-label={row.month + ' 回款 ' + value} aria-current={row.month === selected ? 'date' : undefined}
          onClick={() => choose(row.month)}>
          <span className="overview-plot" aria-hidden="true">
            <span className="overview-zero" style={{ top: zero + '%' }} />
            {height > 0 && <span className={'overview-bar' + (row.recoveredCents < 0 ? ' negative' : '')}
              style={{ top: top + '%', height: height + '%' }} />}
          </span>
          <strong className="overview-month">{row.month}</strong>
          <span className="overview-amount" title={value}>{value}</span>
        </button>
      </li>;
    })}
  </ol>;
}

function Ranking({ rows, sort, openDetails }: { rows: Position[]; sort: PerformanceSort; openDetails: (agent: string) => void }) {
  if (!rows.length) return <Empty>所选数据月暂无排名</Empty>;
  return <div className="table-scroll"><table aria-label="业务员部门排名">
    <thead><tr><th scope="col">名次</th><th scope="col">业务员编号</th>
      <th scope="col" className="number">{sort === 'weight' ? '权重得分' : '回收率'}</th>
      <th scope="col" className="number">回收金额</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.agent}>
      <td>{row.position}</td>
      <td><button className="text-button" aria-label={'查看 ' + row.agent + ' 明细'} onClick={() => openDetails(row.agent)}>{row.agent}</button></td>
      <td className="number">{sort === 'weight' ? row.weightScore : percent.format(row.recoveryBps / 10000)}</td>
      <td className="number">{money(row.recoveredCents)}</td>
    </tr>)}</tbody>
  </table></div>;
}
