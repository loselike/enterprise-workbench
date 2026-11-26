import { useEffect, useState, type FormEvent } from 'react';
import { type Client, errorText } from '../../api';
import { Empty, Notice, PAGE_SIZE, PageControls, SearchInput, SortHeading } from '../../ui';
import type { CaseRow } from '../../workspace-tools';
import './case-list.css';

type Filters = { q: string; batch: string; system: string; assignee: string; ownership: string };
type SortKey = 'sourceId' | 'serial' | 'batch' | 'system' | 'assignee';
type CasePage = { rows: (CaseRow & { system: string })[]; total: number; page: number };
type FilterOptions = { systems: string[]; assignees: string[] };

const blankFilters: Filters = { q: '', batch: '', system: '', assignee: '', ownership: '' };
const columns: { key: SortKey; label: string }[] = [
  { key: 'sourceId', label: '原案件 ID' }, { key: 'serial', label: '个案序列号' },
  { key: 'batch', label: '委案批次' }, { key: 'system', label: '来源系统' },
  { key: 'assignee', label: '当前归属' },
];

export default function CaseList({ client, selected, select, initialBatch, unassigned, active, revision }: {
  client: Client; selected?: string; select: (id?: string, trigger?: HTMLButtonElement) => void; initialBatch: string;
  unassigned: boolean; active: boolean; revision: number;
}) {
  const [draft, setDraft] = useState<Filters>(() => ({
    ...blankFilters, batch: initialBatch, ownership: unassigned ? 'unassigned' : '',
  }));
  const [filters, setFilters] = useState(draft);
  const [sort, setSort] = useState<{ key: SortKey; direction: 'asc' | 'desc' }>({ key: 'sourceId', direction: 'asc' });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(PAGE_SIZE);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: CasePage; error?: string }>();
  const [options, setOptions] = useState<FilterOptions>();
  const [optionsError, setOptionsError] = useState('');
  const url = '/cases/workspace?' + new URLSearchParams({
    ...filters, page: String(page), size: String(size), sort: sort.key, direction: sort.direction,
  });
  const key = url + '#' + revision + ':' + attempt;
  const current = result?.key === key ? result : undefined;
  const currentPage = current?.data;
  const canReset = Object.values(draft).some(Boolean) || Object.values(filters).some(Boolean);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    client.json<CasePage>(url, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ key, data }); })
      .catch(cause => { if (!controller.signal.aborted) setResult({ key, error: errorText(cause) }); });
    return () => controller.abort();
  }, [active, client, url, key]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    client.json<FilterOptions>('/cases/workspace/options', { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) {
        setOptions(data);
        setOptionsError('');
      }
    }).catch(cause => { if (!controller.signal.aborted) setOptionsError(errorText(cause)); });
    return () => controller.abort();
  }, [active, client, revision, attempt]);

  function change(field: keyof Filters, value: string) {
    setDraft(previous => ({ ...previous, [field]: value }));
  }

  function apply(next: Filters) {
    setFilters({ ...next, q: next.q.trim(), batch: next.batch.trim() });
    setPage(1);
    setAttempt(value => value + 1);
    select(undefined);
  }

  function filter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    apply(draft);
  }

  return <div className="record-list">
    <form className="pane-inset case-filters" aria-label="案件高级筛选" onSubmit={filter}>
      <div className="case-filter-fields">
        <div className="case-field">
          <span aria-hidden="true">案件关键词</span>
          <SearchInput label="搜索案件" value={draft.q} onChange={value => change('q', value)}
            placeholder="案件 ID、序列号或批次号" />
        </div>
        <label className="case-field">委案批次
          <input value={draft.batch} onChange={event => change('batch', event.target.value)} placeholder="输入完整批次号" />
        </label>
        <label className="case-field">来源系统
          <select value={draft.system} onChange={event => change('system', event.target.value)}>
            <option value="">全部来源</option>
            {options?.systems.map(system => <option key={system}>{system}</option>)}
          </select>
        </label>
        <label className="case-field">当前归属
          <select value={draft.assignee} onChange={event => change('assignee', event.target.value)}>
            <option value="">全部人员</option>
            {options?.assignees.map(assignee => <option key={assignee}>{assignee}</option>)}
          </select>
        </label>
        <label className="case-field">分配状态
          <select aria-label="案件归属筛选" value={draft.ownership} onChange={event => change('ownership', event.target.value)}>
            <option value="">全部状态</option><option value="assigned">已分配</option><option value="unassigned">未分配</option>
          </select>
        </label>
        <div className="case-filter-actions">
          <button className="button primary">查询</button>
          <button className="button" type="button" disabled={!canReset} onClick={() => { setDraft(blankFilters); apply(blankFilters); }}>重置</button>
        </div>
      </div>
    </form>
    {(current?.error || optionsError) && <div className="pane-inset">
      <Notice>{current?.error ?? '来源和人员选项读取失败。' + optionsError}</Notice>
    </div>}
    <div className="table-scroll"><table className="case-results" aria-label="案件列表">
      <thead><tr>
        {columns.map(column => <SortHeading key={column.key}
          order={sort.key === column.key ? sort.direction === 'asc' ? 'ascending' : 'descending' : undefined}
          onClick={() => {
            setPage(1);
            setSort(previous => ({ key: column.key, direction: previous.key === column.key && previous.direction === 'asc' ? 'desc' : 'asc' }));
          }}>{column.label}</SortHeading>)}
        <th scope="col">分配状态</th><th scope="col">操作</th>
      </tr></thead>
      <tbody>{currentPage?.rows.map(row => <tr className={selected === row.id ? 'selected-row' : undefined} key={row.id}>
        <td className="reference"><button className="text-button case-reference" title={row.sourceId} aria-controls={selected === row.id ? 'case-detail' : undefined} onClick={event => select(row.id, event.currentTarget)}>{row.sourceId}</button></td>
        <td><span className="cell-long" title={row.serial}>{row.serial}</span></td>
        <td><span className="cell-long" title={row.batch}>{row.batch}</span></td>
        <td><span className="cell-long" title={row.system}>{row.system}</span></td>
        <td><span className="cell-long" title={row.assignee ?? undefined}>{row.assignee || '—'}</span></td>
        <td><span className={'pill ' + (row.assignee ? 'blue' : 'amber')}>{row.assignee ? '已分配' : '未分配'}</span></td>
        <td><button className="text-button" aria-pressed={selected === row.id} aria-controls={selected === row.id ? 'case-detail' : undefined} onClick={event => select(row.id, event.currentTarget)}>查看详情</button></td>
      </tr>)}</tbody>
    </table></div>
    {!current && <Empty loading>正在读取案件…</Empty>}
    {currentPage?.total === 0 && <Empty>暂无匹配案件</Empty>}
    {currentPage && <PageControls page={currentPage.page} onPage={setPage} canNext={currentPage.page * size < currentPage.total}>
      <span className="case-page-summary"><span aria-live="polite">共 {currentPage.total} 条案件</span>
        <select aria-label="案件每页条数" value={size} onChange={event => { setPage(1); setSize(Number(event.target.value)); }}>
          {[12, 24, 48].map(value => <option key={value} value={value}>{value} 条/页</option>)}
        </select>
      </span>
    </PageControls>}
  </div>;
}
