import { useState } from 'react';
import { errorText } from './api';
import { Modal, Notice } from './ui';

const presets = [{ mask: 15, label: '双向通信' }, { mask: 3, label: '单向（仅发送）' },
  { mask: 12, label: '单向（仅接收）' }, { mask: 0, label: '禁止通信' }];
export const maskLabel = (mask: number) => presets.find(preset => preset.mask === mask)?.label ?? '自定义';

export function Presets({ mask, change }: { mask: number; change: (value: number) => void }) {
  return <div className="policy-presets">{presets.map(preset => <button type="button" className="button"
    key={preset.mask} aria-pressed={mask === preset.mask} onClick={() => change(preset.mask)}>{preset.label}</button>)}</div>;
}

export function Matrix({ mask, change, left, right, symmetric }: {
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


export function PolicyDialog({ title, people, close, save }: { title: string; people?: number; close: () => void; save: (mask: number) => Promise<void> }) {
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
