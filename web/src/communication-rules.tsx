import { useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { type Client, errorText } from './api';
import Directory from './directory';
import { departmentName, put, useDirectory, type Rule, type RuleKind } from './directory-data';
import { Matrix, PolicyDialog } from './communication-permissions';
import { Empty, Modal, Notice, Tabs } from './ui';

const ruleNames = { same: '部门双向通信', lead: '上级单向通知', specified: '指定部门通信' };
const defaultRule = (kind: RuleKind): Rule => ({
  kind, enabled: true, mask: kind === 'same' ? 15 : kind === 'lead' ? 11 : 3,
  from: kind === 'specified' ? 'team-a' : '', to: kind === 'specified' ? 'team-b' : '',
});

const views = [{ id: 'configuration', text: '规则配置' }, { id: 'people', text: '人员权限' }] as const;

export default function CommunicationRules({ client }: { client: Client }) {
  const { data, error, reload } = useDirectory(client);
  const [view, setView] = useState<typeof views[number]['id']>('configuration');

  if (!data) return error ? <Notice>{error}</Notice> : <Empty loading>正在读取通信规则…</Empty>;
  return <section className="rules-workspace" aria-label="通信规则管理">
    <div className="surface communication-nav">
      <Tabs items={views} value={view} onChange={setView} label="通信规则视图" />
    </div>
    {view === 'configuration' ? <RuleConfiguration client={client} rules={data.rules} canManage={data.canManage}
      loadError={error} reload={reload} /> : <Directory client={client} data={data} error={error} reload={reload} permissions />}
  </section>;
}

function RuleConfiguration({ client, rules, canManage, loadError, reload: refresh }: {
  client: Client; rules: Rule[]; canManage: boolean; loadError: string; reload: () => void;
}) {
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [modal, setModal] = useState<'rule' | 'delete'>();
  const [editing, setEditing] = useState<Rule>();
  const missing = (Object.keys(ruleNames) as RuleKind[]).filter(kind => !rules.some(rule => rule.kind === kind));

  function reload(message: string) {
    setError('');
    setSaved(message);
    refresh();
  }

  async function updateRule(rule: Rule) {
    await client.json('/directory/rules/' + rule.kind, put(rule));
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
    <section className="surface" aria-labelledby="rules-title">
      <header className="section-header"><h2 id="rules-title">通信规则</h2>
        {canManage && missing.length > 0 && <button className="button push-end" disabled={pending} onClick={() => {
          setEditing(defaultRule(missing[0])); setModal('rule');
        }}><Plus size={15} />添加规则</button>}
      </header>
      <div className="table-scroll"><table aria-label="通信规则">
        <thead><tr><th>规则</th><th>范围</th><th>启用状态</th>{canManage && <th>操作</th>}</tr></thead>
        <tbody>{rules.map(rule => <tr key={rule.kind}>
          <td>{ruleNames[rule.kind]}</td>
          <td>{rule.kind === 'specified' ? departmentName(rule.from) + ' → ' + departmentName(rule.to)
            : rule.kind === 'lead' ? '同部门（上级与成员）' : '同部门成员'}</td>
          <td>{canManage ? <button className="policy-switch" role="switch" aria-checked={rule.enabled}
            aria-label={ruleNames[rule.kind] + '启用'} disabled={pending} onClick={() => void toggle(rule)} /> : <span className="pill blue">{rule.enabled ? '已启用' : '已停用'}</span>}</td>
          {canManage && <td><div className="detail-actions">
            <button className="text-button" disabled={pending} onClick={() => { setEditing(rule); setModal('rule'); }}>编辑</button>
            <button className="text-button directory-delete" disabled={pending} onClick={() => { setEditing(rule); setModal('delete'); }}>删除</button>
          </div></td>}
        </tr>)}</tbody>
      </table></div>
      {!rules.length && <Empty>暂无规则</Empty>}
      <div className="pane-inset muted">人员设置优先，其次为指定部门、上级通知和部门规则。规则作用于单聊。</div>
    </section>
    {modal === 'rule' && editing && <RuleEditor initial={editing} missing={missing} close={() => setModal(undefined)} save={async rule => {
      await updateRule(rule); setModal(undefined);
    }} />}
    {modal === 'delete' && editing && <PolicyDialog title={'删除' + ruleNames[editing.kind]} close={() => setModal(undefined)}
      save={async () => {
        await client.json('/directory/rules/' + editing.kind, { method: 'DELETE' });
        setModal(undefined); reload('通信规则已删除。');
      }} />}
  </>;
}

function RuleEditor({ initial, missing, close, save }: { initial: Rule; missing: RuleKind[]; close: () => void; save: (rule: Rule) => Promise<void> }) {
  const [rule, setRule] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { await save(rule); } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  return <Modal title={missing.includes(initial.kind) ? '添加通信规则' : '编辑通信规则'} close={() => { if (!busy) close(); }}>
    <form className="modal-form" onSubmit={submit}>
      {missing.includes(initial.kind) ? <label className="field">规则类型<select value={rule.kind}
        onChange={event => setRule(defaultRule(event.target.value as RuleKind))}>
        {missing.map(kind => <option key={kind} value={kind}>{ruleNames[kind]}</option>)}
      </select></label> : <h3>{ruleNames[rule.kind]}</h3>}
      {rule.kind === 'specified' && <label className="field">部门方向<select value={rule.from} onChange={event => setRule({
        ...rule, from: event.target.value, to: event.target.value === 'team-a' ? 'team-b' : 'team-a',
      })}><option value="team-a">A 部门 → B 部门</option><option value="team-b">B 部门 → A 部门</option></select></label>}
      <Matrix mask={rule.mask} change={mask => setRule({ ...rule, mask })} symmetric={rule.kind === 'same'}
        left={rule.kind === 'lead' ? '上级 → 成员' : rule.kind === 'specified' ? '起点 → 对端' : '成员甲 → 成员乙'}
        right={rule.kind === 'lead' ? '成员 → 上级' : rule.kind === 'specified' ? '对端 → 起点' : '成员乙 → 成员甲'} />
      <label className="inline-field"><input type="checkbox" checked={rule.enabled}
        onChange={event => setRule({ ...rule, enabled: event.target.checked })} />启用规则</label>
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions"><button type="button" className="button" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy}>保存规则</button></div>
    </form>
  </Modal>;
}
