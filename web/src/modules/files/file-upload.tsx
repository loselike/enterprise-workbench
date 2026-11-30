import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Upload } from 'lucide-react';
import { ApiError, errorText, requestID, type Client } from '../../api';
import { Modal } from '../../ui';

type Item = {
  id: string; file: File; state: 'queued' | 'uploading' | 'confirming' | 'pending' | 'done' | 'failed';
  percent: number; error?: string; invalid?: boolean;
};
const labels = { queued:'待上传', uploading:'上传中', confirming:'正在确认上传结果', pending:'上传结果待确认', done:'已上传', failed:'上传失败' };

export function FileUpload({ client, view, parent, limit, inlineLimit, close, uploaded }: {
  client: Client; view: 'department' | 'personal' | 'smb'; parent: string;
  limit: number; inlineLimit: number; close: () => void; uploaded: (count: number, closeDialog: boolean) => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [busy, setBusy] = useState(false);
  const running = useRef<AbortController | null>(null);
  const queued = items.filter(item => item.state === 'queued');
  useEffect(() => () => { running.current?.abort(); }, []);

  function add(files: FileList) {
    if (running.current) return;
    const additions = Array.from(files, file => ({ id: requestID(), file }));
    const signature = (file: File) => JSON.stringify([file.name, file.size, file.lastModified]);
    setItems(current => {
      const known = new Set(current.map(item => signature(item.file)));
      const next = [...current];
      for (const { id, file } of additions) {
        const key = signature(file);
        if (known.has(key)) continue;
        known.add(key);
        const error = !file.size ? '请选择非空文件。' : file.size > limit ? '文件超过大小限制。' : undefined;
        next.push({ id, file, state: error ? 'failed' : 'queued', percent: 0, error, invalid: Boolean(error) });
      }
      return next;
    });
  }

  function update(id: string, change: Partial<Item>) {
    setItems(current => current.map(item => item.id === id ? { ...item, ...change } : item));
  }

  async function confirmed(id: string, signal: AbortSignal) {
    try {
      await client.json('/file-center/upload-receipt?request=' + id, { signal });
      return true;
    } catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) return false;
      throw cause;
    }
  }

  async function transfer({ id, file, state }: Item, signal: AbortSignal) {
    const managed = view !== 'smb';
    const params = new URLSearchParams(view === 'smb' ? { path:parent, name:file.name, kind:'file' } : { view, parent, name:file.name, request:id });
    const endpoint = (managed ? '/file-center/upload' : '/file-center/smb') + '?' + params;
    let sent = false;
    try {
      if (state === 'pending') {
        update(id, { state:'confirming', error:undefined });
        if (await confirmed(id, signal)) return true;
      }
      update(id, { state:'uploading', percent:0, error:undefined });
      if (managed && file.size > inlineLimit) {
        await client.json('/file-center/upload-check?' + params, { method:'POST', signal });
      }
      sent = true;
      await client.upload(endpoint, file, signal, percent => update(id, { percent }));
      return true;
    } catch (cause) {
      if (signal.aborted) return false;
      if (managed && sent && (!(cause instanceof ApiError) || cause.status >= 500 || cause.status === 408)) {
        update(id, { state:'confirming' });
        try {
          if (await confirmed(id, signal)) return true;
        } catch {
          if (signal.aborted) return false;
        }
        update(id, { state:'pending', error:'可再次确认，系统会先检查文件是否已经上传。' });
      } else {
        update(id, { state:!sent && state === 'pending' ? 'pending' : 'failed', error:errorText(cause) });
      }
      return false;
    }
  }

  async function run(batch: Item[]) {
    if (running.current || !batch.length) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(true);
    let completed = 0;
    try {
      for (const item of batch) {
        if (controller.signal.aborted) break;
        if (await transfer(item, controller.signal) && !controller.signal.aborted) {
          completed++;
          update(item.id, { state:'done', percent:100, error:undefined });
        }
      }
    } finally {
      running.current = null;
      if (!controller.signal.aborted) {
        setBusy(false);
        if (completed) uploaded(completed, items.length === 1);
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(queued);
  }

  return <Modal title={view === 'department' ? '上传部门文件' : '上传文件'} close={close} closeDisabled={busy}>
    <form className="modal-form file-upload" onSubmit={submit}>
      <label className="field file-drop-zone" onDragOver={event => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }} onDrop={event => { event.preventDefault(); add(event.dataTransfer.files); }}>
        <span className="inline-icon"><Upload size={16} />选择文件，或拖到此处</span>
        <input type="file" name="file" multiple disabled={busy} onChange={event => {
          if (event.target.files) add(event.target.files);
          event.target.value = '';
        }} />
        <small>单个文件最多 {limit / (1024 * 1024)} MB。</small>
      </label>
      {items.length > 0 && <ul className="upload-queue" aria-label="上传队列">
        {items.map(item => <li key={item.id}>
          <div className="upload-item-name" title={item.file.name}>{item.file.name}</div>
          <span className="muted" role="status">{item.state === 'uploading' ? item.percent + '%' : labels[item.state]}</span>
          {item.state === 'uploading' && <progress value={item.percent} max={100} aria-label={item.file.name + ' 上传进度'} />}
          {item.error && <p className="upload-item-error">{item.error}</p>}
          {item.state !== 'done' && item.state !== 'uploading' && item.state !== 'confirming' && <div className="upload-item-actions">
            {(item.state === 'failed' || item.state === 'pending') && !item.invalid && <button className="text-button" type="button" disabled={busy}
              onClick={() => void run([item])}>{item.state === 'pending' ? '确认或重试' : '重试'}</button>}
            <button className="text-button" type="button" disabled={busy} aria-label={'移除 ' + item.file.name}
              onClick={() => setItems(current => current.filter(row => row.id !== item.id))}>移除</button>
          </div>}
        </li>)}
      </ul>}
      <div className="detail-actions">
        <button className="button" type="button" disabled={busy} onClick={close}>{items.some(item => item.state === 'done') ? '完成' : '取消'}</button>
        <button className="button primary" disabled={busy || !queued.length}>{busy ? '上传中…' : '上传'}</button>
      </div>
    </form>
  </Modal>;
}
