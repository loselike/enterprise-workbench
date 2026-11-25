import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeftRight, Ban, Building2, ChevronDown, ChevronRight, Folder, MessageSquare, Plus, Search, UserRound } from 'lucide-react';
import { type Client, errorText } from './api';
import { Empty, Modal, Notice, SearchInput } from './ui';

type RuleKind = 'same' | 'lead' | 'specified';
type Rule = { kind: RuleKind; enabled: boolean; mask: number; from: string; to: string };
type Employee = { code: string; name: string; department: string; job: string; extension: string; online: boolean;
  mask: number; policySource: string; chatKey: string };
type DirectoryState = { self: string; canManage: boolean; people: Employee[]; rules: Rule[] };

const departments = [{ id: 'team-a', name: 'A 部门' }, { id: 'team-b', name: 'B 部门' }] as const;
const departmentName = (value: string) => departments.find(item => item.id === value)?.name ?? value;
const ruleNames = { same: '部门双向通信', lead: '上级单向通知', specified: '指定部门通信' };
const presets = [{ mask: 15, label: '双向通信' }, { mask: 3, label: '单向（仅发送）' },
  { mask: 12, label: '单向（仅接收）' }, { mask: 0, label: '禁止通信' }];
const maskLabel = (mask: number) => presets.find(preset => preset.mask === mask)?.label ?? '自定义';
const put = (body: unknown): RequestInit => ({ method: 'PUT', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
const defaultRule = (kind: RuleKind): Rule => ({
  kind, enabled: true, mask: kind === 'same' ? 15 : kind === 'lead' ? 11 : 3,
  from: kind === 'specified' ? 'team-a' : '', to: kind === 'specified' ? 'team-b' : '',
});

export default function Directory({ client, focusRules, onChat }: { client: Client; focusRules: boolean; onChat: (key: string) => void }) {
  const [data, setData] = useState<DirectoryState>();
  const [query, setQuery] = useState('');
  const [department, setDepartment] = useState('');
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [job, setJob] = useState('');
  const [status, setStatus] = useState('');
  const [picked, setPicked] = useState<string>();
  const [checked, setChecked] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [modal, setModal] = useState<'batch' | 'rule' | 'delete'>();
  const [editing, setEditing] = useState<Rule>();
  const rulesElement = useRef<HTMLElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    function load() {
      void client.json<DirectoryState>('/directory', { signal: controller.signal }).then(result => {
        if (controller.signal.aborted) return;
        setData(result);
        setError('');
        setPicked(previous => previous || result.people.find(person => person.code !== result.self)?.code);
      }).catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    }
    load();
    const timer = window.setInterval(load, 12000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [client, revision]);

  useEffect(() => {
    if (focusRules && data && rulesElement.current) rulesElement.current.focus({ preventScroll: false });
  }, [focusRules, Boolean(data)]);

  const people = data?.people ?? [];
  const selected = people.find(person => person.code === picked);
  const visible = people.filter(person => (!department || person.department === department) && (!job || person.job === job) &&
    (!status || person.online === (status === 'online')) &&
    [person.name, person.code].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const editable = visible.filter(person => person.code !== data?.self);
  const allChecked = editable.length > 0 && editable.every(person => checked.includes(person.code));
  const jobs = [...new Set(people.filter(person => !department || person.department === department).map(person => person.job))];
  const missing = (Object.keys(ruleNames) as RuleKind[]).filter(kind => !data?.rules.some(rule => rule.kind === kind));

  function reload(message: string) {
    setSaved(message);
    setRevision(value => value + 1);
  }

  function changeDepartment(value: string, nextJob = '') {
    setDepartment(value);
    setJob(nextJob);
    setChecked([]);
  }

  async function updateRule(rule: Rule) {
    await client.json('/directory/rules/' + rule.kind, put(rule));
    reload('通信规则已保存。');
  }

  if (!data) return error ? <Notice>{error}</Notice> : <Empty loading>正在读取企业通讯录…</Empty>;

  return <>
    {(error || saved) && <div className="directory-feedback">{error ? <Notice>{error}</Notice> : <Notice tone="success">{saved}</Notice>}</div>}
    <div className="directory-workspace">
      <aside className="surface directory-tree" aria-labelledby="org-title">
        <header className="section-header"><h2 id="org-title">组织架构</h2></header>
        <div className="pane-inset"><SearchInput label="搜索姓名或工号" value={query} onChange={value => { setQuery(value); setChecked([]); }}
          placeholder="搜索姓名或工号" /></div>
        <div className="directory-org" role="group" aria-label="组织筛选">
          <button className="org-company" aria-current={!department ? 'true' : undefined} onClick={() => changeDepartment('')}>
            <Building2 size={17} />企业总公司 <span>{people.length}</span>
          </button>
          {departments.map(unit => {
            const members = people.filter(person => person.department === unit.id);
            const roles = [...new Set(members.map(person => person.job))];
            const open = !collapsed.includes(unit.id);
            const treeId = 'directory-jobs-' + unit.id;
            return <div className="org-department" key={unit.id}>
              <div className="org-unit">
                <button className="org-expand" aria-label={(open ? '收起 ' : '展开 ') + unit.name}
                  aria-expanded={open} aria-controls={treeId} onClick={() => setCollapsed(current =>
                    open ? [...current, unit.id] : current.filter(id => id !== unit.id))}>
                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <button aria-current={department === unit.id && !job ? 'true' : undefined} onClick={() => changeDepartment(unit.id)}>
                  <Folder size={16} />{unit.name}<span>{members.length}</span>
                </button>
              </div>
              <div id={treeId} hidden={!open}>
                {roles.map(role => <button className="org-position" key={role} aria-current={department === unit.id && job === role ? 'true' : undefined}
                  onClick={() => changeDepartment(unit.id, role)}>
                  <UserRound size={14} />{role}<span>{members.filter(person => person.job === role).length}</span>
                </button>)}
              </div>
            </div>;
          })}
        </div>
      </aside>
      <div className="directory-columns">
        <section className="surface" aria-labelledby="staff-title">
          <header className="section-header"><h2 id="staff-title">人员列表</h2><span className="muted">{visible.length} 人</span></header>
          <div className="toolbar pane-inset">
            <select aria-label="岗位筛选" value={job} onChange={event => { setJob(event.target.value); setChecked([]); }}>
              <option value="">全部岗位</option>{jobs.map(role => <option key={role}>{role}</option>)}
            </select>
            <select aria-label="在线状态筛选" value={status} onChange={event => { setStatus(event.target.value); setChecked([]); }}>
              <option value="">全部状态</option><option value="online">在线</option><option value="offline">离线</option>
            </select>
            {data.canManage && <><span className="muted">已选 {checked.length} 人</span>
              <button className="button push-end" disabled={!checked.length} onClick={() => setModal('batch')}>批量设置权限</button></>}
          </div>
          <div className="table-scroll"><table aria-label="人员列表">
            <thead><tr>{data.canManage && <th><input type="checkbox" aria-label="全选可管理员工" checked={allChecked} disabled={!editable.length}
              onChange={() => setChecked(allChecked ? [] : editable.map(person => person.code))} /></th>}
              <th>姓名</th><th>工号</th><th>岗位</th><th>联系方式</th><th>在线状态</th><th>通信权限</th>
            </tr></thead>
            <tbody>{visible.map(person => <tr key={person.code} className={picked === person.code ? 'selected-row' : undefined}>
              {data.canManage && <td><input type="checkbox" aria-label={'选择 ' + person.name} disabled={person.code === data.self}
                checked={checked.includes(person.code)} onChange={() => setChecked(list => list.includes(person.code)
                  ? list.filter(code => code !== person.code) : [...list, person.code])} /></td>}
              <td><button className="text-button" onClick={() => setPicked(person.code)}>{person.name}</button></td>
              <td>{person.code}</td><td>{person.job}</td><td>分机 {person.extension}</td>
              <td><span className={'presence-dot' + (person.online ? ' online' : '')} />{person.online ? '在线' : '离线'}</td>
              <td><span className={'pill ' + (person.mask ? 'blue' : 'amber')}>{person.code === data.self ? '本人' : maskLabel(person.mask)}</span></td>
            </tr>)}</tbody>
          </table></div>
          {!visible.length && <Empty><Search size={16} />未找到人员</Empty>}
        </section>
        <section className="surface" aria-labelledby="rules-title" ref={rulesElement} tabIndex={-1}>
          <header className="section-header"><h2 id="rules-title">通信规则</h2>
            {data.canManage && missing.length > 0 && <button className="button push-end" onClick={() => {
              setEditing(defaultRule(missing[0])); setModal('rule');
            }}><Plus size={15} />添加规则</button>}
          </header>
          <div className="table-scroll"><table aria-label="通信规则">
            <thead><tr><th>规则</th><th>范围</th><th>启用状态</th>{data.canManage && <th>操作</th>}</tr></thead>
            <tbody>{data.rules.map(rule => <tr key={rule.kind}>
              <td>{ruleNames[rule.kind]}</td>
              <td>{rule.kind === 'specified' ? departmentName(rule.from) + ' → ' + departmentName(rule.to)
                : rule.kind === 'lead' ? '同部门（上级与成员）' : '同部门成员'}</td>
              <td>{data.canManage ? <button className="policy-switch" role="switch" aria-checked={rule.enabled}
                aria-label={ruleNames[rule.kind] + '启用'} onClick={() => {
                  void updateRule({ ...rule, enabled: !rule.enabled }).catch(cause => setError(errorText(cause)));
                }} /> : <span className="pill blue">{rule.enabled ? '已启用' : '已停用'}</span>}</td>
              {data.canManage && <td><div className="detail-actions">
                <button className="text-button" onClick={() => { setEditing(rule); setModal('rule'); }}>编辑</button>
                <button className="text-button directory-delete" onClick={() => { setEditing(rule); setModal('delete'); }}>删除</button>
              </div></td>}
            </tr>)}</tbody>
          </table></div>
          {!data.rules.length && <Empty>暂无规则</Empty>}
          <div className="pane-inset muted">人员设置优先，其次为指定部门、上级通知和部门规则。规则作用于单聊。</div>
        </section>
      </div>
      <aside className="surface directory-detail" aria-labelledby="permission-title">
        <header className="section-header"><h2 id="permission-title">人员权限详情</h2></header>
        {selected ? <PersonDetail key={selected.code + ':' + selected.mask + ':' + selected.policySource} client={client}
          employee={selected} editable={data.canManage && selected.code !== data.self} onChat={onChat} reload={reload} />
          : <Empty>选择一位员工查看权限</Empty>}
      </aside>
    </div>
    {modal === 'batch' && <PolicyDialog title="批量设置通信权限" people={checked.length} close={() => setModal(undefined)}
      save={async mask => {
        await client.json('/directory/people/permissions', put({ targets: checked, mask }));
        setModal(undefined); setChecked([]); reload('批量权限已保存。');
      }} />}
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

function Presets({ mask, change }: { mask: number; change: (value: number) => void }) {
  return <div className="policy-presets">{presets.map(preset => <button type="button" className="button"
    key={preset.mask} aria-pressed={mask === preset.mask} onClick={() => change(preset.mask)}>{preset.label}</button>)}</div>;
}

function Matrix({ mask, change, left, right, symmetric }: {
  mask: number; change?: (value: number) => void; left: string; right: string; symmetric?: boolean;
}) {
  return <div className="table-scroll"><table className="policy-matrix" aria-label="独立权限设置">
    <thead><tr><th>通信方向</th><th>主动发起</th><th>回复已有会话</th></tr></thead>
    <tbody>{[[left, 1, 2], [right, 4, 8]].map(([label, start, reply]) => <tr key={String(start)}>
      <th scope="row">{label}</th>{[start, reply].map((bit, index) => <td key={bit}>
        {change ? <button type="button" className="policy-switch" role="switch" aria-checked={(mask & Number(bit)) !== 0}
          aria-label={label + ' ' + (index === 0 ? '主动发起' : '回复已有会话')} onClick={() => {
            const value = Number(bit);
            const companion = value < 4 ? value << 2 : value >> 2;
            change(mask ^ (symmetric ? value | companion : value));
          }} /> : <span className={'pill ' + (mask & Number(bit) ? 'green' : 'amber')}>{mask & Number(bit) ? '允许' : '禁止'}</span>}
      </td>)}</tr>)}</tbody>
  </table></div>;
}

function PersonDetail({ client, employee, editable, onChat, reload }: {
  client: Client; employee: Employee; editable: boolean; onChat: (key: string) => void; reload: (message: string) => void;
}) {
  const [mask, setMask] = useState(employee.mask);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(inherit: boolean) {
    setBusy(true);
    setError('');
    try {
      await client.json('/directory/people/permissions', put({
        targets: [employee.code], mask: inherit ? null : mask, inherit,
      }));
      reload(inherit ? '已恢复按规则计算。' : '人员权限已保存。');
    } catch (cause) {
      setError(errorText(cause));
    } finally { setBusy(false); }
  }

  return <div className="pane-inset directory-person">
    <div className="directory-person-header"><span className="avatar profile-avatar">{employee.name.slice(-2)}</span>
      <div><h3>{employee.name}</h3><small>{employee.code} · {departmentName(employee.department)} · {employee.job}</small></div>
    </div>
    {employee.chatKey ? <>
      <p className="muted">{employee.policySource} · {maskLabel(employee.mask)}</p>
      {employee.mask !== 0 && <button className="button" onClick={() => onChat(employee.chatKey)}><MessageSquare size={15} />打开会话</button>}
      {editable && <><h3>权限预设</h3><Presets mask={mask} change={setMask} /></>}
      <h3><ArrowLeftRight size={15} />独立权限设置</h3>
      <Matrix mask={mask} change={editable ? setMask : undefined} left={'我 → ' + employee.code} right={employee.code + ' → 我'} />
      <p className="muted">回复须引用该会话中对方已有的消息。</p>
      {error && <Notice>{error}</Notice>}
      {editable && <div className="detail-actions">
        {employee.policySource === '人员设置' && <button className="button" disabled={busy} onClick={() => void save(true)}>恢复规则</button>}
        <button className="button primary" disabled={busy || mask === employee.mask} onClick={() => void save(false)}>保存权限</button>
      </div>}
    </> : <p className="muted">当前账号 <Ban size={12} /></p>}
  </div>;
}

function PolicyDialog({ title, people, close, save }: { title: string; people?: number; close: () => void; save: (mask: number) => Promise<void> }) {
  const [mask, setMask] = useState(15);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <Modal title={title} close={() => { if (!busy) close(); }}>
    <form className="modal-form" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('');
      try { await save(mask); } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
    }}>
      {people ? <>
        <p>将为所选 {people} 人设置与当前账号之间的通信权限。</p>
        <Presets mask={mask} change={setMask} />
        <Matrix mask={mask} change={setMask} left="我 → 所选员工" right="所选员工 → 我" />
      </>
        : <p>删除后，通信权限会按其余已启用规则重新计算。</p>}
      {error && <Notice>{error}</Notice>}
      <div className="detail-actions"><button type="button" className="button" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" disabled={busy}>{people ? '保存权限' : '确认删除'}</button></div>
    </form>
  </Modal>;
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
