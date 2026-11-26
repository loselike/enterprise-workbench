import { useState, type FormEvent } from 'react';
import { Check, Circle, Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { errorText, postJSON, type Client } from './api';
import { Modal, Notice } from './ui';
import './password-change.css';

const characterClasses = [
  { label: '包含大写字母（如 A–Z）', pattern: /\p{Lu}/u },
  { label: '包含小写字母（如 a–z）', pattern: /\p{Ll}/u },
  { label: '包含数字（如 0–9）', pattern: /\p{Nd}/u },
  { label: '包含符号（如 ! @ # $ %）', pattern: /[\p{P}\p{S}]/u },
] as const;

const minLength = 8;
const maxLength = 128;
const minimumClasses = 3;

function passwordRequirements(password: string) {
  const count = Array.from(password).length;
  const classes = characterClasses.map(({ pattern }) => pattern.test(password));
  const classCount = classes.filter(Boolean).length;
  const lengthMet = count >= minLength && count <= maxLength;
  return { count, classes, classCount, lengthMet, valid: lengthMet && classCount >= minimumClasses };
}

const strengthLabels = ['待输入', '未达标', '符合要求', '较强', '强'];

function PasswordRules({ rules }: { rules: ReturnType<typeof passwordRequirements> }) {
  const { count, classes, classCount, lengthMet, valid } = rules;
  let level = 0;
  if (count > 0) level = 1;
  if (valid) level = 2;
  if (valid && count >= 12) level = 3;
  if (valid && count >= 14 && classCount === characterClasses.length) level = 4;
  const requirements = [
    { label: '8–128 个字符', met: lengthMet, id: 'password-length' },
    ...characterClasses.map(({ label }, index) => ({ label, met: classes[index], id: undefined })),
  ];

  return <div className="password-rules">
    <div className="password-strength" data-level={level}>
      <div className="password-strength-track" aria-hidden="true">
        {[1, 2, 3, 4].map(segment => <span key={segment} data-filled={segment <= level} />)}
      </div>
      <div className="password-strength-summary">
        <span aria-live="polite">密码强度 · {strengthLabels[level]}</span>
        <span id="password-complexity">四类字符至少满足三类（已满足 {classCount}/4 类）</span>
      </div>
    </div>
    <ul className="password-checklist">
      {requirements.map(({ label, met, id }) => <li key={label} data-met={met}>
        <span className="password-rule-mark" aria-hidden="true">{met ? <Check size={11} strokeWidth={3} /> : <Circle size={15} />}</span>
        <span id={id}>{label}</span><span className="sr-only">{met ? '，已满足' : '，尚未满足'}</span>
      </li>)}
    </ul>
  </div>;
}

type PasswordFieldName = 'current' | 'next' | 'confirm';

function PasswordInput({ name, label, disabled, onInput, hint, invalid }: {
  name: PasswordFieldName; label: string; disabled: boolean; onInput?: (value: string) => void; hint?: string; invalid?: boolean;
}) {
  const [visible, setVisible] = useState(false);
  return <div className="password-input">
    <input id={`${name}-password`} name={name} type={visible ? 'text' : 'password'}
      autoComplete={name === 'current' ? 'current-password' : 'new-password'}
      autoCapitalize="off" spellCheck={false} disabled={disabled} required aria-describedby={hint}
      aria-invalid={invalid || undefined} onInput={onInput && (event => onInput(event.currentTarget.value))} />
    <button type="button" className="icon-button" disabled={disabled} aria-label={`显示${label}`}
      title={`${visible ? '隐藏' : '显示'}${label}`} aria-pressed={visible}
      aria-controls={`${name}-password`} onClick={() => setVisible(shown => !shown)}>
      {visible ? <Eye size={18} aria-hidden="true" /> : <EyeOff size={18} aria-hidden="true" />}
    </button>
  </div>;
}

function PasswordLabel({ name, children }: { name: PasswordFieldName; children: string }) {
  return <label htmlFor={`${name}-password`}>{children} <span aria-hidden="true">*</span></label>;
}

export function PasswordChange({ client, required = false, closing = false, closeError, onChange, onClose }: {
  client: Client; required?: boolean; closing?: boolean; closeError?: string; onChange: () => void; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: PasswordFieldName } | null>(null);
  const [rules, setRules] = useState(() => passwordRequirements(''));
  const blocked = busy || closing;
  const currentLabel = required ? '初始密码' : '当前密码';

  function updateNewPassword(value: string) {
    setRules(passwordRequirements(value));
    setError(previous => previous?.field ? null : previous);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    const current = String(values.get('current') ?? '');
    const next = String(values.get('next') ?? '');
    const updatedRules = passwordRequirements(next);
    setRules(updatedRules);
    if (!updatedRules.valid || current === next) {
      setError({
        field: 'next',
        message: updatedRules.valid ? '请输入不同的新密码。' : '新密码须为 8–128 个字符，并包含至少三类字符。',
      });
      form.querySelector<HTMLInputElement>('#next-password')?.focus();
      return;
    }
    if (next !== values.get('confirm')) {
      setError({ field: 'confirm', message: '两次输入的新密码不一致。' });
      form.querySelector<HTMLInputElement>('#confirm-password')?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await client.json('/me/password', postJSON({ current, next }));
      onChange();
    } catch (cause) {
      setError({ message: errorText(cause) });
      setBusy(false);
    }
  }

  return <Modal id="password-change-dialog" title={required ? '设置正式密码' : '修改密码'}
    titleIcon={<LockKeyhole size={23} aria-hidden="true" />} initialFocus="#current-password"
    close={onClose} closeDisabled={blocked} closeLabel={required ? '退出登录' : '关闭'}>
    <div className="password-change-notice">
      <Notice tone="info">{required && '首次登录请先设置正式密码。'}保存后，所有设备将退出登录，请使用新密码重新登录。</Notice>
    </div>
    <form onSubmit={submit} aria-busy={blocked}>
      <div className="password-change-fields">
        <div className="password-change-row password-change-current">
          <PasswordLabel name="current">{currentLabel}</PasswordLabel>
          <PasswordInput name="current" label={currentLabel} disabled={blocked} />
        </div>
        <div className="password-change-row">
          <PasswordLabel name="next">新密码</PasswordLabel>
          <div className="password-change-new">
            <PasswordInput name="next" label="新密码" disabled={blocked} invalid={error?.field === 'next'}
              hint={error?.field === 'next' ? 'password-length password-complexity password-error' : 'password-length password-complexity'}
              onInput={updateNewPassword} />
            <PasswordRules rules={rules} />
          </div>
        </div>
        <div className="password-change-row">
          <PasswordLabel name="confirm">确认新密码</PasswordLabel>
          <PasswordInput name="confirm" label="确认新密码" disabled={blocked} invalid={error?.field === 'confirm'}
            hint={error?.field === 'confirm' ? 'password-error' : undefined} onInput={() => setError(previous => previous?.field === 'confirm' ? null : previous)} />
        </div>
        {(error || closeError) && <div id="password-error"><Notice>{error?.message || closeError}</Notice></div>}
      </div>
      <footer className="password-change-actions">
        <button className="button" type="button" disabled={blocked} onClick={onClose}>
          {required ? (closing ? '正在退出…' : '退出登录') : '取消'}
        </button>
        <button className="button primary" type="submit" disabled={blocked}>{busy ? '保存中…' : '保存密码'}</button>
      </footer>
    </form>
  </Modal>;
}
