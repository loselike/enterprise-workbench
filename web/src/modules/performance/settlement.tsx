import { useEffect, useState } from 'react';
import { ChevronRight, Download, FilePlus2, LockKeyhole, X } from 'lucide-react';
import { displayTime, errorText, money, postJSON, type Client } from '../../api';
import { Empty, Modal, Notice, PageControls, SearchInput } from '../../ui';
import './settlement.css';

const endpoint = '/performance/settlements';

type Amounts = {
  principalCents: number; recoveredCents: number; commissionCents: number; adjustmentCents: number; finalCents: number;
};
type Line = Amounts & { agent: string; recoveryBps: number };
type Batch = { id: string; revision: number; createdAt: string; createdBy: string; lockedAt?: string; lockedBy?: string };
type Settlement = {
  sourceCount: number; batch?: Batch; totals?: Amounts & { lineCount: number }; items: Line[]; hasNext: boolean;
};
type Adjustment = { id: number; deltaCents: number; reason: string; actor: string; createdAt: string };
type History = { items: Adjustment[]; hasNext: boolean };
type Dialog = { action: 'lock'; revision: number } | { action: 'adjust'; agent: string; revision: number };

const difference = (cents: number) => (cents > 0 ? '+' : '') + money(cents);
const percentage = (bps: number) => (bps / 100).toFixed(2) + '%';
const batchPath = (id: string) => endpoint + '/' + encodeURIComponent(id);

export default function CommissionSettlement({ client, department, month, onMonth }: {
  client: Client; department: string; month: string; onMonth: (month: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [agent, setAgent] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [data, setData] = useState<Settlement>();
  const [history, setHistory] = useState<History>();
  const [readError, setReadError] = useState('');
  const [historyError, setHistoryError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [generation, refresh] = useState(0);
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const batch = data?.batch;
  const batchID = batch?.id;
  const locked = !!batch?.lockedAt;
  const totals = data?.totals;

  useEffect(() => {
    setReadError('');
    setData(undefined);
    if (!month) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ month, q: query, page: String(page) });
    const timer = window.setTimeout(() => {
      client.json<Settlement>(endpoint + '?' + params, { signal: controller.signal })
        .then(value => { if (!controller.signal.aborted) setData(value); })
        .catch(cause => { if (!controller.signal.aborted) setReadError(errorText(cause)); });
    }, query ? 180 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [client, month, query, page, generation]);

  useEffect(() => {
    setHistory(undefined);
    setHistoryError('');
    if (!batchID || !agent) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ agent, page: String(historyPage) });
    client.json<History>(batchPath(batchID) + '/adjustments?' + params, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setHistory(value); })
      .catch(cause => { if (!controller.signal.aborted) setHistoryError(errorText(cause)); });
    return () => controller.abort();
  }, [client, batchID, agent, historyPage, generation]);

  async function run(command: () => Promise<unknown>, success: string, reload = true) {
    if (busy) return;
    setBusy(true);
    setNotice('');
    setActionError('');
    try {
      await command();
      setDialog(undefined);
      setNotice(success);
      if (reload) refresh(value => value + 1);
    } catch (cause) {
      setActionError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function selectAgent(next: string) {
    if (agent === next) return;
    setHistory(undefined);
    setHistoryPage(1);
    setAgent(next);
  }

  function open(next: Dialog) {
    setActionError('');
    setAmount('');
    setReason('');
    setDialog(next);
  }

  function close() {
    if (!busy) {
      setDialog(undefined);
      setActionError('');
    }
  }

  return <div className="settlement-workspace">
    <header className="section-header scope-heading">
      <h2>月度佣金结算</h2><span className="pill blue">{department}</span>
      <span className="pill amber">试运行快照</span><span className="muted">{month || '未选择佣金月'}</span>
      {batch && <span className={'pill ' + (locked ? 'green' : 'amber')}>{locked ? '已锁定' : '待核对'}</span>}
      {batch && <div className="toolbar push-end">
        {!locked && <button className="button primary" disabled={busy}
          onClick={() => open({ action: 'lock', revision: batch.revision })}><LockKeyhole size={16} />确认锁定</button>}
        <button className="button" disabled={!locked || busy} onClick={() => void run(() =>
          client.download(endpoint + '/payroll?' + new URLSearchParams({ month }), '试运行佣金工资表-' + month + '.xlsx'),
        '已生成 ' + month + ' 试运行工资表', false)}><Download size={16} />导出整月工资表</button>
      </div>}
    </header>
    <div className="toolbar pane-inset">
      <label className="inline-field">佣金月<input type="month" min="1900-01" value={month}
        disabled={busy} onChange={event => {
          setData(undefined); setPage(1); setQuery(''); selectAgent(''); setNotice(''); setActionError('');
          onMonth(event.target.value);
        }} /></label>
      {batch && <SearchInput label="搜索结算业务员" value={query} onChange={value => { setQuery(value); setPage(1); }}
        placeholder="按业务员编号搜索" />}
      {(actionError && !dialog) && <button className="text-button" onClick={() => {
        setActionError(''); refresh(value => value + 1);
      }}>刷新批次</button>}
    </div>
    <div className="settlement-scope pane-inset">
      <p><strong>结算流程</strong> <span>核对 <ChevronRight size={13} aria-hidden="true" /> 调整 <ChevronRight size={13} aria-hidden="true" />
        锁定 <ChevronRight size={13} aria-hidden="true" /> 导出</span></p>
      <p className="muted">整批合计覆盖本月全部业务员。工资表按所选佣金月导出整批锁定记录。</p>
      <p className="muted">金额来自月度演示快照。逐案、逐笔还款和计算版本待接入。</p>
    </div>

    {(notice || readError || (actionError && !dialog)) && <div className="pane-inset">
      {notice && <Notice tone="success">{notice}</Notice>}
      {readError && <Notice>{readError} <button className="text-button" onClick={() => refresh(value => value + 1)}>重试</button></Notice>}
      {actionError && !dialog && <Notice>{actionError}</Notice>}
    </div>}

    {!month && <Empty>请选择佣金月</Empty>}
    {month && !data && !readError && <Empty loading>正在读取结算批次…</Empty>}
    {data && !batch && <>
      <Empty>{data.sourceCount ? `该月有 ${data.sourceCount} 条试运行快照可核对` : '该月暂无可结算的试运行快照'}</Empty>
      {!!data.sourceCount && <div className="toolbar pane-inset settlement-create">
        <button className="button primary" disabled={busy} onClick={() => void run(() =>
          client.json(endpoint, postJSON({ month })), '已生成待核对批次')}><FilePlus2 size={16} />生成结算批次</button>
      </div>}
    </>}

    {batch && totals && <>
      <div className="settlement-summary-heading"><h3>整批结算合计</h3><span className="muted">{month}{query.trim() && ' · 业务员筛选仅影响明细'}</span></div>
      <dl className="settlement-totals" aria-label="整批结算合计">
        <div><dt>佣金快照合计</dt><dd>{money(totals.commissionCents)}</dd></div>
        <div><dt>差异调整合计</dt><dd>{difference(totals.adjustmentCents)}</dd></div>
        <div><dt>试运行结算佣金</dt><dd>{money(totals.finalCents)}</dd></div>
        <div><dt>业务员数</dt><dd>{totals.lineCount}</dd></div>
      </dl>
      <div className="settlement-meta pane-inset muted">
        <span>批次 {batch.id}</span><span>{batch.createdBy} 生成于 {displayTime(batch.createdAt)}</span>
        {batch.lockedAt && <span>{batch.lockedBy} 锁定于 {displayTime(batch.lockedAt)}</span>}
      </div>
      <div className="table-scroll"><table aria-label="月度佣金结算明细">
        <thead><tr><th scope="col">业务员编号</th><th scope="col" className="number">委托金额</th>
          <th scope="col" className="number">回收金额</th><th scope="col" className="number">回收比例</th>
          <th scope="col" className="number">佣金快照</th><th scope="col" className="number">调整合计</th>
          <th scope="col" className="number">结算佣金</th>{!locked && <th scope="col">操作</th>}</tr></thead>
        <tbody>{data.items.map(row => <tr key={row.agent} className={agent === row.agent ? 'selected-row' : undefined}>
          <td><button className="text-button" aria-expanded={agent === row.agent}
            onClick={() => selectAgent(agent === row.agent ? '' : row.agent)}>{row.agent}</button></td>
          <td className="number">{money(row.principalCents)}</td><td className="number">{money(row.recoveredCents)}</td>
          <td className="number">{percentage(row.recoveryBps)}</td><td className="number">{money(row.commissionCents)}</td>
          <td className="number">{difference(row.adjustmentCents)}</td><td className="number">{money(row.finalCents)}</td>
          {!locked && <td><button className="text-button" disabled={busy} onClick={() => open({
            action: 'adjust', agent: row.agent, revision: batch.revision,
          })}>登记调整</button></td>}
        </tr>)}</tbody>
      </table></div>
      {!data.items.length && <Empty>暂无匹配的业务员</Empty>}
      {(page > 1 || data.hasNext) && <PageControls page={page} canNext={data.hasNext} onPage={setPage} />}
      {agent && <section className="settlement-history" aria-label="结算来源与调整记录">
        <header className="section-header"><h3>{agent} 的结算追溯</h3>
          <button className="icon-button push-end" aria-label="关闭结算追溯" onClick={() => selectAgent('')}><X size={16} /></button>
        </header>
        <dl className="facts pane-inset"><div><dt>数据来源</dt><dd>{month} 月度演示快照 · {agent}</dd></div></dl>
        {historyError && <div className="pane-inset"><Notice>{historyError}</Notice></div>}
        {!history && !historyError && <Empty loading>正在读取调整记录…</Empty>}
        {history?.items.length === 0 && <Empty>暂无调整记录</Empty>}
        {!!history?.items.length && <div className="table-scroll"><table aria-label="佣金调整记录">
          <thead><tr><th scope="col">调整金额</th><th scope="col">调整原因</th><th scope="col">操作人</th><th scope="col">登记时间</th></tr></thead>
          <tbody>{history.items.map(item => <tr key={item.id}><td>{difference(item.deltaCents)}</td>
            <td className="settlement-reason">{item.reason}</td><td>{item.actor}</td><td>{displayTime(item.createdAt)}</td>
          </tr>)}</tbody>
        </table></div>}
        {history && (historyPage > 1 || history.hasNext) && <PageControls page={historyPage} canNext={history.hasNext}
          onPage={setHistoryPage} />}
      </section>}
    </>}

    {dialog?.action === 'adjust' && batch && <Modal title="登记佣金调整" close={close}>
      <form className="settlement-form pane-inset" onSubmit={event => {
        event.preventDefault();
        const deltaCents = Math.round(Number(amount) * 100);
        if (!deltaCents) {
          setActionError('调整金额不能为零');
          return;
        }
        void run(() => client.json(batchPath(batch.id) + '/adjustments', postJSON({
          agent: dialog.agent, deltaCents, reason, revision: dialog.revision,
        })).then(() => selectAgent(dialog.agent)), '已登记佣金调整');
      }}>
        <span>{dialog.agent} · {month}</span>
        <label className="field">调整金额（元）<input value={amount} onChange={event => setAmount(event.target.value)}
          type="number" min="-9999999999.99" max="9999999999.99" step="0.01" required disabled={busy} /></label>
        <label className="field">调整原因<input required maxLength={240} value={reason}
          onChange={event => setReason(event.target.value)} disabled={busy} /></label>
        {actionError && <Notice>{actionError}</Notice>}
        <div className="toolbar"><button className="button push-end" type="button" disabled={busy} onClick={close}>取消</button>
          <button className="button primary" type="submit" disabled={busy}>保存调整</button></div>
      </form>
    </Modal>}

    {dialog?.action === 'lock' && batch && totals && <Modal title="锁定试运行结算" close={close} initialFocus=".settlement-form button[type=button]">
      <div className="settlement-form pane-inset">
        <p>{month} 月度结算 · {totals.lineCount} 名业务员</p>
        <p>结算佣金 {money(totals.finalCents)}，其中调整 {difference(totals.adjustmentCents)}。</p>
        <p className="muted">锁定后可导出整月工资表，批次及调整记录将保留供核对。</p>
        {actionError && <Notice>{actionError}</Notice>}
        <div className="toolbar"><button className="button push-end" disabled={busy} type="button" onClick={close}>取消</button>
          <button className="button primary" disabled={busy} onClick={() => void run(() => client.json(
            batchPath(batch.id) + '/lock', postJSON({ revision: dialog.revision }),
          ), '已锁定结算批次')}>锁定批次</button></div>
      </div>
    </Modal>}
  </div>;
}
