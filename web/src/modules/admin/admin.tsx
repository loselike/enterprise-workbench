import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { errorText, type Client } from '../../api';
import { Empty, Notice, Tabs } from '../../ui';
import AdminAccounts from './accounts';
import AdminLogs from './logs';
import RTXRegistrationReview from './rtx-roster';
import type { Role } from './roles';
import './admin.css';

const accountTabs = [{ id: 'accounts', text: '用户管理' }, { id: 'roles', text: '角色与权限' }] as const;
const auditTabs = [{ id: 'operations', text: '操作日志' }, { id: 'logins', text: '登录日志' }] as const;
const reviewTab = { id: 'rtx-roster', text: '人员与群组核对' } as const;
type Tab = typeof accountTabs[number]['id'] | typeof auditTabs[number]['id'] | typeof reviewTab.id;

export default function Administration({ client, department, systemAdmin, auditReader, rtxReviewer }: {
  client: Client; department: string; systemAdmin: boolean; auditReader: boolean; rtxReviewer?: boolean;
}) {
  const [tab, setTab] = useState<Tab>(systemAdmin ? 'accounts' : 'operations');
  const [accountRole, setAccountRole] = useState('');
  const [target, setTarget] = useState('');
  const [roles, setRoles] = useState<Role[]>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    client.json<Role[]>('/admin/roles', { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setRoles(value); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, retry]);

  const tabs = [...(systemAdmin ? accountTabs : []), ...(rtxReviewer ? [reviewTab] : []), ...(auditReader ? auditTabs : [])];
  const active = tabs.find(item => item.id === tab) ?? tabs[0];
  if (!active) return null;
  function openAccounts(role: string) {
    setAccountRole(role);
    setTab('accounts');
  }
  function openHistory(code: string) {
    setTarget(code);
    setTab('operations');
  }
  return <section className="surface admin-workspace" aria-label="系统管理工作区">
    <div className="module-tabs"><Tabs label="系统管理视图" items={tabs} value={active.id} onChange={value => {
      setTarget('');
      setTab(value);
    }} /></div>
    <header className="section-header">
      <h2>{active.text}</h2>
      <span className="pill blue">{active.id === reviewTab.id ? '腾讯通导入' : department}</span>
    </header>
    {error && <div className="pane-inset"><Notice>{error} <button className="text-button" onClick={() => setRetry(value => value + 1)}>重试角色目录</button></Notice></div>}
    {active.id === 'accounts' && <AdminAccounts client={client} department={department} roles={roles} role={accountRole}
      setRole={setAccountRole} openHistory={auditReader ? openHistory : undefined} />}
    {active.id === reviewTab.id && <RTXRegistrationReview client={client} />}
    {active.id === 'roles' && (roles ? <RoleMatrix roles={roles} openAccounts={openAccounts} /> : !error && <Empty loading>正在读取角色目录…</Empty>)}
    {(active.id === 'operations' || active.id === 'logins') &&
      <AdminLogs client={client} mode={active.id} key={active.id + target} roles={roles ?? []} initialTarget={target} />}
  </section>;
}

function RoleMatrix({ roles, openAccounts }: { roles: Role[]; openAccounts: (id: string) => void }) {
  return <>
    <div className="toolbar pane-inset">
      <span className="muted">角色作用范围为当前部门。一个账号可拥有多个业务角色。</span>
      <button className="button push-end" onClick={() => openAccounts('')}><ShieldCheck size={16} />管理账号角色</button>
    </div>
    <div className="table-scroll"><table aria-label="系统权限矩阵">
      <thead><tr><th scope="col">角色</th><th scope="col">允许的操作</th><th scope="col">授权方式</th><th scope="col">成员</th></tr></thead>
      <tbody>{roles.map(role => <tr key={role.id}><th scope="row">{role.name}</th>
        <td><ul className="admin-capabilities">{role.permissions.map(item => <li key={item}>{item}</li>)}</ul></td>
        <td><span className={'pill ' + (role.assignable ? 'blue' : 'amber')}>{role.assignable ? '部门分配' : '单独授权'}</span></td>
        <td><button className="text-button" aria-label={'查看' + role.name + '成员'} onClick={() => openAccounts(role.id)}>查看成员</button></td>
      </tr>)}</tbody>
    </table></div>
  </>;
}
