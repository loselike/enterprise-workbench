import { MessageSquare, Phone, Shield, Wifi } from 'lucide-react';
import { maskLabel } from './communication-permissions';
import { departmentName, type Employee } from './directory-data';
import './contact-profile.css';

export function ContactIdentity({ employee }: { employee: Employee }) {
  return <div className="directory-person-header"><span className="avatar profile-avatar">{employee.name.slice(-2)}</span>
      <div><h3>{employee.name}</h3><small>{[employee.code, departmentName(employee.department), employee.job].filter(Boolean).join(' · ')}</small></div>
  </div>;
}

export function ContactProfile({ employee, onChat, startPrivate = false }: {
  employee: Employee; onChat?: (key: string) => void; startPrivate?: boolean;
}) {
  const canOpen = startPrivate ? (employee.mask & 1) !== 0 : employee.mask !== 0;
  return <div className="pane-inset directory-person contact-profile">
    <ContactIdentity employee={employee} />
    <dl className="contact-facts">
      <div><dt><Phone size={16} aria-hidden="true" />联系方式</dt><dd>{employee.extension ? '分机 ' + employee.extension : '—'}</dd></div>
      <div><dt><Wifi size={16} aria-hidden="true" />在线状态</dt><dd><span className={'presence-dot' + (employee.online ? ' online' : '')} />{employee.online ? '在线' : '离线'}</dd></div>
      {employee.chatKey && <div><dt><Shield size={16} aria-hidden="true" />通信权限</dt><dd>{maskLabel(employee.mask)}</dd></div>}
    </dl>
    {employee.chatKey && <button type="button" className="button primary" disabled={!canOpen} onClick={() => onChat?.(employee.chatKey)}>
      <MessageSquare size={15} aria-hidden="true" />{startPrivate ? '发起私聊' : '打开会话'}
    </button>}
    {employee.chatKey && !canOpen && <p className="muted">暂不可发起会话</p>}
  </div>;
}
