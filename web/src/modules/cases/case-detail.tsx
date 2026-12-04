import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, BriefcaseBusiness, UserRound, X } from 'lucide-react';
import { ApiError, type Client, displayTime, errorText, postJSON } from '../../api';
import { Empty, Modal, Notice, PageControls, useWideDetail } from '../../ui';
import './case-detail.css';

type Assignment = {
  id: string;
  sourceTaskId: string;
  previousAssignee: string | null;
  assignedAssignee: string;
  assignedAt: string;
};
type Trace = {
  case: { sourceSystem: string; sourceCaseId: string; caseSerial: string; currentAssignee: string | null };
  batch: { sourceBatchCode: string };
  assignments: Assignment[];
  cpms?: CPMSDetail;
};

type SourceField = { label: string; value: string };
type CPMSDetail = {
  fields: SourceField[];
  paymentStatus: 'restricted' | 'no-key' | 'ambiguous' | 'checked';
  repayments: { id: string; date: string; fields: SourceField[] }[];
  hasNextPayments: boolean;
};
const emptyPayments: Record<CPMSDetail['paymentStatus'], string> = {
  restricted: '还款明细仅向有业绩结算权限的人员开放',
  'no-key': '源案件 ID 无法用于关联还款',
  ambiguous: '同一案件 ID 有多条委案，尚未关联还款',
  checked: '暂无可关联的还款记录',
};
const recentLimit = 6;

export default function CaseDetail({ id, client, revision, mayAssign, mayReassign, close, onAssignment }: {
  id: string; client: Client; revision: number; mayAssign: boolean; mayReassign: boolean; close: () => void; onAssignment: () => void;
}) {
  const [result, setResult] = useState<{ trace: Trace; revision: number; retry: number; paymentPage: number }>();
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [paymentPage, setPaymentPage] = useState(1);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [options, setOptions] = useState<{ code: string; name: string }[]>();
  const [optionsError, setOptionsError] = useState('');
  const imported = id.startsWith('cpms-');
  useEffect(() => {
    if (imported) return;
    const controller = new AbortController();
    client.json<{ code: string; name: string }[]>('/cases/assignment-people', { signal: controller.signal })
      .then(rows => { if (!controller.signal.aborted) { setOptions(rows); setOptionsError(''); } })
      .catch(cause => { if (!controller.signal.aborted) setOptionsError(errorText(cause)); });
    return () => controller.abort();
  }, [client, imported, revision, retry]);
  const route = '/cases/' + encodeURIComponent(id);
  const trace = result?.trace;
  const refreshing = result?.revision !== revision || result.retry !== retry;

  const wide = useWideDetail();

  useEffect(() => {
    if (wide) closeButton.current?.focus({ preventScroll: true });
  }, [wide]);

  useEffect(() => {
    const controller = new AbortController();
    const pageQuery = paymentPage > 1 ? '?repaymentPage=' + paymentPage : '';
    client.json<Trace>(route + '/trace' + pageQuery, { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted) {
          setResult({ trace: { ...result, assignments: [...result.assignments].reverse() }, revision, retry, paymentPage });
          setLoadError('');
        }
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) setResult(undefined);
        setLoadError(errorText(cause));
      });
    return () => controller.abort();
  }, [client, route, revision, retry, paymentPage]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const assignee = new FormData(form).get('assignee');
    if (typeof assignee !== 'string' || !assignee) return;
    setBusy(true);
    setDone(false);
    setActionError('');
    try {
      await client.json(route + '/assignments', postJSON({ assignee }));
      form.reset();
      setDone(true);
      onAssignment();
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  const currentAssignee = trace?.case.currentAssignee;
  const assigneeLabel = currentAssignee && options?.find(person => person.code === currentAssignee)?.name;
  const canAssign = options?.some(person => person.code !== currentAssignee) ?? false;
  const records = trace?.assignments ?? [];
  const visibleRecords = showAll ? records : records.slice(0, recentLimit);

  const detail = <div className="case-detail-content">
    <div className="detail-body">
      {loadError && <div className="case-detail-retry">
        <Notice>{loadError}</Notice>
        <button className="button" onClick={() => { setLoadError(''); setRetry(value => value + 1); }}>重新读取案件详情</button>
      </div>}
      {!trace && !loadError && <Empty loading>正在读取案件详情…</Empty>}
      {trace && <>
        <div className="case-identity">
          <span className="result-icon"><BriefcaseBusiness size={18} aria-hidden="true" /></span>
          <div>
            <small>原案件 ID</small>
            <strong>{trace.case.sourceCaseId}</strong>
          </div>
          <span className={trace.cpms || currentAssignee ? 'pill blue' : 'pill amber'}>
            {trace.cpms ? '已导入' : currentAssignee ? '已分配' : '未分配'}
          </span>
        </div>
        <section aria-labelledby="case-basics-title" className="case-detail-section">
          <h3 id="case-basics-title">基本信息</h3>
          <dl className="facts">
            <div><dt>{trace.cpms ? '案件编号' : '个案序列号'}</dt><dd>{trace.case.caseSerial || '—'}</dd></div>
            <div><dt>委案批次</dt><dd>{trace.batch.sourceBatchCode}</dd></div>
            <div><dt>来源系统</dt><dd>{trace.case.sourceSystem}</dd></div>
          </dl>
        </section>
        {trace.cpms ? <ImportedCaseSections detail={trace.cpms} page={result?.paymentPage ?? 1} onPage={setPaymentPage}
          loading={!loadError && paymentPage !== result?.paymentPage} />
          : <>
            <section aria-labelledby="case-ownership-title" className="case-detail-section">
              <h3 id="case-ownership-title">当前归属</h3>
              <dl className="facts">
                <div><dt>当前处理人</dt><dd aria-live="polite">{assigneeLabel || currentAssignee || '未分配'}</dd></div>
                <div><dt>最近分案</dt><dd>{records[0] ? <time dateTime={records[0].assignedAt}>{displayTime(records[0].assignedAt)}</time> : '—'}</dd></div>
              </dl>
              {optionsError && <Notice>{optionsError}</Notice>}
              {mayAssign && (!currentAssignee || mayReassign) && <form className="assignment-form" aria-label="手工分案" onSubmit={submit}>
                <select name="assignee" aria-label="手工分案人员" required defaultValue="" disabled={busy || refreshing || !!loadError || !canAssign}>
                  <option value="" disabled>{!options ? '读取可接案员工…' : canAssign ? '选择本部门员工' : '暂无其他可接案员工'}</option>
                  {options?.map(person => <option key={person.code} value={person.code} disabled={currentAssignee === person.code}>
                    {person.name === person.code ? person.code : person.name + ' · ' + person.code}
                  </option>)}
                </select>
                <button className="button primary" disabled={busy || refreshing || !!loadError || !canAssign}>{busy ? '分案中…' : '确认分案'}</button>
              </form>}
              {actionError && <Notice>{actionError}</Notice>}
              {done && <Notice tone="success">分案已保存。</Notice>}
            </section>
            <section aria-labelledby="case-history-title" className="case-detail-section">
              <div className="case-history-heading"><h3 id="case-history-title">分案历史</h3><small>{records.length} 条记录</small></div>
              {records.length === 0 && <p className="muted">暂无分案历史</p>}
              {records.length > 0 && <ol id="case-assignment-timeline" className="timeline" aria-label="分案历史，最近一条在前">
                {visibleRecords.map(row => <li key={row.id}>
                  <span className="timeline-icon"><UserRound size={14} aria-hidden="true" /></span>
                  <div className="case-history-event">
                    <div className="case-history-label">
                      <strong>{row.previousAssignee ? '变更归属' : '分案'}</strong>
                      <time dateTime={row.assignedAt}>{displayTime(row.assignedAt)}</time>
                    </div>
                    <p>{row.previousAssignee || '未分配'} <ArrowRight size={13} aria-label="分配给" role="img" /> <strong>{row.assignedAssignee}</strong></p>
                    <small>任务编号 {row.sourceTaskId}</small>
                  </div>
                </li>)}
              </ol>}
              {records.length > recentLimit && <button className="text-button" type="button" aria-controls="case-assignment-timeline"
                aria-expanded={showAll} onClick={() => setShowAll(value => !value)}>{showAll ? '收起较早记录' : '查看全部分案记录'}</button>}
            </section>
          </>}
      </>}
    </div>
  </div>;

  if (!wide) return <Modal id="case-detail" title="案件详情" variant="side" close={close}>{detail}</Modal>;

  return <aside id="case-detail" className="detail-pane case-details" aria-label="案件详情"
    onKeyDown={event => {
      if (event.key === 'Escape' && !(event.target instanceof HTMLSelectElement)) close();
    }}>
    <header className="detail-header">
      <h2>案件详情</h2>
      <button ref={closeButton} type="button" className="icon-button" aria-label="关闭案件详情" onClick={close}><X size={17} /></button>
    </header>
    {detail}
  </aside>;
}

function ImportedCaseSections({ detail, page, onPage, loading }: {
  detail: CPMSDetail; page: number; onPage: (page: number) => void; loading: boolean;
}) {
  return <>
    <section aria-labelledby="cpms-assignment-title" className="case-detail-section cpms-case-section">
      <h3 id="cpms-assignment-title">来源委案信息</h3>
      <SourceFacts fields={detail.fields} />
    </section>
    <section aria-labelledby="cpms-repayments-title" className="case-detail-section cpms-case-section">
      <h3 id="cpms-repayments-title">还款记录</h3>
      {loading ? <Empty loading>正在读取还款记录…</Empty> : <>
        {detail.repayments.length > 0 ? <ul className="case-repayments">
          {detail.repayments.map(row => <li key={row.id}>
            <strong><time dateTime={row.date}>{row.date}</time></strong>
            <SourceFacts fields={row.fields} />
          </li>)}
        </ul> : <p className="muted">{emptyPayments[detail.paymentStatus]}</p>}
        {(page > 1 || detail.hasNextPayments) && <PageControls page={page} onPage={onPage} canNext={detail.hasNextPayments} />}
      </>}
    </section>
  </>;
}

function SourceFacts({ fields }: { fields: SourceField[] }) {
  return <dl className="facts">{fields.map(field => <div key={field.label}>
    <dt>{field.label}</dt><dd>{field.value}</dd>
  </div>)}</dl>;
}
