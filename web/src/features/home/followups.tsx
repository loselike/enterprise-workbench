import { useCallback, useEffect, useState } from 'react';
import { errorText, postJSON } from '../../api';
import { Modal, Notice, PageControls } from '../../ui';
import { useVisiblePolling } from '../../use-visible-polling';
import type { CaseRow } from '../../workspace-tools';
import { PanelError } from './activity';
import type { OperationProps } from './queue';

type Reminder = { id: string; caseId: string; sourceId: string; title: string; dueAt: string };
type Result = { items: Reminder[]; total: number; overdue: number; now: string };
const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });

export function Followups({ client, navigate, target, clear, compact }: OperationProps & { target?: CaseRow; clear: () => void; compact?: boolean }) {
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [close, setClose] = useState<{ row: Reminder; action: 'done' | 'cancelled' }>();
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const data = await client.json<Result>('/home/followups?page=' + page, { signal });
      if (signal.aborted) return;
      if (!data.items.length && page > 1) { setPage(1); return; }
      setResult(data); setError('');
    } catch (cause) { if (!signal.aborted) setError(errorText(cause)); }
  }, [client, page]);
  useVisiblePolling(load, 60000, { refresh: revision });
  useEffect(() => { setProblem(''); }, [target, close]);
  const dismiss = () => { clear(); setClose(undefined); };
  async function submit(body: object) {
    if (busy) return;
    setBusy(true); setProblem('');
    try {
      await client.json('/home/followups', postJSON(body));
      setPage(1); dismiss();
    } catch (cause) { setProblem(errorText(cause)); }
    finally { setBusy(false); refresh(n => n + 1); }
  }
  if (compact && !result?.total && !error) return null;
  return <section className="surface">
    <header className="section-header"><h2>我的待办 {result && '· ' + result.total}</h2>
      {!!result?.overdue && <span role="status" className="pill red">{result.overdue} 项已超期</span>}
      <button className="text-button push-end" onClick={() => refresh(n => n + 1)}>刷新</button></header>
    {error ? <PanelError message={error} retry={() => refresh(n => n + 1)} /> : !result ? <p className="home-note">正在读取…</p>
      : !result.total ? <p className="home-note">暂无待办，可在“我的案件”中设置跟进时间。</p>
      : <>{result.items.map(row => <div className="home-task" key={row.id}>
        <button className="text-button" onClick={() => navigate({ module: 'cases', caseMode: 'mine', item: row.caseId })}>{row.title}</button>
        <small>{row.sourceId}</small>
        <div className="toolbar"><time className={Date.parse(row.dueAt) <= Date.parse(result.now) ? 'pill red' : 'muted'}>{date.format(new Date(row.dueAt))}</time>
        <button className="text-button push-end" onClick={() => setClose({ row, action: 'done' })}>完成</button>
        <button className="text-button" onClick={() => setClose({ row, action: 'cancelled' })}>取消待办</button></div>
      </div>)}
      {result.total > 12 && <PageControls page={page} canNext={page * 12 < result.total} onPage={n => { setResult(undefined); setPage(n); }} />}</>}
    {(target || close) && <Modal title={target ? '新建案件待办' : '确认处理待办'} close={dismiss} closeDisabled={busy}>
      <form className="home-stack pane-inset" onSubmit={event => {
        event.preventDefault();
        if (target) {
          const data = new FormData(event.currentTarget);
          void submit({ caseId: target.id, action: 'create', title: data.get('title'), dueAt: data.get('due') + ':00+08:00' });
        } else if (close) void submit({ id: close.row.id, caseId: close.row.caseId, action: close.action });
      }}>
        <strong>{target?.sourceId ?? close?.row.sourceId}</strong>
        {target ? <><label className="field">跟进事项<input name="title" maxLength={80} required placeholder="如：核对委案材料" /></label>
          <label className="field">截止时间（北京时间）<input type="datetime-local" name="due" required max="9999-12-31T23:59" /></label>
          <small>仅本人可见，每案同时保留一条待办。改派后自动关闭。</small></>
          : <p>确认{close?.action === 'done' ? '完成' : '取消'}“{close?.row.title}”？案件状态和归属不受影响。</p>}
        {problem && <Notice>{problem}</Notice>}
        <div className="toolbar"><button type="button" disabled={busy} className="button" onClick={dismiss}>返回</button>
          <button className="button primary" disabled={busy}>{busy ? '提交中…' : target ? '创建待办' : '确认'}</button></div>
      </form></Modal>}
  </section>;
}
