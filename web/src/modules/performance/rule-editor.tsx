import { useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { money } from '../../api';
import { Modal, Notice } from '../../ui';

export type RuleKind = 'weight' | 'commission';
export type Scope = {
  kind: RuleKind; name: string; principal: string; caseType: string; placement: string; placementSub: string;
};
export type Person = { code: string; name: string };
export type Settings = { weight?: number; commission?: Commission };
type Commission = {
  tierBy: 'recoveredAmount' | 'recoveryRate'; cycle: 'monthly' | 'quarterly'; capCents: number | null;
  tiers: { threshold: number; rateBps: number }[]; shares: { employee: string; shareBps: number }[];
};
export type Draft = { effectiveOn: string; enabled: boolean; settings: Settings };
export type Version = Draft & {
  version: number; revision: number; savedAt: string; savedBy: string; publishedAt?: string; publishedBy?: string;
};

const maxAmount = 9999999999.99;

const percentage = (bps: number) => (bps / 100).toFixed(2) + '%';

export function scopeLabel(scope: Scope) {
  return [scope.principal, scope.caseType, scope.placement, scope.placementSub].filter(Boolean).join(' / ') || '本部门';
}

function nextDate(date: string) {
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() + 1);
  return day.toISOString().slice(0, 10);
}

export function RuleEditor({ kind, existing, previous, today, people, busy, error, close, save }: {
  kind: RuleKind; existing?: Scope; previous?: Version; today: string; people: Person[];
  busy: boolean; error: string; close: () => void; save: (scope: Scope, draft: Draft) => void;
}) {
  const weightRule = kind === 'weight';
  const commission = previous?.settings.commission;
  const [scope, setScope] = useState<Scope>(existing ?? { kind, name: '', principal: '', caseType: '', placement: '', placementSub: '' });
  const minDate = previous?.publishedAt && previous.effectiveOn >= today ? nextDate(previous.effectiveOn) : today;
  const [effectiveOn, setEffectiveOn] = useState(previous && !previous.publishedAt ? previous.effectiveOn : minDate);
  const [enabled, setEnabled] = useState(previous?.enabled ?? true);
  const [weight, setWeight] = useState(String(previous?.settings.weight ?? ''));
  const [tierBy, setTierBy] = useState<Commission['tierBy']>(commission?.tierBy ?? 'recoveredAmount');
  const [cycle, setCycle] = useState<Commission['cycle']>(commission?.cycle ?? 'monthly');
  const [cap, setCap] = useState(commission?.capCents == null ? '' : String(commission.capCents / 100));
  const [tiers, setTiers] = useState(() => commission?.tiers.map(tier => ({
    threshold: String(tier.threshold / 100), rate: String(tier.rateBps / 100),
  })) ?? [{ threshold: '0', rate: '' }]);
  const [shares, setShares] = useState(() => commission?.shares?.map(share => ({
    employee: share.employee, rate: String(share.shareBps / 100),
  })) ?? []);
  const [validation, setValidation] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    setValidation('');
    if (!weightRule && tiers.some((tier, index) => index > 0 && Number(tier.threshold) <= Number(tiers[index - 1].threshold))) {
      setValidation('阶梯起点须从低到高且不重复');
      return;
    }
    const scale = (value: string) => Math.round(Number(value) * 100);
    const settings: Settings = weightRule ? { weight: Number(weight) } : {
      commission: {
        cycle, tierBy, capCents: cap === '' ? null : scale(cap),
        tiers: tiers.map(tier => ({ threshold: scale(tier.threshold), rateBps: scale(tier.rate) })),
        shares: shares.map(share => ({ employee: share.employee, shareBps: scale(share.rate) })),
      },
    };
    save(scope, { effectiveOn, enabled, settings });
  }

  return <Modal title={!existing ? (weightRule ? '新建权重规则' : '新建佣金规则')
    : previous?.publishedAt ? '新建规则版本' : '编辑规则草稿'} close={close}>
    <form className="rule-editor" onSubmit={submit}>
      <fieldset disabled={busy}>
        {!existing ? <div className="rule-fields">
          <label className="field rule-field-wide">规则名称<input value={scope.name} required maxLength={80}
            onChange={event => setScope({ ...scope, name: event.target.value })} /></label>
          <label className="field">委托方<input value={scope.principal} required={weightRule} maxLength={80}
            onChange={event => setScope({ ...scope, principal: event.target.value })} /></label>
          <label className="field">业务类型<input value={scope.caseType} required={weightRule} maxLength={80}
            onChange={event => setScope({ ...scope, caseType: event.target.value })} /></label>
          <label className="field">手别<input value={scope.placement} required={weightRule} maxLength={80}
            onChange={event => setScope({ ...scope, placement: event.target.value })} /></label>
          <label className="field">手别子项<input value={scope.placementSub} maxLength={80} placeholder="多个子项用分号分隔"
            onChange={event => setScope({ ...scope, placementSub: event.target.value })} /></label>
          {!weightRule && <small className="muted rule-field-wide">适用范围留空时，规则适用于本部门。</small>}
        </div> : <div className="rule-editor-scope"><strong>{existing.name}</strong><span className="muted">{scopeLabel(existing)}</span></div>}
        <div className="rule-fields">
          <label className="field">生效日期<input type="date" min={minDate} max="9999-12-31"
            required value={effectiveOn} onChange={event => setEffectiveOn(event.target.value)} /></label>
          <label className="field">生效后状态<select aria-label="生效后状态" value={enabled ? 'on' : 'off'}
            onChange={event => setEnabled(event.target.value === 'on')}>
            <option value="on">启用</option><option value="off">停用</option>
          </select></label>
          {weightRule && <label className="field">权重（0–100）<input type="number" min="0" max="100" step="1" required
            value={weight} onChange={event => setWeight(event.target.value)} /></label>}
        </div>
        {!weightRule && <>
          <div className="rule-fields">
            <label className="field">阶梯指标<select aria-label="阶梯指标" value={tierBy} onChange={event => setTierBy(event.target.value as Commission['tierBy'])}>
              <option value="recoveredAmount">回款金额</option><option value="recoveryRate">回收率</option>
            </select></label>
            <label className="field">发放周期<select aria-label="发放周期" value={cycle} onChange={event => setCycle(event.target.value as Commission['cycle'])}>
              <option value="monthly">月度</option><option value="quarterly">季度</option>
            </select></label>
            <label className="field">佣金封顶（元）<input type="number" min="0.01" max={maxAmount} step="0.01"
              value={cap} placeholder="留空表示不设封顶" onChange={event => setCap(event.target.value)} /></label>
          </div>
          <div className="rule-editor-group">
            <div className="toolbar"><h3>佣金阶梯</h3>
              <button type="button" className="button push-end" disabled={tiers.length >= 20}
                onClick={() => setTiers([...tiers, { threshold: '', rate: '' }])}><Plus size={14} />添加阶梯</button></div>
            {tiers.map((tier, index) => <div className="rule-field-row" key={index}>
              <label className="field">起点（{tierBy === 'recoveredAmount' ? '元' : '%'}）
                <input aria-label={`第 ${index + 1} 档起点`} type="number" min="0" step="0.01" required
                  max={tierBy === 'recoveredAmount' ? maxAmount : 100} value={tier.threshold}
                  onChange={event => setTiers(tiers.map((row, i) => i === index ? { ...row, threshold: event.target.value } : row))} /></label>
              <label className="field">佣金比例（%）
                <input aria-label={`第 ${index + 1} 档佣金比例`} type="number" min="0" max="100" step="0.01" required value={tier.rate}
                  onChange={event => setTiers(tiers.map((row, i) => i === index ? { ...row, rate: event.target.value } : row))} /></label>
              <button type="button" className="icon-button" aria-label={`移除第 ${index + 1} 档`} disabled={tiers.length === 1}
                onClick={() => setTiers(tiers.filter((_, i) => i !== index))}><X size={16} /></button>
            </div>)}
          </div>
          <div className="rule-editor-group">
            <div className="toolbar"><h3>人员分成</h3>
              <button type="button" className="button push-end" disabled={shares.length >= Math.min(people.length, 50)}
                onClick={() => setShares([...shares, { employee: '', rate: '' }])}><Plus size={14} />添加人员</button></div>
            {shares.map((share, index) => <div className="rule-field-row" key={index}>
              <label className="field">人员<select aria-label={`第 ${index + 1} 行分成人员`} required value={share.employee}
                onChange={event => setShares(shares.map((row, i) => i === index ? { ...row, employee: event.target.value } : row))}>
                <option value="">请选择人员</option>
                {people.map(person => <option key={person.code} value={person.code}
                  disabled={shares.some((row, i) => i !== index && row.employee === person.code)}>{person.name}（{person.code}）</option>)}
              </select></label>
              <label className="field">分成比例（%）
                <input aria-label={`第 ${index + 1} 行分成比例`} type="number" min="0.01" max="100" step="0.01" required value={share.rate}
                  onChange={event => setShares(shares.map((row, i) => i === index ? { ...row, rate: event.target.value } : row))} /></label>
              <button type="button" className="icon-button" aria-label={`移除第 ${index + 1} 行人员`}
                onClick={() => setShares(shares.filter((_, i) => i !== index))}><X size={16} /></button>
            </div>)}
          </div>
        </>}
      </fieldset>
      {(error || validation) && <Notice>{validation || error}</Notice>}
      <div className="toolbar rule-editor-actions">
        <button type="button" className="button push-end" onClick={close} disabled={busy}>取消</button>
        <button className="button primary" type="submit" disabled={busy}>{busy ? '保存中…' : '保存草稿'}</button>
      </div>
    </form>
  </Modal>;
}

export function RuleValues({ settings }: { settings: Settings }) {
  const commission = settings.commission;
  if (!commission) return <dl className="facts"><div><dt>权重</dt><dd>{settings.weight}</dd></div></dl>;
  const byRate = commission.tierBy === 'recoveryRate';
  return <>
    <dl className="facts">
      <div><dt>阶梯指标</dt><dd>{byRate ? '回收率' : '回款金额'}</dd></div>
      <div><dt>发放周期</dt><dd>{commission.cycle === 'monthly' ? '月度' : '季度'}</dd></div>
      <div><dt>佣金封顶</dt><dd>{commission.capCents == null ? '未设' : money(commission.capCents)}</dd></div>
    </dl>
    <div className="table-scroll"><table aria-label="版本佣金阶梯">
      <thead><tr><th scope="col">起点</th><th scope="col">佣金比例</th></tr></thead>
      <tbody>{commission.tiers.map(tier => <tr key={tier.threshold}>
        <td>{byRate ? percentage(tier.threshold) : money(tier.threshold)}</td><td>{percentage(tier.rateBps)}</td>
      </tr>)}</tbody>
    </table></div>
    {!!commission.shares?.length && <div className="table-scroll"><table aria-label="版本人员分成">
      <thead><tr><th scope="col">人员编号</th><th scope="col">分成比例</th></tr></thead>
      <tbody>{commission.shares.map(share => <tr key={share.employee}><td>{share.employee}</td><td>{percentage(share.shareBps)}</td></tr>)}</tbody>
    </table></div>}
  </>;
}
