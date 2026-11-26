import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, FileUp, Layers3 } from 'lucide-react';
import { type Client, errorText } from './api';
import { collator, Empty, Notice, PageControls, SearchInput, SortHeading, Tabs, useRows } from './ui';
import type { WorkbenchView } from './main';
import type { CaseRow } from './workspace-tools';
import CaseList from './modules/cases/case-list';
import CaseDetail from './modules/cases/case-detail';
import AssignmentWorkspace from './modules/cases/assignment-workspace';

type Preview = { line: number; id: string; serial: string; error?: string };

const tabs = [{ id: 'cases', text: '案件列表' }, { id: 'assignment', text: '分案管理' }, { id: 'batches', text: '委案批次' }, { id: 'import', text: '导入中心' }] as const;
type Tab = typeof tabs[number]['id'];

export default function Casework({ client, department, target, initialView }: {
  client: Client; department: string; target?: string; initialView?: WorkbenchView;
}) {
  const [tab, setTab] = useState<Tab>(initialView === 'cases-import' ? 'import' : initialView === 'cases-batches' ? 'batches' : 'cases');
  const [selected, setSelected] = useState(target);
  const detailTrigger = useRef<HTMLButtonElement | undefined>(undefined);
  const workspace = useRef<HTMLElement>(null);
  const [revision, setRevision] = useState(0);
  const [entry, setEntry] = useState(() => ({ key: 0, batch: '', unassigned: initialView === 'cases-unassigned' }));

  function selectCase(id?: string, trigger?: HTMLButtonElement) {
    detailTrigger.current = trigger;
    setSelected(id);
  }

  function closeDetail() {
    setSelected(undefined);
    const trigger = detailTrigger.current;
    if (trigger?.isConnected) trigger.focus();
    else workspace.current?.querySelector<HTMLInputElement>('.record-list input[type=search]')?.focus();
  }

  function openBatch(batch: string) {
    setEntry(previous => ({ key: previous.key + 1, batch, unassigned: false }));
    setSelected(undefined);
    setTab('cases');
  }

  return <section ref={workspace} className="surface" aria-label="案件工作区">
    <div className="module-tabs"><Tabs label="案件管理视图" items={tabs} value={tab} onChange={setTab} /></div>
    <div hidden={tab !== 'cases'}>
      <div className={'record-workspace' + (selected ? ' with-details' : '')}>
        <CaseList key={entry.key} client={client} selected={selected} select={selectCase} revision={revision}
          initialBatch={entry.batch} unassigned={entry.unassigned} active={tab === 'cases'} />
        {tab === 'cases' && selected && <CaseDetail key={selected} id={selected} client={client} department={department} revision={revision}
          close={closeDetail} onAssignment={() => setRevision(value => value + 1)} />}
      </div>
    </div>
    {tab === 'assignment' && <AssignmentWorkspace client={client} revision={revision} changed={() => setRevision(value => value + 1)}
      openCase={id => { selectCase(id); setTab('cases'); }} />}
    {tab === 'batches' && <Batches client={client} openBatch={openBatch} />}
    {tab === 'import' && <ImportPanel client={client} onImported={() => {
      setEntry(previous => ({ key: previous.key + 1, batch: '', unassigned: false }));
      setSelected(undefined);
      setRevision(value => value + 1);
    }} />}
  </section>;
}

function Batches({ client, openBatch }: { client: Client; openBatch: (id: string) => void }) {
  const [rows, setRows] = useState<CaseRow[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    client.json<CaseRow[]>('/cases', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRows(data); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client]);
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
