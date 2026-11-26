import { createRoot } from 'react-dom/client';
import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { Bell, BriefcaseBusiness, ChartNoAxesColumnIncreasing, ChevronDown, ChevronRight, FolderOpen, House, Layers3,
  KeyRound, LogOut, MessageSquare, RefreshCw, Search, Settings } from 'lucide-react';
import { ApiError, createClient, defaultPerformanceMonth, errorText, postJSON, type Client } from './api';
import { WorkspaceSearch, WorkspaceUpdates } from './workspace-tools';
import { Empty, Modal, Notice } from './ui';
import { workspaceHref, workspaceLocation, type AppDestination } from './workspace-location';
import './styles.css';
export type { Module, WorkbenchView, Destination } from './workspace-location';

const Home = lazy(() => import('./home'));
const Messaging = lazy(() => import('./communication-workspace'));
const Files = lazy(() => import('./files'));
const Casework = lazy(() => import('./casework'));
const Performance = lazy(() => import('./performance'));
const Administration = lazy(() => import('./modules/admin/admin'));

type Identity = { department: string; name: string; systemAdmin: boolean; auditReader: boolean; formal: boolean; mustChangePassword: boolean };
type Session = { client: Client; identity: Identity };

function sessionClient(onUnauthorized: (client: Client) => void) {
  const client = createClient(undefined, () => onUnauthorized(client));
  return client;
}
export const navigation = [
  { key: 'messages', title: '即时通讯', icon: MessageSquare },
  { key: 'files', title: '文件共享', icon: FolderOpen },
  { key: 'cases', title: '案件管理', icon: BriefcaseBusiness },
  { key: 'performance', title: '业绩管理', icon: ChartNoAxesColumnIncreasing },
] as const;
type Page = AppDestination & { entry?: string };

export function departmentName(department: string) {
  if (department === 'team-a') return 'A 部门';
  if (department === 'team-b') return 'B 部门';
  return department;
}

function DepartmentNotifications({ client, showCount, open, onOpen }: {
  client: Client; showCount: boolean; open: boolean; onOpen: () => void;
}) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!showCount || open) return;
    const controller = new AbortController();
    client.json<{ key: string; unread: number }[]>('/chat', { signal: controller.signal })
      .then(rows => {
        if (!controller.signal.aborted) setCount(rows.find(row => row.key === 'department')?.unread ?? 0);
      })
      .catch(() => { if (!controller.signal.aborted) setCount(0); });
    return () => controller.abort();
  }, [client, showCount, open]);
  return <button type="button" className="icon-button department-notifications" aria-label="部门消息通知" title="部门消息通知"
    aria-describedby={showCount && count > 0 ? 'department-notification-count' : undefined} onClick={onOpen}>
    <Bell size={19} aria-hidden="true" />
    {showCount && count > 0 && <>
      <span className="notification-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>
      <span id="department-notification-count" className="sr-only">{count} 条未读部门消息</span>
    </>}
  </button>;
}

function App() {
  const [session, setSession] = useState<Session | null>();
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [restoreFailed, setRestoreFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState('');
  const [destination, setDestination] = useState<Page>(() => workspaceLocation(window.location.hash));
  const [caseDestination, setCaseDestination] = useState<Page | null>(() => destination.module === 'cases' ? destination : null);
  const historyEntries = useRef(new Map<string, AppDestination>());

  const searchButton = useRef<HTMLButtonElement>(null);
  const [homeMonth, setHomeMonth] = useState(defaultPerformanceMonth);
  const [dialog, setDialog] = useState<'search' | 'updates' | 'password' | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const client = sessionClient(rejected => setSession(current => current?.client === rejected ? null : current));
    void client.json<Identity>('/me', { signal: controller.signal }).then(identity => {
      if (!controller.signal.aborted) setSession({ client, identity });
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && cause.status === 401) setSession(null);
      else setRestoreFailed(true);
    });
    return () => controller.abort();
  }, [restoreAttempt]);

  useEffect(() => {
    if (!session || session.identity.mustChangePassword) return;
    const controller = new AbortController();
    const update = () => {
      if (!document.hidden) void session.client.json('/directory/presence', { method: 'POST', signal: controller.signal }).catch(() => {});
    };
    update();
    const timer = window.setInterval(update, 30000);
    document.addEventListener('visibilitychange', update);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [session]);

  useEffect(() => {
    function restore(event: PopStateEvent) {
      const entry = event.state?.workbenchEntry;
      const saved = typeof entry === 'string' ? historyEntries.current.get(entry) : undefined;
      const next = saved && workspaceHref(saved) === window.location.hash
        ? { ...saved, entry } : workspaceLocation(window.location.hash);
      setDestination(next);
      if (next.module === 'cases') setCaseDestination(next);
      setDialog(null);
    }
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  const canSearch = Boolean(session && !session.identity.mustChangePassword && !dialog);
  useEffect(() => {
    if (!canSearch) return;
    function onShortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
          event.key.toLowerCase() !== 'k' || event.isComposing || event.defaultPrevented ||
          document.querySelector('dialog[open]')) return;
      event.preventDefault();
      searchButton.current?.focus({ preventScroll: true });
      setDialog('search');
    }
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [canSearch]);

  if (session === undefined) return <main>
    {restoreFailed ? <Empty>
      <p>暂时无法确认登录状态。</p>
      <button className="button primary" onClick={() => {
        setRestoreFailed(false);
        setRestoreAttempt(attempt => attempt + 1);
      }}>重试</button>
    </Empty> : <Empty loading>正在确认登录状态…</Empty>}
  </main>;
  if (!session) return <Login onLogin={next => {
    historyEntries.current.clear();
    const page = workspaceLocation(window.location.hash);
    setDestination(page);
    setCaseDestination(page.module === 'cases' ? page : null);
    setHomeMonth(defaultPerformanceMonth()); setDialog(null); setSignOutError(''); setSession(next);
  }} onUnauthorized={rejected => setSession(current => current?.client === rejected ? null : current)} />;

  const { identity, client } = session;
  async function signOut() {
    setSigningOut(true);
    setSignOutError('');
    try {
      await client.json('/logout', { method: 'POST' });
      historyEntries.current.clear();
      window.history.replaceState(null, '', workspaceHref({ module: 'home' }));
      setDestination({ module: 'home' });
      setCaseDestination(null);
      setSession(current => current?.client === client ? null : current);
    } catch (cause) {
      setSignOutError(errorText(cause));
    } finally {
      setSigningOut(false);
    }
  }
  const changedPassword = () => {
    setDialog(null);
    setSession(current => current?.client === client ? null : current);
  };
  if (identity.mustChangePassword) return <main className="password-required">
    <PasswordChange client={client} required onChange={changedPassword} onClose={() => void signOut()} />
    {signOutError && <Notice>{signOutError}</Notice>}
  </main>;
  const mayManage = identity.systemAdmin || identity.auditReader;
  const module = destination.module === 'admin' && !mayManage ? 'home' : destination.module;
  const title = module === 'home' ? '首页工作台' : module === 'files' ? '文件中心' : module === 'admin' ? '系统管理' : navigation.find(item => item.key === module)?.title;
  const department = departmentName(identity.department);
  const navigate = (next: AppDestination) => {
    const entry = crypto.randomUUID();
    historyEntries.current.set(entry, next);
    window.history.pushState({ workbenchEntry: entry }, '', workspaceHref(next));
    const page = { ...next, entry };
    setDestination(page);
    if (next.module === 'cases') setCaseDestination(page);
    setDialog(null);
  };

  return (
    <div className={module === 'home' ? 'workspace workspace-home' : 'workspace'}>
      <a className="skip-link" href="#main-content" onClick={event => {
        event.preventDefault();
        document.getElementById('main-content')?.focus();
      }}>跳到主内容</a>
      <aside className="sidebar">
        <div className="brand"><span className="brand-icon"><Layers3 size={21} aria-hidden="true" /></span>
          <div><strong>企业协同工作台</strong><small>Enterprise Workplace</small></div>
        </div>
        <button className="home-navigation" aria-current={module === 'home' ? 'page' : undefined}
          onClick={() => { if (module !== 'home') navigate({ module: 'home' }); }}>
          <House size={18} aria-hidden="true" />首页工作台
        </button>
        <nav aria-label="业务模块" className="main-navigation">
          {navigation.map(({ key, title, icon: Icon }) => <button key={key}
            aria-current={module === key ? 'page' : undefined}
            onClick={() => { if (key !== module) navigate(key === 'cases' ? { module: key, view: caseDestination?.view, caseBatch: caseDestination?.caseBatch } : { module: key }); }}>
            <Icon size={18} aria-hidden="true" /><span>{title}</span>
          </button>)}
        </nav>
        {mayManage && <nav aria-label="管理工具" className="main-navigation admin-navigation">
          <button aria-current={module === 'admin' ? 'page' : undefined}
            onClick={() => { if (module !== 'admin') navigate({ module: 'admin' }); }}>
            <Settings size={18} aria-hidden="true" /><span>系统管理</span>
          </button>
        </nav>}
        <div className="sidebar-footer"><span className={identity.formal ? 'environment-dot formal-dot' : 'environment-dot'} />{identity.formal ? '正式账号' : '试运行 · 合成数据'}</div>
      </aside>
      <header className="topbar">
        <div className="breadcrumbs"><span>工作台</span><ChevronRight size={13} aria-hidden="true" /><strong>{title}</strong></div>
        <button ref={searchButton} className="global-search" aria-keyshortcuts="Control+K Meta+K" onClick={() => setDialog('search')}>
          <Search size={16} aria-hidden="true" /><span>搜索案件、文件、消息</span><kbd aria-hidden="true">Ctrl / ⌘ K</kbd>
        </button>
        <div className="top-actions">
          <DepartmentNotifications key={identity.name} client={client} showCount={module === 'home'}
            open={dialog === 'updates'} onOpen={() => setDialog('updates')} />
          <details className="profile">
            <summary aria-label="个人菜单">
              <span className="avatar profile-avatar">{identity.name.slice(-2)}</span>
              <span className="profile-name"><strong>{identity.name}</strong><small>{department}</small></span>
              <ChevronDown size={14} aria-hidden="true" />
            </summary>
            <div className="profile-menu"><strong>{identity.name}</strong><small>{department}</small>
              {signOutError && <Notice>{signOutError}</Notice>}
              {identity.formal && <button className="button" onClick={event => {
                event.currentTarget.closest('details')?.removeAttribute('open');
                setDialog('password');
              }}><KeyRound size={15} />修改密码</button>}
              <button className="button" disabled={signingOut} onClick={() => void signOut()}>
                <LogOut size={15} />{signingOut ? '正在退出…' : '退出登录'}
              </button>
            </div>
          </details>
        </div>
      </header>
      <main className="main" id="main-content" tabIndex={-1}>
        <div className={module === 'home' || module === 'messages' ? 'page-heading sr-only' : 'page-heading'}><h1>{title}</h1></div>
        <Suspense fallback={<Empty loading>正在加载模块…</Empty>} key={destination.entry}>
          {module === 'home' && <Home client={client} name={identity.name} department={department} month={homeMonth} onMonth={setHomeMonth} navigate={navigate} />}
          {module === 'messages' && <Messaging client={client} identity={identity.name} department={department} target={destination.item} auditReader={identity.auditReader} />}
          {module === 'files' && <Files client={client} department={department} target={destination.item} startUpload={destination.view === 'files-upload'} />}
          {module === 'performance' && <Performance client={client} department={department} initialView={destination.view} initialMonth={destination.month} />}
          {module === 'admin' && <Administration client={client} department={department} systemAdmin={identity.systemAdmin} auditReader={identity.auditReader} />}
        </Suspense>
        {caseDestination && <div hidden={module !== 'cases'}>
          <Suspense fallback={<Empty loading>正在加载案件管理…</Empty>}>
            <Casework client={client} department={identity.department} location={caseDestination} active={module === 'cases'}
              navigate={navigate} />
          </Suspense>
        </div>}
      </main>
      {dialog === 'password' && <PasswordChange client={client} onChange={changedPassword} onClose={() => setDialog(null)} />}
      {dialog === 'search' && <WorkspaceSearch client={client} close={() => setDialog(null)} navigate={navigate} />}
      {dialog === 'updates' && <WorkspaceUpdates client={client} close={() => setDialog(null)} navigate={navigate} />}
    </div>
  );
}

function Login({ onLogin, onUnauthorized }: {
  onLogin: (session: Session) => void; onUnauthorized: (client: Client) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [config, setConfig] = useState<{ formal: boolean }>();
  const [configFailure, setConfigFailure] = useState(false);
  const [configRevision, setConfigRevision] = useState(0);
  const [captcha, setCaptcha] = useState<{ id: string; url: string }>();
  const [captchaFailure, setCaptchaFailure] = useState('');
  const [captchaRevision, setCaptchaRevision] = useState(0);
  const [answer, setAnswer] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void createClient().json<{ formal: boolean }>('/login/config', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setConfig(data); })
      .catch(() => { if (!controller.signal.aborted) setConfigFailure(true); });
    return () => controller.abort();
  }, [configRevision]);

  useEffect(() => {
    if (!config?.formal) return;
    const controller = new AbortController();
    let url = '';
    void createClient().json<{ id: string; image: string }>('/login/captcha', { method: 'POST', signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        const bytes = Uint8Array.from(atob(data.image), char => char.charCodeAt(0));
        url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
        setCaptcha({ id: data.id, url });
      })
      .catch(cause => { if (!controller.signal.aborted) setCaptchaFailure(errorText(cause)); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [config, captchaRevision]);

  function refreshCaptcha() {
    setCaptcha(undefined);
    setCaptchaFailure('');
    setAnswer('');
    setCaptchaRevision(revision => revision + 1);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    if (!config || (config.formal && !captcha)) return;
    setError('');
    setBusy(true);
    try {
      if (config.formal) {
        await createClient().json('/login', postJSON({
          username: values.get('username'), password: values.get('password'), challenge: captcha?.id, captcha: answer,
        }));
      } else {
        const token = String(values.get('token') ?? '').trim();
        await createClient(token).json('/login', { method: 'POST' });
      }
      const client = sessionClient(onUnauthorized);
      const identity = await client.json<Identity>('/me').catch(cause => {
        if (cause instanceof ApiError && cause.status === 401) {
          throw new Error('浏览器无法保存登录状态，请通过 HTTPS 入口访问并允许 Cookie。');
        }
        throw cause;
      });
      onLogin({ client, identity });
    } catch (cause) {
      setError(errorText(cause));
      if (config.formal) refreshCaptcha();
      setBusy(false);
    }
  }

  return <main className="login">
    <section className="login-brand" aria-label="企业综合协同工作台">
      <div className="login-art" aria-hidden="true"><span /><span /><span /></div>
      <div className="login-brand-content">
        <div className="brand-icon"><Layers3 size={27} aria-hidden="true" /></div>
        <p>Enterprise Workplace</p><h1>企业综合<br />协同工作台</h1>
        <ul>{navigation.map(({ key, title, icon: Icon }) => <li key={key}><Icon size={17} aria-hidden="true" />{title}</li>)}</ul>
      </div>
    </section>
    <section className="login-form-area">
      <div className="login-panel">
        {config && !config.formal && <span className="pill blue">测试环境</span>}
        <h2>登录工作台</h2>
        {config ? <>
          <p>{config.formal ? '使用管理员开通的工作台账号。' : '请输入管理员提供的试运行访问码。'}</p>
          <form onSubmit={submit} className="login-form">
            {config.formal ? <>
              <label htmlFor="username">用户名</label>
              <input id="username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={64} required disabled={busy} />
              <label htmlFor="password">密码</label>
              <input id="password" name="password" type="password" autoComplete="current-password" maxLength={256} required disabled={busy} />
              <label htmlFor="captcha">图形验证码</label>
              <div className="login-captcha">
                <input id="captcha" name="captcha" autoComplete="off" inputMode="numeric" pattern="[0-9]{4}" placeholder="4 位数字"
                  value={answer} onChange={event => setAnswer(event.target.value.replace(/[^0-9]/g, ''))} maxLength={4} required disabled={busy || !captcha} />
                {captcha && <img src={captcha.url} alt="图形验证码" />}
                <button type="button" className="button" title="刷新验证码" aria-label="刷新验证码" onClick={refreshCaptcha}
                  disabled={busy || (!captcha && !captchaFailure)}><RefreshCw size={16} aria-hidden="true" /></button>
              </div>
              {captchaFailure && <Notice>{captchaFailure}</Notice>}
            </> : <>
              <label htmlFor="token">试运行访问码</label>
              <input id="token" name="token" type="password" autoComplete="off" required disabled={busy} />
            </>}
            {error && <Notice>{error}</Notice>}
            <button className="button primary" disabled={busy || (config.formal && !captcha)}>{busy ? '登录中…' : '登录'}</button>
          </form>
        </> : configFailure ? <>
          <Notice>暂时无法读取登录配置。</Notice>
          <button className="button" onClick={() => {
            setConfigFailure(false);
            setConfigRevision(revision => revision + 1);
          }}>重试</button>
        </> : <Empty loading>正在加载登录配置…</Empty>}
      </div>
    </section>
  </main>;
}

function PasswordChange({ client, required = false, onChange, onClose }: {
  client: Client; required?: boolean; onChange: () => void; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const next = values.get('next');
    if (next !== values.get('confirm')) {
      setError('两次输入的新密码不一致。');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await client.json('/me/password', postJSON({ current: values.get('current'), next }));
      onChange();
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }
  return <Modal title={required ? '设置正式密码' : '修改密码'} close={onClose}>
    <p>{required ? '首次登录请先设置新密码。保存后用新密码重新登录。' : '保存后，所有设备须使用新密码重新登录。'}</p>
    <form className="login-form" onSubmit={submit}>
      <label htmlFor="current-password">{required ? '初始密码' : '当前密码'}</label>
      <input id="current-password" name="current" type="password" autoComplete="current-password" disabled={busy} required />
      <label htmlFor="next-password">新密码</label>
      <small id="password-requirements" className="muted">8 至 128 个字符，包含大写字母、小写字母、数字、符号中的至少三类。</small>
      <input id="next-password" name="next" type="password" aria-describedby="password-requirements" autoComplete="new-password" minLength={8} maxLength={256} disabled={busy} required />
      <label htmlFor="confirm-password">确认新密码</label>
      <input id="confirm-password" name="confirm" type="password" autoComplete="new-password" minLength={8} maxLength={256} disabled={busy} required />
      {error && <Notice>{error}</Notice>}
      <button className="button primary" disabled={busy}>{busy ? '保存中…' : '保存密码'}</button>
      {required && <button className="button" type="button" disabled={busy} onClick={onClose}>退出登录</button>}
    </form>
  </Modal>;
}

createRoot(document.getElementById('root')!).render(<App />);
