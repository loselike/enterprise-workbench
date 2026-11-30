import { useEffect, useState } from 'react';
import { UserRound } from 'lucide-react';
import { errorText, type Client } from './api';
import { Empty, Modal, Notice } from './ui';
import './personal-center.css';

type PersonalProfile = {
  code: string;
  name: string;
  login: string;
  department: string;
  job: string;
  extension: string;
  roles: string[];
};

function ProfileCard({ profile }: { profile: PersonalProfile }) {
  const fields = [
    ['工号', profile.code],
    ['登录账号', profile.login],
    ['部门', profile.department],
    ['岗位', profile.job],
    ['分机号', profile.extension],
  ];

  return <div className="personal-center detail-body">
    <div className="personal-center-identity">
      <span className="avatar profile-avatar" aria-hidden="true">{profile.name.slice(-2)}</span>
      <strong>{profile.name}</strong>
    </div>
    <dl className="facts">
      {fields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value || '—'}</dd></div>)}
      <div>
        <dt>角色</dt>
        <dd className="personal-center-roles">
          {profile.roles.map(role => <span key={role} className="pill blue">{role}</span>)}
        </dd>
      </div>
    </dl>
  </div>;
}

export function PersonalCenter({ client, onClose }: { client: Client; onClose: () => void }) {
  const [profile, setProfile] = useState<PersonalProfile | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void client.json<PersonalProfile>('/me/profile', { signal: controller.signal }).then(next => {
      if (!controller.signal.aborted) setProfile(next);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(errorText(reason));
    });
    return () => controller.abort();
  }, [client, attempt]);

  return <Modal title="个人中心" close={onClose} titleIcon={<UserRound size={16} aria-hidden="true" />}>
    {profile ? <ProfileCard profile={profile} /> : error ? <div className="detail-body personal-center-error">
      <Notice>{error}</Notice>
      <button type="button" className="button" onClick={() => {
        setError('');
        setAttempt(value => value + 1);
      }}>重试</button>
    </div> : <Empty loading>正在加载个人资料…</Empty>}
  </Modal>;
}
