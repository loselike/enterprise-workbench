import { useEffect, useRef, useState } from 'react';
import { Layers3 } from 'lucide-react';
import { type Client, errorText } from './api';
import { collator, Empty, Notice, PageControls, SearchInput, SortHeading, Tabs, useRows } from './ui';
import { workspaceHref, type Destination } from './workspace-location';
import type { CaseRow } from './workspace-tools';
import CaseList, { type CaseListState } from './modules/cases/case-list';
import CaseDetail from './modules/cases/case-detail';
import AssignmentWorkspace from './modules/cases/assignment-workspace';

import ImportCenter from './modules/cases/import-center';

const tabs = [{ id: 'cases', text: '案件列表' }, { id: 'assignment', text: '分案管理' }, { id: 'batches', text: '委案批次' }, { id: 'import', text: '导入中心' }] as const;
type Tab = typeof tabs[number]['id'];

const destinations = {
  cases: undefined, assignment: 'cases-assignment', batches: 'cases-batches', import: 'cases-import',
} as const;

export default function Casework({ client, location, active, navigate }: {
  client: Client; location: Omit<Destination, 'module'> & { entry?: string };
  active: boolean; navigate: (destination: Destination) => void;
}) {
  const tab: Tab = location.view === 'cases-import' ? 'import' : location.view === 'cases-batches' ? 'batches'
    : location.view === 'cases-assignment' ? 'assignment' : 'cases';
  const route = location.entry ?? workspaceHref({ module: 'cases', view: location.view });
  const [selection, setSelection] = useState<{ route: string; item?: string }>();
  const selected = selection?.route === route ? selection.item : location.item;
  const detailOrigin = useRef<{ route: string; item: string; trigger: HTMLButtonElement; scrollLeft?: number } | undefined>(undefined);
  const workspace = useRef<HTMLElement>(null);
  const listStates = useRef(new Map<string, CaseListState>());
  const [revision, setRevision] = useState(0);
  const [capabilities, setCapabilities] = useState<{ canAssign: boolean; canReassign: boolean; canImport: boolean }>();
  const [accessError, setAccessError] = useState('');
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    client.json<{ canAssign: boolean; canReassign: boolean; canImport: boolean }>('/cases/capabilities', { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) { setCapabilities(value); setAccessError(''); } })
      .catch(cause => { if (!controller.signal.aborted) { setCapabilities(undefined); setAccessError(errorText(cause)); } });
    return () => controller.abort();
  }, [client, active, tab]);
  const unassigned = location.view === 'cases-unassigned';
  const currentListKey = location.caseMode || location.caseQuery || location.caseBatch || unassigned ? route : 'all';

  function selectCase(id?: string, trigger?: HTMLButtonElement) {
    detailOrigin.current = id && trigger
      ? { route, item: id, trigger, scrollLeft: trigger.closest('.table-scroll')?.scrollLeft } : undefined;
    setSelection({ route, item: id });
  }

  function closeDetail() {
    setSelection({ route });
    const origin = detailOrigin.current;
    const trigger = origin?.route === route && origin.item === selected ? origin.trigger : undefined;
    const table = trigger?.closest('.table-scroll');
    const left = origin?.scrollLeft;
    requestAnimationFrame(() => {
      if (table && left !== undefined) table.scrollLeft = left;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      else workspace.current?.querySelector<HTMLInputElement>('.record-list input[type=search]')?.focus({ preventScroll: true });
    });
  }

  function openBatch(id: string) {
    navigate({ module: 'cases', caseBatch: id });
  }

  return <section ref={workspace} className="surface" aria-label="案件工作区">
    <div className="module-tabs"><Tabs label="案件管理视图" items={tabs} value={tab} onChange={next => {
      if (next !== tab) navigate({ module: 'cases', view: destinations[next] });
    }} /></div>
    {accessError && <div className="pane-inset"><Notice>{accessError}</Notice></div>}
    <div hidden={tab !== 'cases'}>
      <div className="record-workspace">
        <CaseList key={currentListKey} client={client} selected={selected} select={selectCase}
          mine={location.caseMode === 'mine'} initialQuery={location.caseQuery} initialBatch={location.caseBatch ?? ''}
          unassigned={unassigned} active={active && tab === 'cases'} revision={revision}
          remembered={listStates.current.get(currentListKey)} remember={state => listStates.current.set(currentListKey, state)} />
        {active && tab === 'cases' && selected && <CaseDetail key={selected} id={selected} client={client}
          revision={revision} mayAssign={Boolean(capabilities?.canAssign)} mayReassign={Boolean(capabilities?.canReassign)} close={closeDetail} onAssignment={() => setRevision(value => value + 1)} />}
      </div>
    </div>
    {active && tab === 'assignment' && (capabilities?.canAssign ? <AssignmentWorkspace key={route} initialTasks={location.caseMode === 'tasks'}
      initialBatch={location.caseBatch} initialQuery={location.caseQuery} client={client} revision={revision} changed={() => setRevision(value => value + 1)}
      openCase={id => navigate({ module: 'cases', item: id })} /> : <Empty loading={!capabilities}>{capabilities ? '需要本部门案件分案权限' : '正在确认分案权限…'}</Empty>)}
    {active && tab === 'batches' && <Batches client={client} openBatch={openBatch} />}
    {active && tab === 'import' && (capabilities?.canImport ? <ImportCenter key={route} history={location.caseMode === 'history'} initialJob={location.item} client={client} openBatch={openBatch} onImported={() => setRevision(value => value + 1)} /> : <Empty loading={!capabilities}>{capabilities ? '需要本部门案件导入权限' : '正在确认导入权限…'}</Empty>)}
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
