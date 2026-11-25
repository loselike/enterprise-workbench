import { lazy, Suspense, useState } from 'react';
import type { Client } from './api';
import Messaging from './messaging';
import { Empty, Tabs } from './ui';

const Directory = lazy(() => import('./directory'));
const sections = [{ id: 'chat', text: '会话' }, { id: 'directory', text: '企业通讯录' }, { id: 'rules', text: '通信规则' }] as const;
type Section = typeof sections[number]['id'];

export default function CommunicationWorkspace({ client, identity, department, target }: {
  client: Client; identity: string; department: string; target?: string;
}) {
  const [section, setSection] = useState<Section>('chat');
  const [thread, setThread] = useState<string>();
  return <>
    <div className="surface communication-nav"><Tabs items={sections} value={section} onChange={setSection} label="即时通讯视图" /></div>
    {section === 'chat' ? <Messaging client={client} identity={identity} department={department} target={thread ? undefined : target}
      initialThread={thread} /> : <Suspense fallback={<Empty loading>正在加载企业通讯录…</Empty>}>
      <Directory client={client} focusRules={section === 'rules'} onChat={key => { setThread(key); setSection('chat'); }} />
    </Suspense>}
  </>;
}
