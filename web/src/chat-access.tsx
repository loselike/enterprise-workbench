import { useState } from 'react';
import { Download, Eye, FileLock2, UsersRound } from 'lucide-react';
import { type Client, errorText } from './api';
import { put, type ChatAccess } from './directory-data';
import { Notice } from './ui';

const fields = [
  { key: 'preview', name: '允许在线预览聊天附件', icon: Eye },
  { key: 'download', name: '允许下载聊天附件原件', icon: Download },
  { key: 'watermark', name: '聊天附件预览添加水印', icon: FileLock2 },
  { key: 'createGroup', name: '允许创建同部门群聊', icon: UsersRound },
] as const;

export function ChatAccessEditor({ client, code, access, editable, reload }: {
  client: Client; code: string; access: ChatAccess; editable: boolean; reload: (message: string) => void;
}) {
  const [draft, setDraft] = useState(access);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const changed = fields.some(({ key }) => draft[key] !== access[key]);

  async function save() {
    setSaving(true);
    setError('');
    try {
      await client.json('/directory/people/chat-access', put({ target: code, ...draft }));
      reload('附件与建群权限已保存。');
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSaving(false);
    }
  }

  return <section className="chat-access-settings" aria-labelledby="chat-access-title">
    <h3 id="chat-access-title">附件与建群权限</h3>
    <ul>
      {fields.map(({ key, name, icon: Icon }) => <li key={key}>
        <span className="inline-icon"><Icon size={15} aria-hidden="true" />{name}</span>
        {editable ? <button type="button" role="switch" className="policy-switch" aria-label={name}
          aria-checked={draft[key]} disabled={saving} onClick={() => setDraft(current => ({ ...current, [key]: !current[key] }))} />
          : <span className={'pill ' + (access[key] ? 'green' : 'amber')}>{access[key] ? '已启用' : '已关闭'}</span>}
      </li>)}
    </ul>
    {draft.preview && !draft.download && <p className="muted">{draft.watermark ? '仅可在线查看带水印的预览。' : '仅可在线预览。'}</p>}
    {error && <Notice>{error}</Notice>}
    {editable && <button className="button primary" disabled={saving || !changed} onClick={() => void save()}>
      {saving ? '保存中…' : '保存附件与建群权限'}
    </button>}
  </section>;
}
