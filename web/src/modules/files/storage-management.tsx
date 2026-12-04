import { useEffect, useState } from 'react';
import { errorText, type Client } from '../../api';
import { put } from '../../directory-data';
import { Empty, Modal, Notice, PageControls, SearchInput } from '../../ui';

type Storage = {
  fileLimit: number; fileUsed: number; chatLimit: number; chatUsed: number;
  files: { active: number; trash: number; versions: number };
};
type Item = { id: string; name: string; owner: string; deleted: boolean; kind: 'file' | 'folder' };
type Handover = { items: Item[]; hasNext: boolean; people: { code: string; name: string }[] };

function useStorageRequest<T>(client: Client, path: string, revision: number) {
  const [state, setState] = useState<{ path: string; revision: number; result?: T; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    client.json<T>(path, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setState({ path, revision, result }); })
      .catch(cause => { if (!controller.signal.aborted) setState({ path, revision, error: errorText(cause) }); });
    return () => controller.abort();
  }, [client, path, revision]);
  return state?.path === path && state.revision === revision ? state : undefined;
}

export function StorageQuota({ client, formatSize, close }: {
  client: Client; formatSize: (value: number) => string; close: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const state = useStorageRequest<Storage>(client, '/file-center/quota', revision);
  const quota = state?.result;
  return <Modal title="本部门存储用量" close={close}>
    <div className="modal-form">
      {state?.error && <Notice>{state.error}</Notice>}
      {!state && <Empty loading>正在统计本部门用量…</Empty>}
      {quota && <>
        <StorageMeter title="文件中心" used={quota.fileUsed} limit={quota.fileLimit} formatSize={formatSize} />
        <dl className="facts">
          <div><dt>当前文件</dt><dd>{formatSize(quota.files.active)}</dd></div>
          <div><dt>回收站</dt><dd>{formatSize(quota.files.trash)}</dd></div>
          <div><dt>历史版本</dt><dd>{formatSize(quota.files.versions)}</dd></div>
        </dl>
        <StorageMeter title="聊天附件" used={quota.chatUsed} limit={quota.chatLimit} formatSize={formatSize} />
      </>}
      <div className="detail-actions"><button type="button" className="button" onClick={() => setRevision(value => value + 1)}>刷新用量</button></div>
    </div>
  </Modal>;
}

function StorageMeter({ title, used, limit, formatSize }: {
  title: string; used: number; limit: number; formatSize: (value: number) => string;
}) {
  return <section className="storage-meter">
    <h3>{title}</h3>
    <progress aria-label={title + '使用量'} max={limit} value={Math.min(used, limit)} />
    <div>已用 {formatSize(used)} / {formatSize(limit)} · 剩余 {formatSize(Math.max(0, limit - used))}</div>
  </section>;
}

export function FileHandover({ client, close, changed }: { client: Client; close: () => void; changed: () => void }) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<Item>();
  const [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const query = new URLSearchParams({ page: String(page), q: search });
  const state = useStorageRequest<Handover>(client, '/file-center/ownership?' + query, revision);
  const data = state?.result;

  async function transfer() {
    if (!selected || !recipient || busy) return;
    setBusy(true);
    setError('');
    try {
      await client.json('/file-center/' + selected.id + '/ownership', put({ recipient, owner: selected.owner }));
      setMessage('已交接 ' + selected.name);
      setSelected(undefined);
      setRecipient('');
      setPage(1);
      setRevision(value => value + 1);
      changed();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return <Modal title="部门文件交接" variant="side" close={close} closeDisabled={busy}>
    <div className="modal-form">
      {!selected && <SearchInput label="搜索可交接文件" placeholder="输入文件或文件夹名称" value={search} onChange={value => {
        setSearch(value); setPage(1); setMessage('');
      }} />}
      {message && <Notice tone="success">{message}</Notice>}
      {(error || state?.error) && <Notice>{error || state?.error}</Notice>}
      {!selected && !state && <Empty loading>正在读取可交接文件…</Empty>}
      {!selected && state?.error && <button type="button" className="button" onClick={() => setRevision(value => value + 1)}>重试</button>}
      {!selected && data && (data.items.length ? <>
        <div className="table-scroll"><table aria-label="可交接的部门文件">
          <thead><tr><th>文件</th><th>负责人</th><th>操作</th></tr></thead>
          <tbody>{data.items.map(item => <tr key={item.id}>
            <td>{item.name}{item.deleted && <small className="rule-secondary">回收站</small>}</td><td>{item.owner}</td>
            <td><button type="button" className="text-button" aria-label={'交接 ' + item.name} onClick={() => {
              setError(''); setMessage(''); setSelected(item);
            }}>交接</button></td>
          </tr>)}</tbody>
        </table></div>
        <PageControls page={page} canNext={data.hasNext} onPage={setPage} />
      </> : <Empty>当前范围内没有可交接的文件</Empty>)}
      {selected && <form className="storage-handover-form" onSubmit={event => { event.preventDefault(); void transfer(); }}>
        <h3>{selected.name}</h3>
        <p>当前负责人 · {selected.owner}</p>
        {selected.kind === 'folder' && <p>同时交接此目录内由该负责人管理的条目。</p>}
        <label className="field">接收人<select required value={recipient} onChange={event => setRecipient(event.target.value)} disabled={busy}>
          <option value="">请选择本部门启用员工</option>
          {data?.people.filter(person => person.name !== selected.owner).map(person => <option key={person.code} value={person.code}>
            {person.name} · {person.code}
          </option>)}
        </select></label>
        <div className="detail-actions">
          <button type="button" className="button" disabled={busy} onClick={() => { setSelected(undefined); setRecipient(''); setError(''); }}>返回</button>
          <button className="button primary" disabled={busy || !recipient}>确认交接</button>
        </div>
      </form>}
    </div>
  </Modal>;
}
