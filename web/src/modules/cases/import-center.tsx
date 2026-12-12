import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, Download, FileUp, ListChecks } from 'lucide-react';
import { displayTime, downloadBlob, errorText, postJSON, type Client } from '../../api';
import { Empty, Notice, PageControls, SearchInput, Tabs } from '../../ui';
import './import-center.css';

const center = '/cases/import-center';
const sections = [
  { id: 'upload', text: '案件导入' }, { id: 'history', text: '导入记录' }, { id: 'template-check', text: 'CCDS 表头核对' },
] as const;
const ccdsTemplates = [
  { id: 'standard', label: '标准案件' }, { id: 'cgi', label: 'CGI 案件' }, { id: 'car-loan', label: '车贷案件' },
];
type TemplateCheck = { matches: boolean; expectedCount: number; receivedCount: number; column?: number; expectedField?: string };

const results = {
  ready: { label: '待提交', color: 'blue' },
  success: { label: '全部成功', color: 'green' },
  partial: { label: '部分成功', color: 'amber' },
  failed: { label: '全部失败', color: 'red' },
} as const;
type Status = keyof typeof results;
type RowInput = { line: number; sourceId: string; serial: string };
type ImportRow = RowInput & { error?: string; retryJobId?: string };
type Job = {
  id: string; filename: string; batchId?: string; parentId?: string;
  actor: string; createdAt: string; finishedAt?: string;
  total: number; succeeded: number; status: Status;
};
type Detail = Job & { rows: ImportRow[] };
type History = { items: Job[]; hasNext: boolean };
type FileSelection = { file: File; headers: string[]; total: number; idColumn: number; serialColumn: number };

function jobPath(id: string) {
  return center + '/jobs/' + encodeURIComponent(id);
}

function Result({ status }: { status: Status }) {
  return <span className={'pill ' + results[status].color}>{results[status].label}</span>;
}

export default function ImportCenter({ history, initialJob, client, onImported, openBatch }: {
  history?: boolean; initialJob?: string; client: Client; onImported: () => void; openBatch: (id: string) => void;
}) {
  const [section, setSection] = useState<typeof sections[number]['id']>(history ? 'history' : 'upload');
  const [template, setTemplate] = useState(ccdsTemplates[0].id);
  const [templateResult, setTemplateResult] = useState<TemplateCheck | null>(null);
  const [selection, setSelection] = useState<FileSelection | null>(null);
  const [preview, setPreview] = useState<Detail | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [reported, setReported] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [drag, setDrag] = useState(false);
  const [edits, setEdits] = useState<Record<number, RowInput>>({});
  const invalid = preview?.rows.filter(row => row.error).length ?? 0;
  const retryCount = Object.keys(edits).length;

  async function run(action: string, operation: () => Promise<void>) {
    setBusy(action);
    setError('');
    try {
      await operation();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy('');
    }
  }

  function selectFile(file?: File) {
    if (!file || busy) return;
    setSelection(null);
    setPreview(null);
    setDetail(null);
    setReported('');
    void run('inspect', async () => {
      const params = new URLSearchParams({ name: file.name });
      const data = await client.json<{ headers: string[]; total: number }>(center + '/files?' + params,
        { method: 'POST', body: file });
      setSelection({
        file, ...data, idColumn: data.headers.findIndex(value => value.trim() === '原案件ID'),
        serialColumn: data.headers.findIndex(value => value.trim() === '个案序列号'),
      });
    });
  }

  function checkTemplate(file?: File) {
    if (!file || busy) return;
    setTemplateResult(null);
    void run('template-check', async () => {
      const params = new URLSearchParams({ template, name: file.name });
      setTemplateResult(await client.json<TemplateCheck>(center + '/template-check?' + params, {
        method: 'POST', body: file,
      }));
    });
  }

  function mapColumn(key: 'idColumn' | 'serialColumn', column: number) {
    setError('');
    setPreview(null);
    setSelection(value => value && { ...value, [key]: column });
  }

  function validate() {
    if (!selection) return;
    const { file, idColumn, serialColumn } = selection;
    void run('preview', async () => {
      const params = new URLSearchParams({ name: file.name, idColumn: String(idColumn), serialColumn: String(serialColumn) });
      setPreview(await client.json<Detail>(center + '/previews?' + params, { method: 'POST', body: file }));
    });
  }

  function submit() {
    if (!preview) return;
    void run('commit', async () => {
      const result = await client.json<Detail>(jobPath(preview.id) + '/commit', { method: 'POST' });
      setPreview(null);
      setSelection(null);
      setEdits({});
      setDetail(result);
      setReported(result.id);
      setSection('history');
      if (result.succeeded) onImported();
    });
  }

  function showDetail(id: string) {
    void run('history', async () => {
      setDetail(await client.json<Detail>(jobPath(id)));
      setEdits({});
      setReported('');
    });
  }

  useEffect(() => {
    if (history && initialJob) showDetail(initialJob);
  }, [history, initialJob]);

  function retry() {
    if (!detail) return;
    void run('retry', async () => {
      setPreview(await client.json<Detail>(jobPath(detail.id) + '/retry', postJSON({ rows: Object.values(edits) })));
      setSelection(null);
      setSection('upload');
    });
  }

  return <div className="import-area" aria-busy={busy !== ''}>
    <header className="section-header">
      <h2>案件导入中心</h2>
      {section !== 'template-check' && <div className="toolbar push-end">
        <button className="button" disabled={!!busy} onClick={() => void run('template', async () => {
          await client.download('/cases/imports/template', '演示案件导入模板.xlsx');
        })}><Download size={16} />XLSX 模板</button>
        <button className="button" disabled={!!busy} onClick={() => downloadBlob(
          new Blob(['\ufeff原案件ID,个案序列号\r\nDEMO-CASE-CSV-1,DEMO-SERIAL-CSV-1\r\n'], { type: 'text/csv;charset=utf-8' }),
          '演示案件导入模板.csv',
        )}><Download size={16} />CSV 模板</button>
      </div>}
    </header>
    <div className="module-tabs"><Tabs label="导入中心视图" value={section} items={sections} onChange={value => {
      if (!busy) { setError(''); setSection(value); }
    }} /></div>
    {error && <div className="pane-inset"><Notice>{error}</Notice></div>}

    {section === 'template-check' && <div className="pane-inset import-body">
      <div className="toolbar">
        <label className="inline-field">原系统模板
          <select value={template} disabled={!!busy} onChange={event => {
            setTemplate(event.target.value); setTemplateResult(null); setError('');
          }}>
            {ccdsTemplates.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
      </div>
      <label className="upload-target">
        <span className="result-icon"><ListChecks size={21} /></span>
        <strong>{busy ? '正在核对表头…' : '选择仅含表头的文件'}</strong>
        <small>将原 XLS 模板的首行另存为单工作表 XLSX 或 UTF-8 CSV，核对字段名称和顺序。</small>
        <span className="button">选择表头文件</span>
        <input aria-label="选择 CCDS 表头文件" type="file" accept=".xlsx,.csv" disabled={!!busy}
          onChange={event => { checkTemplate(event.target.files?.[0]); event.target.value = ''; }} />
      </label>
      {templateResult && <Notice tone={templateResult.matches ? 'success' : 'info'}>
        {templateResult.matches ? `全部 ${templateResult.expectedCount} 列的名称和顺序一致。`
          : `应有 ${templateResult.expectedCount} 列，读取到 ${templateResult.receivedCount} 列。第 ${templateResult.column} 列${templateResult.expectedField
            ? `应为「${templateResult.expectedField}」。` : '超出原模板范围。'}`}
      </Notice>}
    </div>}

    {section === 'upload' && <>
      {!preview?.parentId && <div className="pane-inset import-body">
        <label className={'upload-target' + (drag ? ' active-drop' : '')}
          onDragOver={event => { event.preventDefault(); if (!busy) setDrag(true); }}
          onDragLeave={() => setDrag(false)} onDrop={event => {
            event.preventDefault(); setDrag(false); selectFile(event.dataTransfer.files[0]);
          }}>
          <span className="result-icon"><FileUp size={21} /></span>
          <strong>{selection?.file.name ?? (busy === 'inspect' ? '正在读取表头…' : '拖入文件或点击选择')}</strong>
          <small>支持 XLSX、UTF-8 CSV · 1 MB 以内 · 最多 100 条演示案件</small>
          <span className="button">{selection ? '更换文件' : '选择文件'}</span>
          <input aria-label="选择案件导入文件" type="file" accept=".xlsx,.csv" disabled={!!busy}
            onChange={event => { selectFile(event.target.files?.[0]); event.target.value = ''; }} />
        </label>
        {selection && <fieldset className="import-mapping" disabled={!!busy}>
          <legend>字段映射 · {selection.total} 条待校验</legend>
          <label>原案件 ID 列<select value={selection.idColumn} onChange={event => mapColumn('idColumn', Number(event.target.value))}>
            <option value={-1}>选择文件列</option>
            {selection.headers.map((header, index) => <option value={index} key={index}>{index + 1} · {header || '空列名'}</option>)}
          </select></label>
          <label>个案序列号列<select value={selection.serialColumn} onChange={event => mapColumn('serialColumn', Number(event.target.value))}>
            <option value={-1}>选择文件列</option>
            {selection.headers.map((header, index) => <option value={index} key={index}>{index + 1} · {header || '空列名'}</option>)}
          </select></label>
          <button className="button" disabled={Math.min(selection.idColumn, selection.serialColumn) < 0 || selection.idColumn === selection.serialColumn}
            onClick={validate}><ListChecks size={16} />{busy === 'preview' ? '校验中…' : '预览校验'}</button>
        </fieldset>}
      </div>}
      {preview && <>
        <header className="section-header">
          <h3>{preview.parentId ? '失败行重试预览' : '校验结果'}</h3>
          <span className="pill blue">{preview.total - invalid} 条通过</span>
          {invalid !== 0 && <span className="pill red">{invalid} 条未通过</span>}
        </header>
        <ImportRows rows={preview.rows} label="导入校验结果" />
        <div className="toolbar pane-inset">
          <span className="muted">{invalid > 0 ? '通过的行会写入案件，未通过的行会保留失败原因。' : '确认后将通过的案件写入工作台。'}</span>
          {preview.parentId && <button className="button push-end" disabled={!!busy} onClick={() => setSection('history')}>返回记录</button>}
          <button className={'button primary' + (preview.parentId ? '' : ' push-end')} disabled={!!busy} onClick={submit}>
            {busy === 'commit' ? '导入中…' : '提交导入'}
          </button>
        </div>
      </>}
    </>}

    {section === 'history' && <ImportHistory key={reported} client={client} busy={!!busy} detail={detail}
      showDetail={showDetail} closeDetail={() => { setDetail(null); setReported(''); setEdits({}); }}>
      {detail && <>
        {reported === detail.id && <div className="pane-inset">
          <Notice tone={detail.status === 'success' ? 'success' : 'info'}>
            已导入 {detail.succeeded} 条案件，失败 {detail.total - detail.succeeded} 条。
          </Notice>
        </div>}
        <div className="toolbar pane-inset import-job-meta">
          <Result status={detail.status} />
          <span>{detail.actor}</span>
          {detail.finishedAt && <time dateTime={detail.finishedAt}>{displayTime(detail.finishedAt)}</time>}
          <span>共 {detail.total} 条 · 成功 {detail.succeeded} · 失败 {detail.total - detail.succeeded}</span>
          {detail.batchId && <button className="text-button" onClick={() => openBatch(detail.batchId!)}>查看批次 {detail.batchId}</button>}
          {detail.parentId && <button className="text-button" disabled={!!busy} onClick={() => showDetail(detail.parentId!)}>查看原导入记录</button>}
        </div>
        {detail.rows.length ? <ImportRows rows={detail.rows} label="导入行明细" busy={!!busy} edits={edits}
          toggle={row => setEdits(value => {
            const next = { ...value };
            if (next[row.line]) delete next[row.line];
            else next[row.line] = { line: row.line, sourceId: row.sourceId, serial: row.serial };
            return next;
          })} update={row => setEdits(value => ({ ...value, [row.line]: row }))}
          openRetry={showDetail} /> : <Empty>旧版导入记录仅有批次汇总</Empty>}
        {detail.rows.some(row => row.error && !row.retryJobId) && <div className="pane-inset toolbar">
          <span className="muted">选择失败行并修正两个编号，再重新预览。</span>
          <button className="button primary push-end" disabled={!!busy || retryCount === 0} onClick={retry}>预览重试（{retryCount}）</button>
        </div>}
      </>}
    </ImportHistory>}
  </div>;
}

function ImportHistory({ client, busy, detail, showDetail, closeDetail, children }: {
  client: Client; busy: boolean; detail: Detail | null; showDetail: (id: string) => void;
  closeDetail: () => void; children: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<History | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (detail) return;
    const controller = new AbortController();
    setData(null);
    setError('');
    const params = new URLSearchParams({ q: query, page: String(page), status });
    const timer = window.setTimeout(() => {
      client.json<History>(center + '/jobs?' + params, { signal: controller.signal })
        .then(value => { if (!controller.signal.aborted) setData(value); })
        .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }, query ? 200 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, detail, page, query, status]);

  if (detail) return <>
    <header className="section-header import-detail-title">
      <button className="button" disabled={busy} onClick={closeDetail}><ArrowLeft size={16} />返回导入记录</button>
      <h3>{detail.filename || '历史案件导入'}</h3>
    </header>
    {children}
  </>;

  return <>
    <div className="toolbar pane-inset">
      <SearchInput label="搜索导入记录" value={query} onChange={value => { setQuery(value); setPage(1); }}
        placeholder="按文件名、批次号或任务号搜索" />
      <label className="inline-icon">导入结果<select value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}>
        <option value="">全部结果</option>
        <option value="success">全部成功</option>
        <option value="partial">部分成功</option>
        <option value="failed">全部失败</option>
      </select></label>
    </div>
    {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
    {!data && !error && <Empty loading>正在读取导入记录…</Empty>}
    {data && data.items.length === 0 && <Empty>暂无匹配的导入记录</Empty>}
    {!!data?.items.length && <div className="table-scroll"><table aria-label="案件导入记录">
      <thead><tr><th>文件</th><th>导入批次 / 任务</th><th>提交人</th><th>完成时间</th><th>总行数</th>
        <th>成功</th><th>失败</th><th>结果</th><th>操作</th></tr></thead>
      <tbody>{data.items.map(job => <tr key={job.id}>
        <td>{job.filename || '—'} {job.parentId && <span className="pill blue">失败重试</span>}</td>
        <td className="import-identifier">{job.batchId ?? job.id}</td><td>{job.actor}</td>
        <td>{job.finishedAt ? displayTime(job.finishedAt) : '—'}</td><td>{job.total}</td><td>{job.succeeded}</td>
        <td>{job.total - job.succeeded}</td><td><Result status={job.status} /></td>
        <td><button className="text-button" disabled={busy} onClick={() => showDetail(job.id)}>查看明细</button></td>
      </tr>)}</tbody>
    </table></div>}
    {data && <PageControls page={page} onPage={setPage} canNext={data.hasNext} />}
  </>;
}

function ImportRows({ rows, label, edits, busy, toggle, update, openRetry }: {
  rows: ImportRow[]; label: string; edits?: Record<number, RowInput>; busy?: boolean;
  toggle?: (row: ImportRow) => void; update?: (row: RowInput) => void; openRetry?: (id: string) => void;
}) {
  return <div className="table-scroll import-row-scroll" tabIndex={0} role="region" aria-label={label + '滚动区'}><table aria-label={label} className="import-rows">
    <thead><tr><th>原始行号</th><th>原案件 ID</th><th>个案序列号</th><th>结果</th>{toggle && <th>重试</th>}</tr></thead>
    <tbody>{rows.map(row => {
      const edited = edits?.[row.line];
      return <tr key={row.line}>
        <td>{row.line}</td>
        <td>{edited ? <input aria-label={'第 ' + row.line + ' 行原案件 ID'} value={edited.sourceId} maxLength={53}
          disabled={busy} onChange={event => update?.({ ...edited, sourceId: event.target.value })} /> : row.sourceId || '—'}</td>
        <td>{edited ? <input aria-label={'第 ' + row.line + ' 行个案序列号'} value={edited.serial} maxLength={53}
          disabled={busy} onChange={event => update?.({ ...edited, serial: event.target.value })} /> : row.serial || '—'}</td>
        <td>{row.error ? <span className="import-error">{row.error}</span> : <span className="positive">{toggle ? '已导入' : '通过'}</span>}</td>
        {toggle && <td>{row.retryJobId ? <button className="text-button" disabled={busy} onClick={() => openRetry?.(row.retryJobId!)}>查看重试</button>
          : row.error && <input type="checkbox" aria-label={'选择第 ' + row.line + ' 行重试'} checked={!!edited}
            disabled={busy} onChange={() => toggle(row)} />}</td>}
      </tr>;
    })}</tbody>
  </table></div>;
}
