import { useState, type FormEvent } from 'react';
import { Download } from 'lucide-react';
import { errorText, money, type Client } from '../../api';
import { Modal, Notice, PageControls } from '../../ui';

type Amounts = { principalCents: number; recoveredCents: number; commissionCents: number };
type Preview = Amounts & {
  digest: string; existingId?: string; blockedReason?: string;
  rows: (Amounts & { line: number; agent: string; recoveryBps: number; weightScore: number })[];
};

export default function PerformanceImport({ client, month, department, close, imported }: {
  client: Client; month: string; department: string; close: () => void; imported: () => void;
}) {
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const pageSize = 12;
  const fileLimit = 1 << 20;

  async function template() {
    setError('');
    try {
      await client.download('/performance/import-template', '月度业绩汇总模板.csv');
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !file || file.size > fileLimit || preview?.blockedReason || preview?.existingId) return;
    setBusy(true);
    setError('');
    const params = new URLSearchParams({ month, name: file.name });
    const path = '/performance/import-';
    try {
      if (preview) {
        await client.json(path + 'commit?' + params, { method: 'POST', body: file, headers: { 'X-Import-Preview': preview.digest } });
        imported();
      } else {
        setPreview(await client.json<Preview>(path + 'preview?' + params, { method: 'POST', body: file }));
        setPage(1);
      }
    } catch (cause) {
      setError(errorText(cause));
      if (preview) setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="导入月度业绩" variant="side" close={close} closeDisabled={busy}>
    <form className="pane-inset performance-import-form" onSubmit={submit}>
      <p>{department} · {month}</p>
      <Notice tone="info">上传已核对的月度汇总。每个业务员工号一行，文件为 UTF-8 CSV，最多 1 MB。确认前请核对委托金额、回收金额和佣金合计。</Notice>
      <div className="toolbar"><button className="button" type="button" disabled={busy} onClick={() => void template()}>
        <Download size={16} />下载模板</button></div>
      <label className="field">业绩汇总文件
        <input type="file" accept=".csv,text/csv" disabled={busy} required onChange={event => {
          setFile(event.target.files?.[0]); setPreview(undefined); setError('');
        }} />
      </label>
      {file && file.size > fileLimit && <Notice>文件超过 1 MB，请检查汇总文件。</Notice>}
      {error && <Notice>{error}</Notice>}
      {preview && <>
        {preview.blockedReason && <Notice>{preview.blockedReason}</Notice>}
        {preview.existingId && <Notice tone="info">这批数据已入库。</Notice>}
        <dl className="facts">
          <div><dt>业务员记录</dt><dd>{preview.rows.length}</dd></div>
          <div><dt>委托金额合计</dt><dd>{money(preview.principalCents)}</dd></div>
          <div><dt>回收金额合计</dt><dd>{money(preview.recoveredCents)}</dd></div>
          <div><dt>佣金金额合计</dt><dd>{money(preview.commissionCents)}</dd></div>
        </dl>
        <div className="table-scroll"><table aria-label="业绩导入预览">
          <thead><tr><th scope="col">行号</th><th scope="col">业务员工号</th><th scope="col">委托</th><th scope="col">回收</th>
            <th scope="col">回收率</th><th scope="col">权重</th><th scope="col">佣金</th></tr></thead>
          <tbody>{preview.rows.slice((page - 1) * pageSize, page * pageSize).map(row => <tr key={row.agent}>
            <td>{row.line}</td><td>{row.agent}</td><td>{money(row.principalCents)}</td><td>{money(row.recoveredCents)}</td>
            <td>{(row.recoveryBps / 100).toFixed(2)}%</td><td>{row.weightScore}</td><td>{money(row.commissionCents)}</td>
          </tr>)}</tbody>
        </table></div>
        {preview.rows.length > pageSize && <PageControls page={page} onPage={setPage} canNext={page * pageSize < preview.rows.length} />}
      </>}
      <div className="toolbar">
        <button type="button" className="button push-end" onClick={close} disabled={busy}>关闭</button>
        <button className="button primary" disabled={!file || file.size > fileLimit || busy || !!preview?.existingId || !!preview?.blockedReason}>
          {busy ? '处理中…' : preview ? '确认导入' : '预览核对'}
        </button>
      </div>
    </form>
  </Modal>;
}
