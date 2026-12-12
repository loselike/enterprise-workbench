import { useEffect, useState, type FormEvent } from 'react';
import { Download, Layers3, ListChecks, UserRound, X } from 'lucide-react';
import { type Client, displayTime, errorText, postJSON } from '../../api';
import { Empty, Modal, Notice, PAGE_SIZE, PageControls, SearchInput, Tabs } from '../../ui';
import type { CaseRow } from '../../workspace-tools';
import './assignment-workspace.css';

type Person = { code: string; name: string; assigned: number };
type Summary = { total: number; pending: number; assignedToday: number; people: Person[] };
type Mode = 'batch' | 'roster';
type PlanRow = { caseId: string; assignee: string; sourceId?: string; serial?: string; batch?: string; previous?: string; line?: number; error?: string };
type Plan = { mode: Mode; requestId: string; rows: PlanRow[] };
type CasePage = { rows: CaseRow[]; page: number; total: number };
type TaskRow = { id: string; mode: string; actor: string; at: string; total: number };
type TaskDetail = Omit<TaskRow, 'total'> & {
  rows: { caseId: string; sourceId: string; serial: string; previous: string; assignee: string; current: string; at: string }[];
  hasNext: boolean;
};

const tabs = [
  { id: 'queue', text: '待分案' }, { id: 'roster', text: '按名单分案' }, { id: 'tasks', text: '分案记录' }, { id: 'rules', text: '自动分案规则' },
] as const;
type Tab = typeof tabs[number]['id'];
const modeLabels: Record<string, string> = { batch: '批量分案', roster: '名单分案', manual: '手工分案', historical: '历史记录' };
const assignmentLimit = 50;

export default function AssignmentWorkspace({ initialTasks, initialBatch, initialQuery, client, revision, changed, openCase }: {
  initialTasks?: boolean; initialBatch?: string; initialQuery?: string; client: Client; revision: number; changed: () => void; openCase: (id: string) => void;
}) {
  const [tab, setTab] = useState<Tab>(initialTasks ? 'tasks' : 'queue');
  const [summary, setSummary] = useState<Summary>();
  const [error, setError] = useState('');
  const [plan, setPlan] = useState<Plan>();
  const [task, setTask] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    client.json<Summary>('/cases/assignment-workspace', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setSummary(data); setError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, revision]);

  function confirmPlan(mode: Mode, rows: PlanRow[]) {
    setPlan({ mode, rows, requestId: crypto.randomUUID() });
  }

  return <section className="assignment-workspace" aria-label="分案管理">
    <div className="module-tabs"><Tabs label="分案管理视图" items={tabs} value={tab} onChange={setTab} /></div>
    <div className="pane-inset assignment-metrics">
      {[
        { label: '待分案', value: summary?.pending, icon: Layers3 },
        { label: '今日分案案件', value: summary?.assignedToday, icon: ListChecks },
        { label: '本部门案件', value: summary?.total, icon: Layers3 },
        { label: '可分案人员', value: summary?.people.length, icon: UserRound },
      ].map(({ label, value, icon: Icon }) => <div className="assignment-metric" key={label}>
        <span className="result-icon"><Icon size={17} aria-hidden="true" /></span>
        <div><small>{label}</small><strong>{value ?? '—'}</strong></div>
      </div>)}
    </div>
    {(error || notice) && <div className="pane-inset assignment-notice">
      {notice && <Notice tone="success">{notice}</Notice>}{error && <Notice>{error}</Notice>}
    </div>}
    {tab === 'queue' && <div className="assignment-split">
      <AssignmentQueue initialBatch={initialBatch} initialQuery={initialQuery} client={client} revision={revision} people={summary?.people ?? []} preview={rows => confirmPlan('batch', rows)} />
      <aside className="detail-pane" aria-label="人员负载">
        <header className="detail-header"><h3>人员负载</h3></header>
        <div className="detail-body">
          <p className="muted">按当前归属统计本部门案件</p>
          {summary && <dl className="facts assignment-load">
            {summary.people.map(person => <div key={person.code}><dt>{person.name}</dt><dd>{person.assigned} 件</dd></div>)}
          </dl>}
          {!!summary && !summary.people.length && <Empty>暂无可分案人员</Empty>}
        </div>
      </aside>
    </div>}
    {tab === 'roster' && <AssignmentRoster client={client} preview={rows => confirmPlan('roster', rows)} />}
    {tab === 'tasks' && <AssignmentTasks client={client} selected={task} select={setTask} openCase={openCase} />}
    {tab === 'rules' && <div className="pane-inset assignment-rule-status">
      <h3>自动分案规则待核验</h3>
      <p className="muted">自动分案以 CCDS 核验结果为准。当前待确认候选人员资格、权重、按件或按金额均衡、优先级、单人上限及并发保护。</p>
      <button className="button" onClick={() => setTab('queue')}>查看待分案案件</button>
    </div>}
    {plan && <AssignmentPreview client={client} plan={plan} close={() => setPlan(undefined)} onCommitted={(id, total) => {
      setPlan(undefined); setTask(id); setTab('tasks'); setNotice('已完成分案，共 ' + total + ' 件。'); changed();
    }} />}
  </section>;
}

function AssignmentQueue({ initialBatch = "", initialQuery = "", client, revision, people, preview }: {
  initialBatch?: string; initialQuery?: string;
  client: Client; revision: number; people: Person[]; preview: (rows: PlanRow[]) => void;
}) {
  const [search, setSearch] = useState(initialQuery);
  const [batch, setBatch] = useState(initialBatch);
  const [filters, setFilters] = useState({ q: initialQuery, batch: initialBatch });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [assignee, setAssignee] = useState('');
  const [reading, setReading] = useState(false);
  const [data, setData] = useState<CasePage>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const query = new URLSearchParams({ ...filters, ownership: 'unassigned', page: String(page) }).toString();

  useEffect(() => {
    const controller = new AbortController();
    client.json<CasePage>('/cases/workspace?' + query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, query, revision, attempt]);

  function searchQueue(event: FormEvent) {
    event.preventDefault();
    const next = { q: search.trim(), batch: batch.trim() };
    setSelected([]); setData(undefined); setError(''); setPage(1); setFilters(next); setAttempt(value => value + 1);
  }

  async function prepare() {
    setReading(true); setError('');
    try {
      const rows = await client.json<PlanRow[]>('/cases/assignment-tasks/preview', postJSON({
        mode: 'batch', items: selected.map(caseId => ({ caseId, assignee })),
      }));
      preview(rows);
    } catch (cause) { setError(errorText(cause)); }
    finally { setReading(false); }
  }

  const current = data?.rows ?? [];
  const allPage = current.length > 0 && current.every(row => selected.includes(row.id));
  return <div className="record-list">
    <form className="toolbar pane-inset" onSubmit={searchQueue}>
      <SearchInput label="搜索待分案案件" value={search} onChange={setSearch} placeholder="案件 ID、序列号或批次号" />
      <input aria-label="待分案委案批次" value={batch} onChange={e => setBatch(e.target.value)} placeholder="完整委案批次号" />
      <button className="button">查询</button>
    </form>
    <div className="toolbar pane-inset assignment-selection">
      <span aria-live="polite">已选 {selected.length} / {assignmentLimit} 件</span>
      <button className="text-button" disabled={!selected.length} onClick={() => setSelected([])}>清空选中</button>
      <select aria-label="批量分配给" value={assignee} onChange={event => setAssignee(event.target.value)}>
        <option value="">选择本部门员工</option>
        {people.map(person => <option key={person.code} value={person.code}>{person.name === person.code ? person.code : person.name + ' · ' + person.code}</option>)}
      </select>
      <button className="button primary" disabled={reading || !selected.length || !assignee}
        onClick={() => void prepare()}>{reading ? '读取预览…' : '预览批量分案'}</button>
    </div>
    {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
    <div className="table-scroll"><table aria-label="待分案案件">
      <thead><tr><th><input type="checkbox" aria-label="选择本页待分案案件" checked={allPage}
        disabled={!current.length || (!allPage && selected.length + current.filter(row => !selected.includes(row.id)).length > assignmentLimit)}
        onChange={() => setSelected(previous => allPage
          ? previous.filter(id => !current.some(row => row.id === id))
          : [...new Set([...previous, ...current.map(row => row.id)])])} /></th>
        <th scope="col">原案件 ID</th><th scope="col">个案序列号</th><th scope="col">委案批次</th></tr></thead>
      <tbody>{current.map(row => <tr key={row.id}>
        <td><input type="checkbox" aria-label={'选择 ' + row.sourceId} checked={selected.includes(row.id)}
          disabled={selected.length >= assignmentLimit && !selected.includes(row.id)}
          onChange={() => setSelected(previous => previous.includes(row.id) ? previous.filter(id => id !== row.id) : [...previous, row.id])} /></td>
        <td>{row.sourceId}</td><td>{row.serial}</td><td title={row.batch}><span className="cell-long">{row.batch}</span></td>
      </tr>)}</tbody>
    </table></div>
    {!data && !error && <Empty loading>正在读取待分案案件…</Empty>}
    {data?.total === 0 && <Empty>暂无匹配待分案案件</Empty>}
    {data && <PageControls page={data.page} onPage={next => { setData(undefined); setError(''); setPage(next); }}
      canNext={data.page * PAGE_SIZE < data.total}>共 {data.total} 件待分案</PageControls>}
  </div>;
}

function AssignmentRoster({ client, preview }: { client: Client; preview: (rows: PlanRow[]) => void }) {
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function prepare(event: FormEvent) {
    event.preventDefault();
    if (!file) return;
    setBusy(true); setError('');
    try {
      preview(await client.json<PlanRow[]>('/cases/assignment-roster/preview', { method: 'POST', body: file }));
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <form className="pane-inset assignment-rule-status" aria-label="上传分案名单" onSubmit={prepare}>
    <h3>按名单分案</h3>
    <p className="muted">模板列为个案序列号、员工编号。每次可预览最多 50 行 XLSX 名单，单个文件限 1 MB。</p>
    <div className="toolbar">
      <button type="button" className="button" onClick={() => void client.download('/cases/assignment-roster/template', '分案名单模板.xlsx')
        .catch(cause => setError(errorText(cause)))}><Download size={16} />下载分案名单模板</button>
      <input aria-label="选择分案名单" type="file" accept=".xlsx" onChange={event => setFile(event.target.files?.[0])} />
      <button className="button primary" disabled={!file || busy}>{busy ? '校验中…' : '校验并预览'}</button>
    </div>
    {error && <Notice>{error}</Notice>}
  </form>;
}

function AssignmentPreview({ client, plan, close, onCommitted }: {
  client: Client; plan: Plan; close: () => void; onCommitted: (id: string, total: number) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const invalid = plan.rows.filter(row => row.error).length;
  async function submit() {
    setBusy(true); setError('');
    try {
      const task = await client.json<{ taskId: string; total: number }>('/cases/assignment-tasks', postJSON({
        mode: plan.mode, requestId: plan.requestId, items: plan.rows.map(({ caseId, assignee }) => ({ caseId, assignee })),
      }));
      onCommitted(task.taskId, task.total);
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }

  return <Modal title="分案结果预览" close={() => { if (!busy) close(); }}>
    <div className="pane-inset assignment-preview">
      <p aria-live="polite">共 {plan.rows.length} 件，{invalid ? invalid + ' 件需修正' : '全部待分配'}</p>
      <div className="table-scroll"><table aria-label="分案预览明细"><thead><tr>
        <th scope="col">案件 / 序列号</th><th scope="col">当前归属</th><th scope="col">拟分配给</th><th scope="col">校验结果</th>
      </tr></thead><tbody>{plan.rows.map((row, index) => <tr key={row.line ?? index}>
        <td>{row.line ? <small>第 {row.line} 行 </small> : null}{row.sourceId || row.serial || '—'}</td>
        <td>{row.previous || '—'}</td><td>{row.assignee || '—'}</td><td>{row.error || '可分配'}</td>
      </tr>)}</tbody></table></div>
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions"><button className="button" disabled={busy} onClick={close}>返回修改</button>
        <button className="button primary" disabled={busy || invalid > 0} onClick={() => void submit()}>
          {busy ? '分案中…' : '确认执行分案'}
        </button>
      </div>
    </div>
  </Modal>;
}

function AssignmentTasks({ client, selected, select, openCase }: {
  client: Client; selected: string; select: (id: string) => void; openCase: (id: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ rows: TaskRow[]; hasNext: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ q: query, page: String(page) });
    client.json<{ rows: TaskRow[]; hasNext: boolean }>('/cases/assignment-tasks?' + params, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult(data); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, query, page, attempt]);

  return <div className={'assignment-task-layout' + (selected ? ' with-task' : '')}>
    <div className="record-list">
      <form className="toolbar pane-inset" onSubmit={event => {
        event.preventDefault();
        setError(''); setResult(undefined); setQuery(search.trim()); setPage(1); setAttempt(value => value + 1);
      }}>
        <SearchInput label="搜索分案任务或案件" value={search} onChange={setSearch} placeholder="任务编号、案件 ID 或序列号" />
        <button className="button">查询</button>
      </form>
      {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
      <div className="table-scroll"><table className="assignment-task-table" aria-label="分案任务记录"><thead><tr>
        <th scope="col">任务编号</th><th scope="col">方式</th><th scope="col">操作人</th><th scope="col">分案时间</th><th scope="col">案件数</th>
      </tr></thead><tbody>{result?.rows.map(task => <tr className={selected === task.id ? 'selected-row' : undefined} key={task.id}>
        <td><button className="text-button" title={task.id} aria-pressed={selected === task.id} onClick={() => select(task.id)}>{task.id}</button></td>
        <td>{modeLabels[task.mode] ?? task.mode}</td><td>{task.actor || '—'}</td><td>{displayTime(task.at)}</td><td>{task.total}</td>
      </tr>)}</tbody></table></div>
      {!result && !error && <Empty loading>正在读取分案任务…</Empty>}
      {result?.rows.length === 0 && <Empty>暂无匹配分案任务</Empty>}
      {result && <PageControls page={page} onPage={next => { setResult(undefined); setError(''); setPage(next); }} canNext={result.hasNext}>分案任务</PageControls>}
    </div>
    {selected && <TaskDetails key={selected} client={client} id={selected} close={() => select('')} openCase={openCase} />}
  </div>;
}

function TaskDetails({ client, id, close, openCase }: { client: Client; id: string; close: () => void; openCase: (id: string) => void }) {
  const [detail, setDetail] = useState<TaskDetail>();
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  useEffect(() => {
    const controller = new AbortController();
    client.json<TaskDetail>('/cases/assignment-tasks/' + encodeURIComponent(id) + '?page=' + page, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setDetail(data); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, id, page]);

  return <aside className="detail-pane assignment-details" aria-label="分案任务详情">
    <header className="detail-header"><h3>分案任务详情</h3>
      <button className="icon-button" aria-label="关闭分案任务详情" onClick={close}><X size={17} /></button></header>
    {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
    {!detail && !error && <Empty loading>正在读取分案明细…</Empty>}
    {detail && <>
      <div className="pane-inset assignment-task-summary">
        <strong>{detail.id}</strong><small>{modeLabels[detail.mode]} · {detail.actor || '操作人未记录'} · {displayTime(detail.at)}</small>
      </div>
      <div className="table-scroll"><table aria-label="分案任务案件明细"><thead><tr>
        <th scope="col">案件 / 序列号</th><th scope="col">分案前</th><th scope="col">本次归属</th><th scope="col">当前归属</th>
      </tr></thead><tbody>{detail.rows.map((row, index) => <tr key={row.caseId + ':' + index}>
        <td><button className="text-button" onClick={() => openCase(row.caseId)}>{row.sourceId}</button><small>{row.serial}</small><small><time dateTime={row.at}>{displayTime(row.at)}</time></small></td>
        <td>{row.previous || '未分配'}</td><td>{row.assignee}</td><td>{row.current || '未分配'}</td>
      </tr>)}</tbody></table></div>
      {(page > 1 || detail.hasNext) && <PageControls page={page} onPage={next => { setDetail(undefined); setError(''); setPage(next); }}
        canNext={detail.hasNext}>分案明细</PageControls>}
    </>}
  </aside>;
}
