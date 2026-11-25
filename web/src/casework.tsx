import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, BriefcaseBusiness, CheckCircle2, Download, FileUp, Layers3, UserRound, X } from 'lucide-react';
import { type Client, displayTime, errorText, postJSON } from './api';
import { collator, Empty, Notice, PageControls, SearchInput, SortHeading, Tabs, useRows } from './ui';
import type { WorkbenchView } from './main';
import type { CaseRow } from './workspace-tools';

type Trace = {
  case: { sourceSystem: string; sourceCaseId: string; caseSerial: string; currentAssignee: string | null };
  batch: { sourceBatchCode: string };
  assignments: { sourceTaskId: string; previousAssignee: string | null; assignedAssignee: string; assignedAt: string }[];
};
type Preview = { line: number; id: string; serial: string; error?: string };

const tabs = [{ id: 'cases', text: '案件列表' }, { id: 'batches', text: '委案批次' }, { id: 'import', text: '导入中心' }] as const;
type Tab = typeof tabs[number]['id'];
type SortKey = 'sourceId' | 'serial' | 'batch' | 'assignee';
const compare = (a: CaseRow, b: CaseRow, key: SortKey) => collator.compare(a[key] ?? '', b[key] ?? '');

export default function Casework({ client, department, target, initialView }: {
  client: Client; department: string; target?: string; initialView?: WorkbenchView;
}) {
  const [tab, setTab] = useState<Tab>(initialView === 'cases-import' ? 'import' : initialView === 'cases-batches' ? 'batches' : 'cases');
  const [cases, setCases] = useState<CaseRow[] | null>(null);
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [ownership, setOwnership] = useState(initialView === 'cases-unassigned' ? 'unassigned' : '');
  const [batch, setBatch] = useState('');
  const [selected, setSelected] = useState(target);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const rows = (cases ?? []).filter(row => {
    if (batch && row.batch !== batch) return false;
    return ownership === '' || (ownership === 'assigned' ? !!row.assignee : !row.assignee);
  });
  const table = useRows<CaseRow, SortKey>(rows, 'sourceId', compare);

  useEffect(() => {
    const controller = new AbortController();
    client.json<CaseRow[]>('/cases?q=' + encodeURIComponent(query), { signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) { setCases(rows); setError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, query, revision]);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = filter.trim();
    if (next !== query) {
      setError('');
      setCases(null);
      setQuery(next);
      setSelected(undefined);
      table.setPage(1);
    }
  }

  function changeTab(next: Tab) {
    if (next === 'batches' && query) {
      setCases(null);
      setFilter('');
      setQuery('');
    }
    setTab(next);
  }

  return <section className="surface" aria-label="案件工作区">
    <div className="module-tabs"><Tabs label="案件管理视图" items={tabs} value={tab} onChange={changeTab} /></div>
    {tab === 'cases' && <div className={'record-workspace' + (selected ? ' with-details' : '')}>
      <div className="record-list">
        <form className="toolbar pane-inset" onSubmit={search}>
          <SearchInput label="搜索案件" value={filter} onChange={setFilter} placeholder="案件 ID、序列号或批次号" />
          <select aria-label="案件归属筛选" value={ownership} onChange={event => { setOwnership(event.target.value); table.setPage(1); }}>
            <option value="">全部归属</option><option value="assigned">已分配</option><option value="unassigned">未分配</option>
          </select>
          <button className="button primary">查询</button>
          {(filter || query || ownership || batch) && <button className="button" type="button" onClick={() => {
            setFilter('');
            if (query) setCases(null);
            setQuery('');
            setBatch('');
            setOwnership('');
            table.setPage(1);
          }}>重置</button>}
        </form>
        {batch && <div className="pane-inset"><span className="pill blue">委案批次 · {batch}</span></div>}
        {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
        <div className="table-scroll"><table aria-label="案件列表">
          <thead><tr>
            <SortHeading order={table.order('sourceId')} onClick={() => table.sort('sourceId')}>原案件 ID</SortHeading>
            <SortHeading order={table.order('serial')} onClick={() => table.sort('serial')}>个案序列号</SortHeading>
            <SortHeading order={table.order('batch')} onClick={() => table.sort('batch')}>委案批次</SortHeading>
            <SortHeading order={table.order('assignee')} onClick={() => table.sort('assignee')}>当前归属</SortHeading>
            <th scope="col">操作</th>
          </tr></thead>
          <tbody>{table.rows.map(row => <tr className={selected === row.id ? 'selected-row' : undefined} key={row.id}>
            <td className="reference"><button className="text-button" onClick={() => setSelected(row.id)}>{row.sourceId}</button></td>
            <td>{row.serial}</td><td><span className="cell-long" title={row.batch}>{row.batch}</span></td>
            <td>{row.assignee ?? <span className="pill amber">未分配</span>}</td>
            <td><button className="text-button" aria-pressed={selected === row.id} onClick={() => setSelected(row.id)}>查看详情</button></td>
          </tr>)}</tbody>
        </table></div>
        {!cases && !error && <Empty loading>正在读取案件…</Empty>}
        {cases && rows.length === 0 && <Empty>暂无匹配案件</Empty>}
        {cases && <PageControls page={table.page} onPage={table.setPage} canNext={table.canNext}>
          已载入 {rows.length} 条匹配案件
        </PageControls>}
      </div>
      {selected && <Detail key={selected} id={selected} client={client} department={department} revision={revision}
        close={() => setSelected(undefined)} onAssignment={() => setRevision(value => value + 1)} />}
    </div>}
    {tab === 'batches' && <Batches rows={cases} error={error} openBatch={id => {
      setBatch(id); setOwnership(''); setSelected(undefined); table.setPage(1); setTab('cases');
    }} />}
    {tab === 'import' && <ImportPanel client={client} onImported={() => {
      setFilter(''); setQuery(''); setBatch(''); setOwnership(''); setSelected(undefined);
      table.setPage(1); setRevision(value => value + 1);
    }} />}
  </section>;
}

function Batches({ rows, error, openBatch }: { rows: CaseRow[] | null; error: string; openBatch: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const counts = new Map<string, { total: number; assigned: number }>();
  for (const row of rows ?? []) {
    const current = counts.get(row.batch) ?? { total: 0, assigned: 0 };
    current.total += 1;
    current.assigned += Number(Boolean(row.assignee));
    counts.set(row.batch, current);
  }
  const batches = [...counts].filter(([id]) => id.toLowerCase().includes(filter.trim().toLowerCase()));
  const table = useRows(batches, 'id' as 'id' | 'total',
    (a, b, key) => key === 'id' ? collator.compare(a[0], b[0]) : a[1].total - b[1].total);

  return <>
    <div className="toolbar pane-inset">
      <SearchInput label="搜索委案批次" value={filter} onChange={value => { setFilter(value); table.setPage(1); }} placeholder="输入委案批次号" />
      <span className="muted">按已载入的案件汇总</span>
    </div>
    {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
    <div className="table-scroll"><table aria-label="委案批次">
      <thead><tr><SortHeading order={table.order('id')} onClick={() => table.sort('id')}>委案批次</SortHeading>
        <SortHeading order={table.order('total')} onClick={() => table.sort('total')}>案件数</SortHeading>
        <th scope="col">已分配</th><th scope="col">未分配</th><th scope="col">操作</th></tr></thead>
      <tbody>{table.rows.map(([id, count]) => <tr key={id}>
        <td><span className="inline-icon"><Layers3 size={16} />{id}</span></td><td>{count.total}</td>
        <td>{count.assigned}</td><td>{count.total - count.assigned}</td>
        <td><button className="text-button" onClick={() => openBatch(id)}>查看案件</button></td>
      </tr>)}</tbody>
    </table></div>
    {!rows && !error && <Empty loading>正在读取委案批次…</Empty>}
    {rows && batches.length === 0 && <Empty>暂无匹配批次</Empty>}
    {rows && <PageControls page={table.page} onPage={table.setPage} canNext={table.canNext}>共 {batches.length} 个批次</PageControls>}
  </>;
}

function Detail({ id, client, department, revision, close, onAssignment }: {
  id: string; client: Client; department: string; revision: number; close: () => void; onAssignment: () => void;
}) {
  const [trace, setTrace] = useState<Trace | null>(null);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const options = department === 'team-a' ? ['DEMO-AGENT-1', 'DEMO-AGENT-2'] : ['DEMO-AGENT-3', 'DEMO-AGENT-4'];
  const route = '/cases/' + encodeURIComponent(id);

  useEffect(() => {
    const controller = new AbortController();
    client.json<Trace>(route + '/trace', { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) { setTrace(result); setLoadError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setLoadError(errorText(cause)); });
    return () => controller.abort();
  }, [client, route, revision]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const assignee = new FormData(form).get('assignee');
    setBusy(true);
    setDone(false);
    setActionError('');
    try {
      await client.json(route + '/assignments', postJSON({ assignee }));
      form.reset();
      setDone(true);
      onAssignment();
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <aside className="detail-pane case-details" aria-label="案件详情">
    <header className="detail-header"><h2>案件详情</h2>
      <button className="icon-button" aria-label="关闭案件详情" onClick={close}><X size={17} /></button></header>
    <div className="detail-body">
      {loadError && <Notice>{loadError}</Notice>}
      {!trace && !loadError && <Empty loading>正在读取案件详情…</Empty>}
      {trace && <>
        <div className="detail-title"><span className="result-icon"><BriefcaseBusiness size={18} /></span><strong>{trace.case.sourceCaseId}</strong></div>
        <dl className="facts">
          <div><dt>个案序列号</dt><dd>{trace.case.caseSerial}</dd></div>
          <div><dt>委案批次</dt><dd>{trace.batch.sourceBatchCode}</dd></div>
          <div><dt>来源系统</dt><dd>{trace.case.sourceSystem}</dd></div>
          <div><dt>当前归属</dt><dd>{trace.case.currentAssignee ?? '未分配'}</dd></div>
        </dl>
        <div className="detail-section">
          <h3>手工分案</h3>
          <form className="assignment-form" onSubmit={submit}>
            <select name="assignee" aria-label="手工分案人员" required defaultValue="" disabled={busy}>
              <option value="" disabled>选择本部门员工</option>
              {options.map(agent => <option key={agent} disabled={trace.case.currentAssignee === agent}>{agent}</option>)}
            </select>
            <button className="button primary" disabled={busy}>{busy ? '分案中…' : '确认分案'}</button>
          </form>
          {actionError && <Notice>{actionError}</Notice>}
          {done && <Notice tone="success">分案已保存。</Notice>}
        </div>
        <div className="detail-section">
          <h3>分案历史</h3>
          {trace.assignments.length === 0 && <p className="muted">暂无分案历史</p>}
          <ol className="timeline">{[...trace.assignments].reverse().map(row => <li key={row.sourceTaskId}>
            <span className="timeline-icon"><UserRound size={14} /></span>
            <div><time dateTime={row.assignedAt}>{displayTime(row.assignedAt)}</time>
              <p>{row.previousAssignee || '未分配'} <ArrowRight size={13} /> <strong>{row.assignedAssignee}</strong></p>
              <small>{row.sourceTaskId}</small></div>
          </li>)}</ol>
        </div>
      </>}
    </div>
  </aside>;
}

function ImportPanel({ client, onImported }: { client: Client; onImported: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview[] | null>(null);
  const [notice, setNotice] = useState<{ batch: string; count: number } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'preview' | 'commit' | null>(null);
  const invalid = preview?.filter(row => row.error).length ?? 0;

  async function upload(commit: boolean) {
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setError('文件不能超过 1 MB。');
      return;
    }
    setBusy(commit ? 'commit' : 'preview');
    setNotice(null);
    setError('');
    try {
      const request = { method: 'POST', body: file };
      if (commit) {
        const result = await client.json<{ batch: string; count: number }>('/cases/imports', request);
        setNotice(result);
        setPreview(null);
        onImported();
      } else {
        setPreview(null);
        setPreview(await client.json<Preview[]>('/cases/imports/preview', request));
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  }

  return <div className="import-area">
    <header className="section-header">
      <h2>案件 XLSX 导入</h2>
      <button className="button push-end" onClick={() => {
        setError('');
        void client.download('/cases/imports/template', '演示案件导入模板.xlsx').catch(cause => setError(errorText(cause)));
      }}><Download size={16} />下载模板</button>
    </header>
    <div className="pane-inset import-body">
      <label className="upload-target">
        <span className="result-icon"><FileUp size={21} /></span>
        <strong>{file?.name ?? '选择 XLSX 文件'}</strong>
        <small>演示模板 · 最大 1 MB · 最多 100 行</small>
        <input aria-label="选择案件导入文件" type="file" accept=".xlsx" disabled={busy !== null}
          onChange={event => {
            setFile(event.target.files?.[0] ?? null); setPreview(null); setNotice(null); setError('');
          }} />
      </label>
      <div className="detail-actions">
        <button className="button" disabled={busy !== null || !file} onClick={() => void upload(false)}>
          {busy === 'preview' ? '校验中…' : '预览校验'}
        </button>
        <button className="button primary" disabled={busy !== null || !preview || invalid > 0} onClick={() => void upload(true)}>
          {busy === 'commit' ? '导入中…' : '提交导入'}
        </button>
      </div>
      {error && <Notice>{error}</Notice>}
      {notice && <Notice tone="success">已导入 {notice.count} 条案件。批次号 {notice.batch}</Notice>}
    </div>
    {preview && <>
      <div className="section-header"><h3>校验结果</h3><span className="pill blue">{preview.length - invalid} 条通过</span>
        {invalid > 0 && <span className="pill red">{invalid} 条待修正</span>}</div>
      <div className="table-scroll"><table aria-label="导入校验结果">
        <thead><tr><th>行</th><th>原案件 ID</th><th>个案序列号</th><th>校验</th></tr></thead>
        <tbody>{preview.map(row => <tr key={row.line}><td>{row.line}</td><td>{row.id}</td><td>{row.serial}</td>
          <td>{row.error || <span className="inline-icon positive"><CheckCircle2 size={15} />通过</span>}</td></tr>)}</tbody>
      </table></div>
    </>}
  </div>;
}
