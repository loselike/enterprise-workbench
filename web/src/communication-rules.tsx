import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowLeftRight, ArrowRight, History, MoreHorizontal, Plus } from 'lucide-react';
import { type Client, displayTime, errorText } from './api';
import Directory from './directory';
import { departmentName, put, useDirectory, type CommunicationDepartment, type Rule, type RuleKind } from './directory-data';
import { Matrix, PolicyDialog } from './communication-permissions';
import { Empty, Modal, Notice, PageControls, Tabs } from './ui';

const ruleNames = { same: '部门双向通信', lead: '上级单向通知', specified: '指定部门通信' };
const priority = { specified: 2, lead: 3, same: 4 };
type RuleAudit = Pick<Rule, 'kind' | 'scope' | 'from' | 'to'> & {
  id: number; action: string; actor: string; createdAt: string; department: string; before?: Rule | null; after?: Rule | null;
};
const ruleKey = (rule: Pick<Rule, 'kind' | 'scope' | 'from' | 'to'>) => JSON.stringify([rule.kind, rule.scope, ...[rule.from, rule.to].sort()]);
const ruleQuery = (rule: Pick<Rule, 'scope' | 'from' | 'to'>) => new URLSearchParams({ scope: rule.scope, from: rule.from, to: rule.to });

type AuditPage = { items: RuleAudit[]; nextBefore: number };

function useRuleAudit(client: Client, query: string, enabled: boolean, revision = 0) {
  const [result, setResult] = useState<{ query: string; data?: AuditPage; error?: string }>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    client.json<AuditPage>('/directory/rule-activity?' + query, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ query, data }); })
      .catch(cause => { if (!controller.signal.aborted) setResult({ query, error: errorText(cause) }); });
    return () => controller.abort();
  }, [client, query, enabled, revision]);
  return result?.query === query ? result : undefined;
}

function direction(mask: number) {
  const starts = mask & 5;
  if (starts === 5) return { label: '双向发起', detail: '双方可主动发起', tone: 'blue', icon: ArrowLeftRight };
  if (starts === 1 || starts === 4) return {
    label: '单向发起', detail: (starts === 1 ? '正向' : '反向') + ((mask & (starts === 1 ? 8 : 2)) ? ' · 对方可回复' : ''), tone: 'amber', icon: starts === 1 ? ArrowRight : ArrowLeft,
  };
  return { label: mask ? '仅回复' : '禁止通信', detail: '', tone: mask ? 'amber' : 'red', icon: undefined };
}

function ruleScope(rule: Rule, departments: CommunicationDepartment[]) {
  if (rule.kind === 'specified') {
    const label = (id: string) => departments.find(item => item.id === id)?.name ?? departmentName(id);
    return rule.from && rule.to ? label(rule.from) + ' → ' + label(rule.to) : '请选择来源和目标部门';
  }
  const scope = rule.scope ? departmentName(rule.scope) : '全企业';
  return scope + ' · ' + (rule.kind === 'lead' ? '上级与本部门成员' : '同部门成员');
}

function ruleDescription(rule: Rule) {
  if (!rule.enabled) return '已停用';
  const { label, detail } = direction(rule.mask);
  return [label, detail].filter(Boolean).join(' · ');
}

const defaultRule = (kind: RuleKind): Rule => ({
  kind, enabled: true, mask: kind === 'same' ? 15 : kind === 'lead' ? 11 : 3,
  from: '', to: '', scope: '',
});

const views = [{ id: 'configuration', text: '规则配置' }, { id: 'people', text: '人员权限' }] as const;

export default function CommunicationRules({ client, auditReader }: { client: Client; auditReader: boolean }) {
  const { data, error, reload } = useDirectory(client);
  const [view, setView] = useState<typeof views[number]['id']>('configuration');

  if (!data) return error ? <Notice>{error}</Notice> : <Empty loading>正在读取通信规则…</Empty>;
  return <section className="rules-workspace" aria-label="通信规则管理">
    <div className="surface communication-nav communication-secondary-nav">
      <Tabs items={views} value={view} onChange={setView} label="通信规则视图" />
    </div>
    {view === 'configuration' ? <RuleConfiguration client={client} rules={data.rules} canManage={data.canManage} canManageGlobal={data.canManageGlobalRules} ownDepartment={data.department} departments={data.departments ?? []}
      loadError={error} reload={reload} auditReader={auditReader} /> : <Directory client={client} data={data} error={error} reload={reload} permissions />}
  </section>;
}

function RuleConfiguration({ client, rules, canManage, canManageGlobal, ownDepartment, departments, auditReader, loadError, reload: refresh }: {
  client: Client; rules: Rule[]; canManage: boolean; canManageGlobal: boolean; ownDepartment: string; departments: CommunicationDepartment[]; auditReader: boolean; loadError: string; reload: () => void;
}) {
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [modal, setModal] = useState<'rule' | 'delete'>();
  const [editing, setEditing] = useState<Rule>();
  const [history, setHistory] = useState<Rule | 'all'>();
  const [creating, setCreating] = useState(false);
  const [auditRevision, setAuditRevision] = useState(0);
  const audit = useRuleAudit(client, 'view=latest', auditReader, auditRevision);
  const ordered = [...rules].sort((a, b) => priority[a.kind] - priority[b.kind]);
  const availableKinds: RuleKind[] = canManageGlobal ? ['specified', 'lead', 'same'] : ['lead', 'same'];

  function reload(message: string) {
    setError('');
    setSaved(message);
    refresh();
    setAuditRevision(value => value + 1);
  }

  async function updateRule(rule: Rule, create = false) {
    await client.json('/directory/rules/' + rule.kind + (create ? '?create=1' : ''), put(rule));
    reload('通信规则已保存。');
  }

  async function toggle(rule: Rule) {
    setPending(true);
    setError('');
    setSaved('');
    try {
      await updateRule({ ...rule, enabled: !rule.enabled });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setPending(false);
    }
  }

  return <>
    {(loadError || error || saved) && <div className="directory-feedback">{loadError || error
      ? <Notice>{loadError || error}</Notice> : <Notice tone="success">{saved}</Notice>}</div>}
    <section className="surface rule-panel" aria-labelledby="rules-title">
      <header className="section-header"><h2 id="rules-title">通信规则</h2>
        <div className="detail-actions push-end">
          {auditReader && <button className="button" onClick={() => setHistory('all')}><History size={15} />操作记录</button>}
          {canManage && <button className="button primary" disabled={pending} onClick={() => {
            setCreating(true); setEditing({ ...defaultRule(availableKinds[0]), scope: canManageGlobal ? '' : ownDepartment }); setModal('rule');
          }}><Plus size={15} />添加规则</button>}
        </div>
      </header>
      <div className="rule-order">
        <strong>单聊执行顺序</strong>
        <span>系统管理员 <ArrowRight size={12} /> 人员设置 <ArrowRight size={12} /> 指定部门 <ArrowRight size={12} /> 上级通知 <ArrowRight size={12} /> 部门规则 <ArrowRight size={12} /> 默认双向</span>
      </div>
      <div className="table-scroll"><table aria-label="通信规则" className="rule-table">
        <thead><tr><th scope="col">优先级</th><th scope="col">规则名称</th><th scope="col">适用范围</th><th scope="col">通信方向</th>
          <th scope="col">启用状态</th>{auditReader && <th scope="col">最近修改</th>}{(canManage || auditReader) && <th scope="col">操作</th>}</tr></thead>
        <tbody>{ordered.map(rule => {
          const latest = audit?.data?.items.find(event => ruleKey(event) === ruleKey(rule) && event.action === 'communication_rule_save');
          const editable = canManage && (canManageGlobal || (rule.kind !== 'specified' && rule.scope === ownDepartment));
          const mode = direction(rule.mask);
          const DirectionIcon = mode.icon;
          return <tr key={ruleKey(rule)}>
            <td className="rule-priority">{priority[rule.kind]}</td>
            <th scope="row">{ruleNames[rule.kind]}</th>
            <td>{ruleScope(rule, departments)}</td>
            <td><span className={'pill rule-direction ' + mode.tone}>{DirectionIcon && <DirectionIcon size={13} />}{mode.label}</span>
              {mode.detail && <small className="rule-secondary">{mode.detail}</small>}</td>
            <td><div className="rule-enabled">{editable && <button className="policy-switch" role="switch" aria-checked={rule.enabled}
              aria-label={ruleNames[rule.kind] + '启用'} disabled={pending} onClick={() => void toggle(rule)} />}
              <small>{rule.enabled ? '已启用' : '已停用'}</small></div></td>
            {auditReader && <td>{latest ? <><span>{latest.actor}</span><time className="rule-secondary" dateTime={latest.createdAt}>{displayTime(latest.createdAt)}</time></>
              : <small>{audit?.error ? '读取失败' : audit?.data ? '暂无记录' : '读取中…'}</small>}</td>}
            {(canManage || auditReader) && <td><div className="detail-actions rule-actions">
              {editable && <button className="text-button" disabled={pending} onClick={() => { setCreating(false); setEditing(rule); setModal('rule'); }}>编辑</button>}
              {editable && <details className="rule-more">
                <summary className="text-button" aria-label={'更多操作 ' + ruleNames[rule.kind]}><MoreHorizontal size={15} />更多</summary>
                <div className="rule-more-actions">
                  {auditReader && <button className="text-button" onClick={() => setHistory(rule)}>记录</button>}
                  <button className="text-button directory-delete" disabled={pending}
                    onClick={() => { setEditing(rule); setModal('delete'); }}>删除</button>
                </div>
              </details>}
              {!editable && auditReader && <button className="text-button" onClick={() => setHistory(rule)}>记录</button>}
            </div></td>}
          </tr>;
        })}</tbody>
      </table></div>
      {!rules.length && <Empty>暂无规则</Empty>}
      {audit?.error && <div className="pane-inset"><Notice>{audit.error} <button className="text-button"
        onClick={() => setAuditRevision(value => value + 1)}>重试</button></Notice></div>}
    </section>
    {history && <RuleHistory client={client} selection={history} departments={departments} close={() => setHistory(undefined)} />}
    {modal === 'rule' && editing && <RuleEditor initial={editing} creating={creating} kinds={availableKinds} canManageGlobal={canManageGlobal} departments={departments} close={() => setModal(undefined)} save={async rule => {
      await updateRule(rule, creating); setModal(undefined);
    }} />}
    {modal === 'delete' && editing && <PolicyDialog title={'删除' + ruleNames[editing.kind]} close={() => setModal(undefined)}
      save={async () => {
        await client.json('/directory/rules/' + editing.kind + '?' + ruleQuery(editing), { method: 'DELETE' });
        setModal(undefined); reload('通信规则已删除。');
      }} />}
  </>;
}

function RuleEditor({ initial, creating, kinds, canManageGlobal, departments, close, save }: {
  initial: Rule; creating: boolean; kinds: RuleKind[]; canManageGlobal: boolean; departments: CommunicationDepartment[]; close: () => void; save: (rule: Rule) => Promise<void>;
}) {
  const [rule, setRule] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const from = departments.some(item => item.id === rule.from) ? rule.from : '';
  const to = departments.some(item => item.id === rule.to) ? rule.to : '';
  const valid = rule.kind !== 'specified' || Boolean(from && to && from !== to);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !valid) return;
    setBusy(true); setError('');
    try { await save(rule); } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  return <Modal variant="side" title={creating ? '添加通信规则' : '编辑通信规则'} close={() => { if (!busy) close(); }}>
    <form className="modal-form rule-editor" onSubmit={submit}>
      {creating ? <label className="field">规则类型<select value={rule.kind}
        onChange={event => setRule({ ...defaultRule(event.target.value as RuleKind), scope: canManageGlobal ? '' : initial.scope })}>
        {kinds.map(kind => <option key={kind} value={kind}>{ruleNames[kind]}</option>)}
      </select></label> : <h3>{ruleNames[rule.kind]}</h3>}
      {rule.kind !== 'specified' && creating && canManageGlobal && <label className="field">规则范围<select value={rule.scope}
        onChange={event => setRule({ ...rule, scope: event.target.value })}>
        <option value="">全企业</option>{departments.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
      {rule.kind === 'specified' && <>
        <label className="field">来源部门<select value={from} required disabled={!creating} onChange={event => setRule({ ...rule, from: event.target.value })}>
          <option value="">请选择来源部门</option>
          {departments.map(item => <option key={item.id} value={item.id} disabled={item.id === to}>{item.name}</option>)}
        </select></label>
        <label className="field">目标部门<select value={to} required disabled={!creating} onChange={event => setRule({ ...rule, to: event.target.value })}>
          <option value="">请选择目标部门</option>
          {departments.map(item => <option key={item.id} value={item.id} disabled={item.id === from}>{item.name}</option>)}
        </select></label>
        {departments.length < 2 && <Notice>需要至少两个可用部门才能设置规则。</Notice>}
      </>}
      <h3>发起与回复权限</h3>
      <Matrix mask={rule.mask} change={mask => setRule({ ...rule, mask })} symmetric={rule.kind === 'same'}
        left={rule.kind === 'lead' ? '上级 → 成员' : rule.kind === 'specified' ? '起点 → 对端' : '成员甲 → 成员乙'}
        right={rule.kind === 'lead' ? '成员 → 上级' : rule.kind === 'specified' ? '对端 → 起点' : '成员乙 → 成员甲'} />
      <label className="inline-field"><input type="checkbox" checked={rule.enabled}
        onChange={event => setRule({ ...rule, enabled: event.target.checked })} />启用规则</label>
      <section className="rule-impact" aria-label="规则影响摘要">
        <h3>影响摘要</h3>
        <dl className="facts">
          <div><dt>适用范围</dt><dd>{ruleScope(rule, departments)}</dd></div>
          <div><dt>执行优先级</dt><dd>第 {priority[rule.kind]} 顺位 · 单聊</dd></div>
          {!creating && <div><dt>当前设置</dt><dd>{ruleScope(initial, departments)} · {ruleDescription(initial)}</dd></div>}
          <div><dt>保存后</dt><dd>{ruleDescription(rule)}</dd></div>
        </dl>
      </section>
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions"><button type="button" className="button" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy || !valid}>保存规则</button></div>
    </form>
  </Modal>;
}

function RuleHistory({ client, selection, departments, close }: { client: Client; selection: Rule | 'all'; departments: CommunicationDepartment[]; close: () => void }) {
  const [cursors, setCursors] = useState([0]);
  const [retry, setRetry] = useState(0);
  const params = selection === 'all' ? new URLSearchParams() : ruleQuery(selection);
  if (selection !== 'all') params.set('kind', selection.kind);
  if (cursors.at(-1)) params.set('before', String(cursors.at(-1)));
  const audit = useRuleAudit(client, params.toString(), true, retry);
  const page = audit?.data;
  return <Modal variant="side" title={selection === 'all' ? '通信规则操作记录' : ruleNames[selection.kind] + '操作记录'} close={close}>
    <div className="pane-inset rule-history">
      {!audit && <Empty loading>正在读取操作记录…</Empty>}
      {audit?.error && <Notice>{audit.error} <button className="text-button" onClick={() => setRetry(value => value + 1)}>重试</button></Notice>}
      {page?.items.length === 0 && <Empty>暂无规则操作记录</Empty>}
      {!!page?.items.length && <ol>{page.items.map(event => <li key={event.id}>
        <strong>{event.action === 'communication_rule_save' ? '保存规则' : '删除规则'}</strong>
        <span>{ruleNames[event.kind]}{(event.before || event.after) && ' · ' + ruleScope((event.after ?? event.before)!, departments)}</span>
        {(event.before || event.after) && <small>{event.before ? ruleDescription(event.before) : '未配置'} → {event.after ? ruleDescription(event.after) : '已删除'}</small>}
        <small>{event.actor} · <time dateTime={event.createdAt}>{displayTime(event.createdAt)}</time></small>
      </li>)}</ol>}
      {page && (page.nextBefore > 0 || cursors.length > 1) && <PageControls page={cursors.length} canNext={page.nextBefore > 0}
        onPage={next => setCursors(current => next < current.length ? current.slice(0, -1) : [...current, page.nextBefore])} />}
    </div>
  </Modal>;
}
