import { useEffect, useState } from 'react';
import { errorText, type Client } from '../../api';
import { Empty, Notice } from '../../ui';

type Settings = {
  formal: boolean;
  items: { label: string; key: string; code: string; name?: string; status: string }[];
};

export default function AdminConfiguration({ client }: { client: Client }) {
  const [state, setState] = useState<Settings>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    client.json<Settings>('/admin/configuration', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) { setState(data); setError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, revision]);

  return <section aria-label="关键管理员配置状态">
    <header className="section-header"><h2>关键管理员配置</h2>
      <button type="button" className="button push-end" onClick={() => setRevision(value => value + 1)}>刷新状态</button>
    </header>
    {error && <div className="pane-inset"><Notice>{error}</Notice></div>}
    {!state && !error && <Empty loading>正在核对配置状态…</Empty>}
    {state && !state.formal && <Empty>正式账号环境启用此配置</Empty>}
    {state?.formal && <div className="table-scroll"><table aria-label="关键管理员配置">
      <thead><tr><th>业务能力</th><th>负责人</th><th>状态</th><th>部署配置项</th></tr></thead>
      <tbody>{state.items.map(item => <tr key={item.key}>
        <th scope="row">{item.label}</th><td>{[item.name, item.code].filter(Boolean).join(' · ') || '—'}</td>
        <td><span className={'pill ' + (item.status === '已生效' ? 'green' : 'amber')}>{item.status}</span></td>
        <td><code>{item.key}</code></td>
      </tr>)}</tbody>
    </table></div>}
  </section>;
}
