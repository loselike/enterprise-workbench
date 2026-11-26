import { lazy, Suspense, useState } from 'react';
import type { Client } from './api';
import Messaging from './messaging';
import { Empty, Tabs } from './ui';
import './messaging.css';

const Directory = lazy(() => import('./directory').then(module => ({ default: module.ContactDirectory })));
const Rules = lazy(() => import('./communication-rules'));
const sections = [{ id: 'chat', text: '会话' }, { id: 'directory', text: '企业通讯录' }, { id: 'rules', text: '通信规则' }] as const;
type Section = typeof sections[number]['id'];

export default function CommunicationWorkspace({ client, identity, department, target, auditReader }: {
  client: Client; identity: string; department: string; target?: string; auditReader: boolean;
}) {
  const [section, setSection] = useState<Section>('chat');
  const [thread, setThread] = useState<string>();
  return <div className={'communication-workspace' + (section === 'chat' ? ' chat-view' : '')}>
    <div className="surface communication-nav communication-main-nav"><Tabs items={sections} value={section} onChange={setSection} label="即时通讯视图" /></div>
    <Suspense fallback={<Empty loading>正在加载即时通讯…</Empty>}>
      {section === 'chat' && <Messaging client={client} identity={identity} department={department} target={thread ? undefined : target}
        initialThread={thread} onContacts={() => setSection('directory')} onThreadChange={setThread} />}
      {section === 'directory' && <Directory client={client} onChat={key => { setThread(key); setSection('chat'); }} />}
      {section === 'rules' && <Rules client={client} auditReader={auditReader} />}
    </Suspense>
  </div>;
}
