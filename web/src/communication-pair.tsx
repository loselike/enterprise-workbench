import { useEffect, useState, type FormEvent } from 'react';
import { type Client, errorText } from './api';
import { Matrix } from './communication-permissions';
import { departmentName, put, type Employee } from './directory-data';
import { Empty, Modal, Notice } from './ui';

type PairPolicy = { mask: number; policySource: string; overridden: boolean; protected: boolean };
const endpoint = '/directory/communication-pair';
const presets = [
  { mask: 15, label: '双向通信' },
  { mask: 11, label: '甲发起，乙可回复' },
  { mask: 14, label: '乙发起，甲可回复' },
  { mask: 10, label: '双方仅可回复' },
  { mask: 0, label: '禁止通信' },
];

export function CommunicationPair({ client, people, close, reload }: {
  client: Client; people: Employee[]; close: () => void; reload: () => void;
}) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const first = people.find(person => person.code === from);
  const second = people.find(person => person.code === to);
  const valid = first && second && first.code !== second.code;
  function options(other: string) {
    return <><option value="">请选择员工</option>{people.map(person => <option key={person.code}
      value={person.code} disabled={person.code === other}>{person.name} · {departmentName(person.department)} · {person.code}</option>)}</>;
  }

  return <Modal title="管理两人单聊" variant="side" close={close}>
    <div className="modal-form">
      <label className="field">员工甲<select value={from} onChange={event => setFrom(event.target.value)}>{options(to)}</select></label>
      <label className="field">员工乙<select value={to} onChange={event => setTo(event.target.value)}>{options(from)}</select></label>
      {valid ? <PairPolicyEditor key={JSON.stringify([first.code, second.code])} client={client} first={first} second={second} reload={reload} />
        : <Empty>选择两名员工后查看生效权限</Empty>}
    </div>
  </Modal>;
}

function PairPolicyEditor({ client, first, second, reload }: {
  client: Client; first: Employee; second: Employee; reload: () => void;
}) {
  const from = first.code;
  const to = second.code;
  const [policy, setPolicy] = useState<PairPolicy>();
  const [draft, setDraft] = useState<number>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ from, to });
    client.json<PairPolicy>(endpoint + '?' + query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setPolicy(result); })
      .catch(cause => { if (!controller.signal.aborted) setError(errorText(cause)); });
    return () => controller.abort();
  }, [client, from, to, revision]);

  function refresh() {
    setError('');
    setPolicy(undefined);
    setDraft(undefined);
    setRevision(value => value + 1);
  }

  async function save(mask: number | null, message: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setSaved('');
    try {
      await client.json(endpoint, put({ from, to, mask, inherit: mask === null }));
      setSaved(message);
      refresh();
      reload();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  if (!policy) return error ? <Notice>{error} <button type="button" className="text-button" onClick={refresh}>重试</button></Notice>
    : <Empty loading>正在读取单聊权限…</Empty>;

  const mask = draft ?? policy.mask;
  const left = first.name + ' → ' + second.name;
  const right = second.name + ' → ' + first.name;
  return <form className="pair-policy-form" onSubmit={(event: FormEvent) => {
    event.preventDefault();
    void save(mask, '单聊权限已保存。');
  }}>
    <section className="rule-impact" aria-label="当前生效权限">
      <h3>当前生效权限</h3>
      <p className="muted">规则来源 · {policy.policySource}</p>
      <Matrix mask={policy.mask} left={left} right={right} />
    </section>
    {policy.protected ? <Notice tone="info">系统管理员与启用员工始终可以双向发起和回复。</Notice>
      : <fieldset className="pair-policy-edit" disabled={busy}>
        <legend>修改单聊权限</legend>
        <div className="policy-presets">{presets.map(preset => <button key={preset.mask} type="button"
          className="button" aria-pressed={mask === preset.mask} onClick={() => setDraft(preset.mask)}>{preset.label}</button>)}</div>
        <Matrix mask={mask} change={setDraft} left={left} right={right} />
        <p className="muted">回复须引用对方已有消息。解除限制会为这两人保留双向权限，恢复默认会按当前启用规则重新计算。</p>
        <div className="detail-actions">
          <button type="button" className="button" disabled={!policy.overridden} onClick={() => void save(null, '已恢复按规则计算。')}>恢复默认</button>
          <button type="button" className="button" disabled={policy.overridden && policy.mask === 15}
            onClick={() => void save(15, '已解除限制，双方可以主动发起和回复。')}>解除限制</button>
          <button className="button primary" disabled={draft === undefined || (policy.overridden && draft === policy.mask)}>保存权限</button>
        </div>
      </fieldset>}
    {saved && <Notice tone="success">{saved}</Notice>}
    {error && <Notice>{error}</Notice>}
  </form>;
}
