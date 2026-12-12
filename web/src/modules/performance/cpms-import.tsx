import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Upload } from 'lucide-react';
import { displayTime, errorText, postJSON, type Client } from '../../api';
import { Empty, Modal, Notice, PAGE_SIZE, PageControls } from '../../ui';
import './cpms-import.css';

type Kind = 'assignment' | 'repayment';
type ImportFile = {
  id: string; filename: string; importedAt: string; total: number; success: number; withdrawn: boolean;
};
type ImportLine = { line: number; sourceId: string; cells: string[]; withdrawn: boolean; problem: string };
type History = { canImport: boolean; canWithdraw: boolean; items: ImportFile[]; hasNext: boolean };
type ImportBatch = { number: string; total: number; success: number; withdrawn: boolean };
type Detail = { file: ImportFile; headers: string[]; lines: ImportLine[]; batches: ImportBatch[]; hasNext: boolean; moreBatches: boolean };
type Preview = { digest: string; total: number; success: number; batchCount: number; failures: ImportLine[]; existingId?: string };
type CommitResult = { id: string; total: number; success: number; duplicate: boolean };

const MAX_BYTES = 10 << 20;
const titleByKind: Record<Kind, string> = { assignment: '委案导入', repayment: '还款导入' };

export default function CPMSImport({ client, department, kind, initialJob }: { initialJob?: string; client: Client; department: string; kind: Kind }) {
  const root = '/performance/cpms-imports/' + kind;
  const title = titleByKind[kind];
  const [history, setHistory] = useState<History>();
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [upload, setUpload] = useState(false);
  const [selection, setSelection] = useState<{ id: string; failed: boolean } | undefined>(initialJob ? { id: initialJob, failed: false } : undefined);

  useEffect(() => {
    if (selection && !initialJob) return;
    const controller = new AbortController();
    client.json<History>(root + '?page=' + page, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setHistory(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, root, page, revision, selection]);

  function refresh(next = page) {
    setHistory(undefined);
    setError('');
    setPage(next);
    setRevision(value => value + 1);
  }

  return <>
    <header className="section-header scope-heading">
      {selection && <button type="button" className="button" onClick={() => { setSelection(undefined); refresh(); }}>
        <ArrowLeft size={15} /> 返回导入历史
      </button>}
      <h2>{title}</h2><span className="pill blue">{department}</span>
      {!selection && history?.canImport && <button type="button" className="button primary push-end" onClick={() => { setUpload(true); setMessage(''); }}>
        <Upload size={16} />上传文件
      </button>}
    </header>
    {message && <div className="pane-inset"><Notice tone="success">{message}</Notice></div>}
    {selection ? <ImportDetail client={client} path={root + '/' + selection.id} initialFailed={selection.failed} canWithdraw={Boolean(history?.canWithdraw)} />
      : <>
        {error && <div className="pane-inset"><Notice>{error} <button type="button" className="text-button" onClick={() => refresh()}>重试</button></Notice></div>}
        {!history && !error && <Empty loading>正在读取导入历史…</Empty>}
        {history && <>
          <div className="table-scroll"><table aria-label={title + '历史'}>
            <thead><tr><th scope="col">序号</th><th scope="col">文件名</th><th scope="col">导入时间</th>
              <th scope="col" className="number">总数</th><th scope="col" className="number">成功数</th>
              <th scope="col">失败明细</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
            <tbody>{history.items.map((file, index) => <tr key={file.id}>
              <td>{(page - 1) * PAGE_SIZE + index + 1}</td>
              <td><button className="text-button" onClick={() => setSelection({ id: file.id, failed: false })}>{file.filename}</button></td>
              <td>{displayTime(file.importedAt)}</td><td className="number">{file.total}</td><td className="number">{file.success}</td>
              <td>{file.total === file.success ? '—' :
                <button className="text-button" onClick={() => setSelection({ id: file.id, failed: true })}>查看 {file.total - file.success} 条</button>}</td>
              <td><ImportStatus withdrawn={file.withdrawn} total={file.total} success={file.success} /></td>
              <td><button className="text-button" onClick={() => setSelection({ id: file.id, failed: false })}>查看明细</button></td>
            </tr>)}</tbody>
          </table></div>
          {history.items.length === 0 && <Empty>暂无{title}记录</Empty>}
          <PageControls page={page} canNext={history.hasNext} onPage={refresh} />
        </>}
      </>}
    {upload && <UploadImport client={client} path={root} title={title} department={department} close={() => setUpload(false)}
      existing={id => { setUpload(false); setSelection({ id, failed: false }); }}
      imported={result => {
        setUpload(false);
        setMessage('已登记文件，成功 ' + result.success + ' 条，失败 ' + (result.total - result.success) + ' 条。');
        refresh(1);
        setSelection({ id: result.id, failed: false });
      }} />}
  </>;
}

function ImportStatus({ withdrawn, total, success }: { withdrawn: boolean; total: number; success: number }) {
  if (withdrawn) return <span className="pill">已撤回</span>;
  if (success === total) return <span className="pill green">已导入</span>;
  return <span className={'pill ' + (success ? 'amber' : 'red')}>{success ? '部分成功' : '导入失败'}</span>;
}

function UploadImport({ client, path, title, department, close, imported, existing }: {
  client: Client; path: string; title: string; department: string; close: () => void;
  imported: (result: CommitResult) => void; existing: (id: string) => void;
}) {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  function choose(files: FileList | null) {
    setPreview(undefined);
    setFile(undefined);
    setError('');
    if (!files?.length) return;
    const candidate = files[0];
    if (files.length !== 1 || !/\.(xlsx|csv)$/i.test(candidate.name) || candidate.size >= MAX_BYTES) {
      setError('请选择一个小于 10 MB 的 XLSX 或 UTF-8 CSV 文件。');
      return;
    }
    setFile(candidate);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy || preview?.existingId) return;
    setBusy(true);
    setError('');
    const query = '?' + new URLSearchParams({ name: file.name });
    try {
      if (preview) {
        const result = await client.json<CommitResult>(path + '/commit' + query, {
          method: 'POST', body: file, headers: { 'X-Import-Preview': preview.digest },
        });
        imported(result);
      } else {
        setPreview(await client.json<Preview>(path + '/preview' + query, { method: 'POST', body: file }));
      }
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title={title} close={close} closeDisabled={busy}>
    <form className="pane-inset performance-import-form cpms-import-form" onSubmit={submit}>
      <p><strong>导入部门</strong> {department}</p>
      <label className="field cpms-drop" onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault();
        if (!busy) choose(event.dataTransfer.files);
      }}>
        选择或拖入 XLSX / CSV 文件
        <input type="file" accept=".xlsx,.csv" disabled={busy} onChange={event => choose(event.target.files)} />
        {file && <span>{file.name}</span>}
      </label>
      {error && <Notice>{error}</Notice>}
      {preview && <>
        <dl className="facts">
          <div><dt>文件总行数</dt><dd>{preview.total}</dd></div><div><dt>可导入</dt><dd>{preview.success}</dd></div>
          <div><dt>失败</dt><dd>{preview.total - preview.success}</dd></div>
          {preview.batchCount > 0 && <div><dt>原始委案批次</dt><dd>{preview.batchCount}</dd></div>}
        </dl>
        {preview.existingId && <Notice tone="info">同一文件已登记。 <button type="button" className="text-button"
          onClick={() => existing(preview.existingId!)}>查看原记录</button></Notice>}
        {preview.failures.length > 0 && <FailureTable lines={preview.failures} />}
      </>}
      <div className="toolbar">
        {preview && !preview.existingId && <button type="button" className="button" disabled={busy} onClick={() => setPreview(undefined)}>重新预览</button>}
        <button type="button" className="button push-end" disabled={busy} onClick={close}>取消</button>
        <button type="submit" className="button primary" disabled={busy || !file || !!preview?.existingId}>
          {busy ? '处理中…' : preview ? '确认登记' : '预览核对'}
        </button>
      </div>
    </form>
  </Modal>;
}

function FailureTable({ lines }: { lines: ImportLine[] }) {
  return <div className="table-scroll"><table aria-label="失败明细">
    <thead><tr><th scope="col">原表行号</th><th scope="col">案件 ID</th><th scope="col">失败原因</th></tr></thead>
    <tbody>{lines.map(line => <tr key={line.line}><td>{line.line}</td><td>{line.sourceId || '—'}</td><td>{line.problem}</td></tr>)}</tbody>
  </table></div>;
}

function ImportDetail({ client, path, initialFailed, canWithdraw }: { client: Client; path: string; initialFailed: boolean; canWithdraw: boolean }) {
  const [detail, setDetail] = useState<Detail>();
  const [batchPage, setBatchPage] = useState(1);
  const [page, setPage] = useState(1);
  const [batch, setBatch] = useState('');
  const [failed, setFailed] = useState(initialFailed);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<{ batch: string }>();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ page: String(page), batchPage: String(batchPage), batch, failed: failed ? '1' : '0' });
    client.json<Detail>(path + '?' + query, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setDetail(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, path, page, batchPage, batch, failed, revision]);

  function update(change: () => void) {
    setDetail(undefined);
    setError('');
    change();
    setRevision(value => value + 1);
  }

  async function withdraw() {
    if (!confirm || pending) return;
    setPending(true);
    setError('');
    try {
      await client.json(path + '/withdraw', postJSON(confirm));
      setConfirm(undefined);
      update(() => {});
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(false);
    }
  }

  if (!detail) return error ? <div className="pane-inset"><Notice>{error}
    <button className="text-button" onClick={() => update(() => {})}>重试</button></Notice></div> : <Empty loading>正在读取导入明细…</Empty>;

  const file = detail.file;
  return <>
    <header className="section-header scope-heading">
      <h3>{file.filename}</h3><ImportStatus withdrawn={file.withdrawn} total={file.total} success={file.success} />
      <span className="muted">成功 {file.success} / {file.total} · {displayTime(file.importedAt)}</span>
      {canWithdraw && !file.withdrawn && <button className="button push-end" onClick={() => setConfirm({ batch: '' })}>撤回文件</button>}
    </header>
    {detail.batches.length > 0 && <>
      <div className="section-header"><h3>委案批次</h3></div>
      <div className="table-scroll"><table aria-label="委案批次">
        <thead><tr><th scope="col">批次号</th><th scope="col" className="number">总数</th>
          <th scope="col" className="number">成功数</th><th scope="col">状态</th><th scope="col">操作</th></tr></thead>
        <tbody>{detail.batches.map(item => <tr key={item.number}>
          <td><button className="text-button" onClick={() => update(() => { setBatch(item.number); setPage(1); })}>{item.number}</button></td>
          <td className="number">{item.total}</td><td className="number">{item.success}</td>
          <td><ImportStatus withdrawn={item.withdrawn} total={item.total} success={item.success} /></td>
          <td>{canWithdraw && !item.withdrawn && <button className="text-button" onClick={() => setConfirm({ batch: item.number })}>撤回批次</button>}</td>
        </tr>)}</tbody>
      </table></div>
      {(batchPage > 1 || detail.moreBatches) && <PageControls page={batchPage} canNext={detail.moreBatches}
        onPage={next => update(() => setBatchPage(next))} />}
    </>}
    <div className="toolbar pane-inset">
      <h3>导入明细</h3>
      {batch && <button className="button" onClick={() => update(() => { setBatch(''); setPage(1); })}>{batch} · 清除批次筛选</button>}
      <label className="inline-field push-end"><input type="checkbox" checked={failed}
        onChange={event => { const checked = event.target.checked; update(() => { setFailed(checked); setPage(1); }); }} />仅看失败</label>
    </div>
    {failed ? <FailureTable lines={detail.lines} /> : <div className="table-scroll cpms-detail-table">
      <table aria-label="导入原始字段">
        <thead><tr><th scope="col">原表行号</th>{detail.headers.map(field => <th scope="col" key={field}>{field}</th>)}<th scope="col">状态</th></tr></thead>
        <tbody>{detail.lines.map(line => <tr key={line.line}>
          <td>{line.line}</td>
          {line.problem ? <><td>{line.sourceId || '—'}</td><td colSpan={detail.headers.length - 1}>{line.problem}</td></>
            : detail.headers.map((field, index) => <td key={field}>{line.cells[index] || '—'}</td>)}
          <td>{line.withdrawn ? '已撤回' : line.problem ? '失败' : '已导入'}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {detail.lines.length === 0 && <Empty>{failed ? '没有失败记录' : '没有匹配的明细'}</Empty>}
    <PageControls page={page} canNext={detail.hasNext} onPage={next => update(() => setPage(next))} />
    {confirm && <Modal title={confirm.batch ? '撤回委案批次' : '撤回导入文件'} close={() => { setConfirm(undefined); setError(''); }} closeDisabled={pending}>
      <div className="pane-inset performance-import-form">
        <p>确认撤回 {confirm.batch || file.filename}？撤回后，历史仍会显示该记录及撤回状态。</p>
        {error && <Notice>{error}</Notice>}
        <div className="toolbar">
          <button className="button push-end" disabled={pending} onClick={() => { setConfirm(undefined); setError(''); }}>取消</button>
          <button className="button primary" disabled={pending} onClick={() => void withdraw()}>{pending ? '正在撤回…' : '确认撤回'}</button>
        </div>
      </div>
    </Modal>}
  </>;
}
