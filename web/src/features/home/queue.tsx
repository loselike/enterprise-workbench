import { useEffect, useState, useRef } from 'react';
import type { Client } from '../../api';
import { PageControls, SortHeading, Modal, Notice } from '../../ui';
import type { AppDestination } from '../../workspace-location';
import type { CaseRow } from '../../workspace-tools';
import { PanelError } from './activity';
import { useHomeData } from './data';

export type OperationProps = { client: Client; navigate: (to: AppDestination) => void };
const columns = { sourceId: '原案件 ID', serial: '个案序列号', batch: '委案批次', system: '来源系统' };
type Column = keyof typeof columns;
type View = { batch: string; sort: Column; desc: boolean; serial: boolean; system: boolean };
type Page = { rows: (CaseRow & { system: string })[]; total: number; page: number };
const defaults: View = { batch: '', sort: 'sourceId', desc: false, serial: true, system: false };

function loadView(key: string): View {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (v && typeof v.batch === 'string' && typeof v.sort === 'string' && Object.hasOwn(columns, v.sort)
      && [v.desc, v.serial, v.system].every(value => typeof value === 'boolean')) return v;
  } catch { /* Browser storage may be disabled. */ }
  return defaults;
}

// Keep live queries in this session only. Persist only the user's explicit view settings.
const positions = new WeakMap<Client, Map<string, { view: View; q: string; page: number; item?: string }>>();
export function CaseQueue({ client, navigate, mine, scope, remind }: OperationProps & {
  mine: boolean; scope: string; remind: (row: CaseRow) => void;
}) {
  const started = useRef(performance.now());
  const measured = useRef(false);
  const key = 'workbench.queue.' + scope + (mine ? '.mine' : '.pending');
  const [saved] = useState(() => positions.get(client)?.get(key));
  const [view, setView] = useState(() => saved?.view ?? loadView(key));
  const [q, setQ] = useState(saved?.q ?? '');
  const [draft, setDraft] = useState(q);
  const [batch, setBatch] = useState(view.batch);
  const [page, setPage] = useState(saved?.page ?? 1);
  const [settings, setSettings] = useState<View>();
  const [feedback, setFeedback] = useState('');
  const params = new URLSearchParams({ ownership: mine ? 'mine' : 'unassigned', batch: view.batch, q,
    sort: view.sort, direction: view.desc ? 'desc' : 'asc', page: String(page), size: '12' });
  const { data, error, retry } = useHomeData<Page>(client, '/cases/workspace?' + params);
  const visible = (Object.keys(columns) as Column[]).filter(k => (k !== 'serial' && k !== 'system') || view[k]);
  const destination: AppDestination = { module: 'cases', caseQuery: q, caseBatch: view.batch,
    ...(mine ? { caseMode: 'mine' as const } : { view: 'cases-unassigned' as const }) } as const;

  useEffect(() => {
    if (!data) return;
    if (page !== data.page) setPage(data.page);
    if (!measured.current) {
      measured.current = true;
      performance.clearMarks('home-queue-ready');
      performance.mark('home-queue-ready');
      performance.clearMeasures('home-queue-render');
      performance.measure('home-queue-render', { start: started.current, end: 'home-queue-ready' });
    }
    if (saved?.item) {
      const row = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-home-case]')).find(el => el.dataset.homeCase === saved.item);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView({ block: 'nearest' });
      saved.item = undefined;
    }
  }, [data, saved, page]);
  useEffect(() => {
    if (!positions.has(client)) positions.set(client, new Map());
    positions.get(client)!.set(key, { view, q, page });
  }, [client, key, view, q, page]);

  function save(reset: boolean) {
    try {
      if (reset) {
        localStorage.removeItem(key);
        setView(defaults); setBatch(''); setQ(''); setDraft(''); setPage(1);
      } else if (settings) {
        localStorage.setItem(key, JSON.stringify(settings));
        setView(settings);
      }
      setFeedback(reset ? '已恢复默认视图' : '已保存当前批次、排序和显示列');
      setSettings(undefined);
    } catch { setFeedback('此浏览器无法保存视图'); setSettings(undefined); }
  }

  return <>
    <form className="toolbar queue-tools" onSubmit={event => {
      event.preventDefault(); setPage(1); setQ(draft.trim()); setView({ ...view, batch: batch.trim() }); setFeedback(''); retry();
    }}>
      <input aria-label="案件关键词" type="search" value={draft} onChange={e => setDraft(e.target.value)} placeholder="案件 ID、序列号、批次" />
      <input aria-label="委案批次" value={batch} onChange={e => setBatch(e.target.value)} placeholder="完整委案批次号" />
      <button className="button">查询</button>
      <button type="button" className="text-button" onClick={() => { setDraft(''); setBatch(''); setView({ ...view, batch: '' }); setQ(''); setPage(1); setFeedback(''); }}>清空</button>
      <button type="button" className="text-button" onClick={() => setSettings(view)}>视图设置</button>
      {!mine && <button type="button" className="button primary push-end" disabled={!data?.total || draft.trim() !== q || batch.trim() !== view.batch}
        onClick={() => navigate({ ...destination, view: 'cases-assignment' })}>批量分案</button>}
    </form>
    {(draft.trim() !== q || batch.trim() !== view.batch) && <small className="home-note">筛选条件已更改，点击查询后生效。</small>}
    {feedback && <Notice tone="info">{feedback}</Notice>}
    {view.batch && <div className="home-note">当前批次 · {view.batch}</div>}
    {error ? <PanelError message={error} retry={retry} /> : !data ? <p className="home-note">正在读取案件…</p>
      : !data.total ? <div className="home-note">{q || view.batch ? '未找到匹配案件，请调整条件。' : mine ? '暂无分配给我的案件' : '当前部门暂无待分案案件'}
        {!mine && <button className="text-button" onClick={() => navigate({ module: 'cases', view: 'cases-batches' })}>核对委案批次</button>}</div>
      : <><div className="table-scroll"><table aria-label="首页案件队列"><thead><tr>
        {visible.map(k => <SortHeading key={k} order={view.sort === k ? view.desc ? 'descending' : 'ascending' : undefined}
          onClick={() => { setView({ ...view, sort: k, desc: view.sort === k && !view.desc }); setPage(1); setFeedback(''); }}>{columns[k]}</SortHeading>)}
        <th>归属</th><th>操作</th></tr></thead>
        <tbody>{data.rows.map(row => <tr key={row.id}>{visible.map(k => <td key={k} title={row[k]}>{row[k]}{k === "sourceId" && <small>{row.batch}</small>}</td>)}
          <td><span className={'pill ' + (mine ? 'green' : 'amber')}>{mine ? '本人' : '待分案'}</span></td>
          <td><div className="toolbar"><button className="text-button" data-home-case={row.id} onClick={() => {
            positions.get(client)?.set(key, { view, q, page: data.page, item: row.id });
            navigate({ ...destination, item: row.id });
          }}>{mine ? '详情' : '查看并分案'}</button>
          {mine && <button className="text-button" onClick={() => remind(row)}>建待办</button>}</div></td></tr>)}</tbody></table></div>
        <PageControls page={data.page} onPage={setPage} canNext={data.page * 12 < data.total}>
          共 {data.total} 件　<button className="text-button" onClick={() => navigate(destination)}>查看全部</button>
        </PageControls></>}
    {settings && <Modal title="个人案件视图" close={() => setSettings(undefined)}><div className="pane-inset home-stack">
      <p>保存已查询的批次、排序和显示列，仅在当前浏览器的本人账号与部门生效。</p>
      {(['serial','system'] as const).map(k => <label key={k}><input type="checkbox" checked={settings[k]} onChange={e =>
        setSettings({ ...settings, [k]: e.target.checked, sort: settings.sort === k ? 'sourceId' : settings.sort })} /> {columns[k]}</label>)}
      <div className="toolbar"><button className="button" onClick={() => save(true)}>恢复默认</button>
        <button className="button primary" onClick={() => save(false)}>保存视图</button></div>
    </div></Modal>}
  </>;
}
