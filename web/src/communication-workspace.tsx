import { lazy, Suspense, useState } from 'react';
import type { Client } from './api';
import type { ChatDrafts } from './chat-drafts';
import type { NotificationSnapshot } from './notifications';
import type { LiveStatus } from './use-visible-polling';
import Messaging from './messaging';
import { Empty, Tabs } from './ui';
import './messaging.css';

const Directory = lazy(() => import('./directory').then(module => ({ default: module.ContactDirectory })));
const Rules = lazy(() => import('./communication-rules'));
const sections = [{ id: 'chat', text: '会话' }, { id: 'directory', text: '企业通讯录' }, { id: 'rules', text: '通信规则' }] as const;
type Section = typeof sections[number]['id'];

export default function CommunicationWorkspace({ client, identity, department, target, initialThread, unreadOnly, initialInfo, inbox, onNotificationChange, onOpenThread, auditReader, onManageContacts, drafts, liveStatus, messageRefresh }: {
  client: Client; identity: string; department: string; target?: string; initialThread?: string; auditReader: boolean;
  unreadOnly: boolean; initialInfo: boolean; inbox?: NotificationSnapshot;
  onNotificationChange: () => void; onOpenThread: (key: string) => void;
  drafts: ChatDrafts;
  liveStatus: LiveStatus; messageRefresh: number;
  onManageContacts?: () => void;
}) {
  const [section, setSection] = useState<Section>('chat');
  const [thread, setThread] = useState(initialThread);
  const [anchor, setAnchor] = useState(target);
  function selectThread(key: string) {
    setAnchor(undefined);
    setThread(key);
    onOpenThread(key);
  }
  return <div className={'communication-workspace' + (section === 'chat' ? ' chat-view' : section === 'directory' ? ' contact-directory-view' : '')}>
    <div className="surface communication-nav communication-main-nav"><Tabs items={sections} value={section} onChange={setSection} label="即时通讯视图" /></div>
    <Suspense fallback={<Empty loading>正在加载即时通讯…</Empty>}>
      {section === 'chat' && <Messaging client={client} identity={identity} department={department} target={anchor}
        initialThread={thread} onThreadChange={selectThread} unreadOnly={unreadOnly}
        drafts={drafts} initialInfo={initialInfo} inbox={inbox} onNotificationChange={onNotificationChange}
        liveStatus={liveStatus} messageRefresh={messageRefresh} />}
      {section === 'directory' && <Directory client={client} onManageContacts={onManageContacts}
        onChat={key => { selectThread(key); setSection('chat'); }} />}
      {section === 'rules' && <Rules client={client} auditReader={auditReader} />}
    </Suspense>
  </div>;
}
