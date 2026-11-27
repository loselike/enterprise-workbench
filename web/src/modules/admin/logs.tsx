import { useEffect, useState } from 'react';
import { Download, SlidersHorizontal } from 'lucide-react';
import { displayTime, downloadBlob, errorText, type Client } from '../../api';
import { Empty, Modal, Notice, SearchInput } from '../../ui';
import { RoleDelta } from './accounts';
import AdminPaging from './paging';
import { accountStateText, roleDelta, type AccountState, type Role } from './roles';

type Module = { id: string; label: string };
type LogEvent = {
  id: number; actor: string; outcome: string; ip: string; createdAt: string; actionLabel: string;
  module?: Module; action?: string; target?: string;
  details?: { before: AccountState; after: AccountState; reason?: string };
};
type LogPage = { items: LogEvent[]; nextCursor: string; modules: Module[] | null };
type LogMode = 'operations' | 'logins';

const emptyFilters = { q: '', from: '', to: '', result: '', module: '', accountType: '', actor: '', target: '', action: '' };
const resultLabels: Record<string, string> = { success: '成功', denied: '拒绝', disabled: '账号停用', unknown: '未识别访问' };
const resultLabel = (outcome: string) => resultLabels[outcome] ?? '失败';

function Result({ outcome }: { outcome: string }) {
  const tone = outcome === 'success' ? 'green' : outcome === 'unknown' ? 'amber' : 'red';
  return <span className={'pill ' + tone}>{resultLabel(outcome)}</span>;
}

export default function AdminLogs({ client, mode, roles, initialTarget }: {
  client: Client; mode: LogMode; roles: Role[]; initialTarget: string;
}) {
  const login = mode === 'logins';
  const route = login ? '/admin/login-logs' : '/admin/operation-logs';
  const [filters, setFilters] = useState({ ...emptyFilters, target: initialTarget });
  const [advanced, setAdvanced] = useState(Boolean(initialTarget));
  const [cursors, setCursors] = useState(['']);
  const [size, setSize] = useState(10);
  const [modules, setModules] = useState<Module[]>([]);
  const [data, setData] = useState<LogPage>();
  const [error, setError] = useState('');
  const [retry, refresh] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState<{ text: string; error: boolean }>();
  const [detail, setDetail] = useState<LogEvent>();
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value.trim() !== '')).toString();
  const request = new URLSearchParams(query);
  request.set('size', String(size));
  const cursor = cursors.at(-1);
  if (cursor) request.set('cursor', cursor);
  const pageRoute = route + '?' + request;
  const invalidDates = Boolean(filters.from && filters.to && filters.from > filters.to);
  const delay = Boolean(filters.q || filters.actor || filters.target || filters.action) ? 180 : 0;

  useEffect(() => {
    setData(undefined);
    setError('');
    if (invalidDates) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      client.json<LogPage>(pageRoute, { signal: controller.signal }).then(value => {
        if (controller.signal.aborted) return;
        setData(value);
        const available = value.modules;
        if (available) setModules(previous => previous.length ? previous : available);
      }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }, delay);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, pageRoute, delay, invalidDates, retry]);

  function update(key: keyof typeof emptyFilters, value: string) {
    setCursors(['']);
    setFilters(previous => ({ ...previous, [key]: value }));
    setExportMessage(undefined);
  }

  async function exportResults() {
    if (exporting || invalidDates) return;
    setExporting(true);
    setExportMessage(undefined);
    try {
      downloadBlob(await client.blob(route + '/export?' + query, { method: 'POST' }), login ? '登录日志.csv' : '操作日志.csv');
      setExportMessage({ error: false, text: '已导出当前筛选结果。' });
    } catch (cause) {
      setExportMessage({ error: true, text: errorText(cause) });
    } finally {
      setExporting(false);
    }
  }

  return <>
    <div className="pane-inset admin-log-tools">
      <div className="toolbar admin-filters">
        <div className="admin-date-range" role="group" aria-label="日志日期范围">
          <input type="date" aria-label="起始日期" value={filters.from} onChange={event => update('from', event.target.value)} />
          <span aria-hidden="true">～</span>
          <input type="date" aria-label="结束日期" value={filters.to} onChange={event => update('to', event.target.value)} />
        </div>
        {!login && <label className="inline-field">模块<select aria-label="日志模块" value={filters.module} onChange={event => update('module', event.target.value)}>
          <option value="">全部模块</option>{modules.map(module => <option key={module.id} value={module.id}>{module.label}</option>)}
        </select></label>}
        <label className="inline-field">结果<select aria-label="日志结果" value={filters.result} onChange={event => update('result', event.target.value)}>
          <option value="">全部结果</option><option value="success">成功</option><option value="failure">失败或拒绝</option>
          {login ? <><option value="disabled">账号停用</option><option value="unknown">未识别访问</option></>
            : <><option value="denied">拒绝</option><option value="failed">执行失败</option></>}
        </select></label>
        {login && <label className="inline-field">账号类型<select value={filters.accountType} onChange={event => update('accountType', event.target.value)}>
          <option value="">全部账号类型</option><option value="known">已识别账号</option><option value="unknown">未识别访问</option>
        </select></label>}
        <button className="button" aria-expanded={advanced} onClick={() => setAdvanced(value => !value)}>
          <SlidersHorizontal size={15} />高级筛选
        </button>
        <button className="button admin-export push-end" disabled={exporting || invalidDates || !data} onClick={() => void exportResults()}>
          <Download size={15} />{exporting ? '正在导出…' : '导出 CSV'}
        </button>
      </div>
      {advanced && <div className="toolbar admin-filters admin-advanced">
        <SearchInput label="搜索日志" value={filters.q} onChange={value => update('q', value)}
          placeholder={login ? '搜索账号或来源 IP' : '搜索操作人、对象、操作码或 IP'} />
        <label className="inline-field">{login ? '账号' : '操作人'}<input value={filters.actor} onChange={event => update('actor', event.target.value)} /></label>
        {!login && <>
          <label className="inline-field">对象编号<input value={filters.target} onChange={event => update('target', event.target.value)} /></label>
          <label className="inline-field">操作码<input value={filters.action} onChange={event => update('action', event.target.value)} /></label>
        </>}
      </div>}
      {Object.values(filters).some(Boolean) && <div className="toolbar admin-active-filters">
        {filters.target && <span className="pill blue">对象 {filters.target}</span>}
        {filters.q && <span className="pill blue">关键词 {filters.q}</span>}
        {filters.actor && <span className="pill blue">{login ? '账号 ' : '操作人 '}{filters.actor}</span>}
        {filters.action && <span className="pill blue">操作码 {filters.action}</span>}
        <button className="text-button" onClick={() => { setFilters(emptyFilters); setCursors(['']); setExportMessage(undefined); }}>清空筛选</button>
      </div>}
      {login && advanced && <p className="muted">未识别的访问按分钟合并，仅记录时间。</p>}
      {invalidDates && <Notice>开始日期不得晚于结束日期</Notice>}
      {exportMessage && <Notice tone={exportMessage.error ? 'error' : 'success'}>{exportMessage.text}</Notice>}
    </div>
    {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => refresh(value => value + 1)}>重试</button></Notice></div>}
    {!data && !error && !invalidDates && <Empty loading>正在读取日志…</Empty>}
    {!invalidDates && data && <div className="table-scroll"><table className="admin-log-table" aria-label={login ? '登录审计记录' : '操作审计记录'}>
      <thead><tr><th scope="col">时间</th><th scope="col">{login ? '账号' : '操作人'}</th>
        {!login && <th scope="col">模块</th>}<th scope="col">事件</th>{!login && <th scope="col">对象</th>}
        <th scope="col">来源 IP</th><th scope="col">结果</th><th scope="col">详情</th></tr></thead>
      <tbody>{data.items.map(item => <tr key={item.id}>
        <td><time dateTime={item.createdAt}>{displayTime(item.createdAt)}</time></td><td>{item.actor || '未识别账号'}</td>
        {!login && <td>{item.module?.label}</td>}<td>{item.actionLabel}</td>
        {!login && <td><span className="admin-target" title={item.target}>{item.target || '—'}</span></td>}
        <td className="admin-ip">{item.ip || '—'}</td>
        <td><Result outcome={item.outcome} /></td>
        <td><button className="text-button" onClick={() => setDetail(item)}>详情</button></td>
      </tr>)}</tbody>
    </table></div>}
    {!invalidDates && data?.items.length === 0 && <Empty>暂无匹配日志</Empty>}
    {!invalidDates && data && <AdminPaging page={cursors.length} size={size} count={data.items.length} canNext={Boolean(data.nextCursor)}
      setPage={page => setCursors(previous => page < previous.length ? previous.slice(0, -1) : [...previous, data.nextCursor])}
      setSize={value => { setSize(value); setCursors(['']); }} />}
    {detail && <EventDetails key={detail.id} client={client} route={route} login={login} initial={detail} roles={roles}
      close={() => setDetail(undefined)}
      filterTarget={target => {
        setFilters({ ...emptyFilters, target }); setCursors(['']); setExportMessage(undefined);
        setAdvanced(true); setDetail(undefined);
      }} />}
  </>;
}

function EventDetails({ client, route, login, initial, roles, close, filterTarget }: {
  client: Client; route: string; login: boolean; initial: LogEvent; roles: Role[]; close: () => void; filterTarget: (target: string) => void;
}) {
  const [event, setEvent] = useState(initial);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    client.json<LogEvent>(route + '/' + initial.id, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setEvent(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, route, initial.id]);

  const title = login ? '登录事件详情' : initial.details ? '账号变更详情' : '操作事件详情';
  return <Modal title={title} variant="side" close={close}>
    <div className="pane-inset admin-details">
      {error && <Notice>{error}</Notice>}
      <div className="admin-subject"><strong>{event.actionLabel}</strong><Result outcome={event.outcome} /></div>
      <dl className="facts admin-event-facts">
        <div><dt>事件编号</dt><dd>{event.id}</dd></div>
        <div><dt>时间</dt><dd>{displayTime(event.createdAt)}</dd></div>
        <div><dt>{login ? '账号' : '操作人'}</dt><dd>{event.actor || '未识别账号'}</dd></div>
        <div><dt>来源 IP</dt><dd className="admin-ip">{event.ip || '—'}</dd></div>
        {!login && <>
          <div><dt>模块</dt><dd>{event.module?.label}</dd></div>
          <div><dt>操作码</dt><dd>{event.action}</dd></div>
          <div><dt>对象</dt><dd>{event.target || '—'}</dd></div>
        </>}
      </dl>
      {event.details && <section className="admin-change">
        <h3>变更对比</h3>
        <dl className="facts admin-event-facts">
          <div><dt>变更前</dt><dd>{accountStateText(roles, event.details.before)}</dd></div>
          <div><dt>变更后</dt><dd>{accountStateText(roles, event.details.after)}</dd></div>
          {event.details.reason && <div><dt>变更说明</dt><dd>{event.details.reason}</dd></div>}
        </dl>
        <RoleDelta roles={roles} delta={roleDelta(event.details.before.roles, event.details.after.roles)} />
      </section>}
      {!login && event.target && <div className="toolbar">
        <button className="button" onClick={() => filterTarget(event.target!)}>查看同对象记录</button>
      </div>}
    </div>
  </Modal>;
}
