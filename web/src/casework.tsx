import { useEffect, useRef, useState } from 'react';
import { Layers3 } from 'lucide-react';
import { type Client, errorText } from './api';
import { collator, Empty, Notice, PageControls, SearchInput, SortHeading, Tabs, useRows } from './ui';
import type { WorkbenchView } from './main';
import type { CaseRow } from './workspace-tools';
import CaseList from './modules/cases/case-list';
import CaseDetail from './modules/cases/case-detail';
import AssignmentWorkspace from './modules/cases/assignment-workspace';

import ImportCenter from './modules/cases/import-center';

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
    {tab === 'import' && <ImportCenter client={client} openBatch={openBatch} onImported={() => {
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
