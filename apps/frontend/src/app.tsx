import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, BookOpen, Boxes, CalendarClock, ChevronDown, ChevronRight, CircleHelp, ClipboardList, Code2, Command, Copy, FolderKanban, KeyRound, LayoutDashboard, LogIn, LogOut, Menu, Plus, Settings, ShieldAlert, X } from 'lucide-react';
import { Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import type { Project } from '@queueforge/shared';
import { api, authenticate, enterSession, json, readOverviewEvents, refreshSession, signOut, subscribeSession, type AuthInput, type AuthResult, type Session } from './api';
import { OverviewPage } from './overview';
import { JobsPage, JobDetailPage } from './jobs';
import { QueuesPage, SchedulesPage, SettingsPage } from './management';
import { Brand, Empty, ErrorNotice, FormActions, IconTile, Loading, Modal, Toast, dataFrom } from './ui';
import { WorkspaceContext, overviewKey, projectPath, useWorkspace } from './workspace';

const mainLinks = [
  { to: '/', text: 'Overview', icon: LayoutDashboard },
  { to: '/queues', text: 'Queues', icon: Boxes },
  { to: '/jobs', text: 'Jobs', icon: ClipboardList },
  { to: '/schedules', text: 'Schedules', icon: CalendarClock },
  { to: '/dead-letter', text: 'Dead letter', icon: ShieldAlert },
];
const pageNames: Record<string, string> = {
  '/': 'Overview', '/queues': 'Queues', '/jobs': 'Jobs', '/schedules': 'Schedules', '/dead-letter': 'Dead letter', '/settings': 'Settings',
};

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [selected, setSelected] = useState(() => localStorage.getItem('queueforge-project') ?? '');
  const [projectOpen, setProjectOpen] = useState(false);
  const [message, setMessage] = useState('');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    subscribeSession(setSession);
    void refreshSession().catch(() => undefined).finally(() => setReady(true));
    return () => subscribeSession(() => {});
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(''), 4200);
    return () => window.clearTimeout(timer);
  }, [message]);

  const projects = useQuery({
    queryKey: ['projects', session?.user.id],
    enabled: !!session,
    queryFn: () => api<Project[]>('/projects'),
  });
  const currentProject = projects.data?.find((item) => item._id === selected) ?? projects.data?.[0];
  const selectProject = (id: string) => {
    setSelected(id);
    localStorage.setItem('queueforge-project', id);
  };

  async function logout() {
    try {
      await signOut();
      queryClient.clear();
      navigate('/');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Sign out failed');
    }
  }

  if (!ready) return <main className="boot"><Brand /><Loading /></main>;
  return <WorkspaceContext.Provider value={{
    project: currentProject, session, demo: !session, openProject: () => setProjectOpen(true), notify: setMessage,
  }}>
    <Routes>
      <Route path="/login" element={<AuthPage mode="login" />} />
      <Route path="/signup" element={<AuthPage mode="signup" />} />
      <Route path="/forgot-password" element={<AuthPage mode="reset-password" />} />
      <Route path="*" element={
        <Shell projects={projects.data ?? []} onProject={selectProject} logout={logout}>
          {session && !currentProject
            ? projects.isPending
              ? <Loading />
              : projects.isError
                ? <ErrorNotice error={projects.error} />
                : <div className="onboarding panel"><Empty title="Create your first project" icon={FolderKanban}
                    action={<button className="button button-primary" onClick={() => setProjectOpen(true)}><Plus size={17} /> New project</button>}>
                    A project keeps its queues, jobs and API key together.
                  </Empty></div>
            : <Routes>
                <Route path="/" element={<OverviewPage />} />
                <Route path="/queues" element={<QueuesPage />} />
                <Route path="/jobs" element={<JobsPage />} />
                <Route path="/jobs/:jobId" element={<JobDetailPage />} />
                <Route path="/schedules" element={<SchedulesPage />} />
                <Route path="/dead-letter" element={<JobsPage deadOnly />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="*" element={<Empty title="Page unavailable" action={<Link className="button button-secondary" to="/">Back to overview</Link>}>This page could not be found.</Empty>} />
              </Routes>}
        </Shell>
      } />
    </Routes>
    {projectOpen && session && <ProjectModal onClose={() => setProjectOpen(false)} onCreated={selectProject} />}
    {message && <Toast message={message} onClose={() => setMessage('')} />}
  </WorkspaceContext.Provider>;
}

function Shell({ children, projects, onProject, logout }: {
  children: React.ReactNode; projects: Project[]; onProject: (id: string) => void; logout: () => void;
}) {
  const { project, session, demo, openProject } = useWorkspace();
  const { pathname } = useLocation();
  const [menu, setMenu] = useState(false);
  const queryClient = useQueryClient();
  const [liveProject, setLiveProject] = useState<string | null>(null);
  const id = project?._id;

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();

    async function connect(projectId: string) {
      while (!controller.signal.aborted) {
        try {
          await readOverviewEvents(projectPath(projectId, '/events'), controller.signal, () => setLiveProject(projectId),
            (overview) => queryClient.setQueryData(overviewKey(projectId), overview));
        } catch {
          // A reconnect also renews an expired access token.
        }
        if (controller.signal.aborted) break;
        setLiveProject(null);
        await new Promise((resolve) => window.setTimeout(resolve, 3500));
      }
    }
    void connect(id);
    return () => controller.abort();
  }, [id, queryClient]);

  const title = pageNames[pathname] ?? (pathname.startsWith('/jobs/') ? 'Job details' : 'Workspace');
  const workspaceName = demo ? 'Demo workspace' : project?.name ?? 'Workspace';
  const live = !!id && id === liveProject;

  return <div className="shell">
    {menu && <button className="nav-overlay" aria-label="Close navigation" onClick={() => setMenu(false)} />}
    <aside className={'sidebar' + (menu ? ' sidebar-open' : '')}>
      <Link to="/" aria-label="QueueForge overview" onClick={() => setMenu(false)}><Brand /></Link>
      <div className="workspace-select">
        <span className="workspace-mark"><Command size={17} /></span>
        <div className="workspace-name"><strong>{workspaceName}</strong><small>{demo ? 'Preview project' : 'Project workspace'}</small></div>
        {session && projects.length > 0 && <><ChevronDown size={15} className="muted" />
          <select aria-label="Select project" value={project?._id} onChange={(event) => { onProject(event.target.value); setMenu(false); }}>
            {projects.map((item) => <option value={item._id} key={item._id}>{item.name}</option>)}
          </select></>}
      </div>
      <nav className="navigation" aria-label="Main navigation">
        <span className="nav-label">Workspace</span>
        {mainLinks.map(({ to, icon: Icon, text }) => <NavLink to={to} end={to === '/'} key={to} onClick={() => setMenu(false)}><Icon size={17} /><span>{text}</span></NavLink>)}
        <span className="nav-label nav-section">Developers</span>
        <a href="/docs/" target="_blank" rel="noreferrer"><BookOpen size={17} /><span>API documentation</span></a>
        <NavLink to="/settings" onClick={() => setMenu(false)}><Settings size={17} /><span>Project settings</span></NavLink>
        {session && <button className="nav-button" onClick={() => { setMenu(false); openProject(); }}><Plus size={17} /><span>New project</span></button>}
      </nav>
      <div className="sidebar-footer">
        <div className="connection"><span className={'connection-icon' + (live ? ' is-live' : '')}><Activity size={15} /></span><span>{demo ? 'Demo environment' : live ? 'Live updates connected' : 'Connecting live updates'}</span></div>
        {session ? <div className="account">
          <span className="avatar">{session.user.email.slice(0, 2).toUpperCase()}</span><span title={session.user.email}>{session.user.email}</span>
          <button onClick={logout} className="icon-button" aria-label="Sign out"><LogOut size={16} /></button>
        </div> : <Link className="account" to="/login" onClick={() => setMenu(false)}>
          <span className="avatar"><LogIn size={16} /></span><span>Sign in</span><ChevronRight size={16} />
        </Link>}
      </div>
    </aside>
    <div className="main-shell">
      <header className="topbar">
        <div className="breadcrumbs">
          <button className="icon-button mobile-toggle" aria-expanded={menu} aria-label={menu ? 'Close navigation' : 'Open navigation'} onClick={() => setMenu(!menu)}>{menu ? <X size={21} /> : <Menu size={21} />}</button>
          <span className="crumb-workspace">{workspaceName}</span><ChevronRight size={14} className="crumb-separator" /><span>{title}</span>
        </div>
        <div className="topbar-actions">
          <a className="icon-button help-link" href="/docs/" target="_blank" rel="noreferrer" aria-label="API documentation"><CircleHelp size={19} /></a>
          {demo ? <Link to="/signup" className="button button-primary top-cta"><Plus size={16} /> Create workspace</Link>
            : <span className={'top-indicator' + (live ? ' is-live' : '')}><span />{live ? 'Live' : 'Connecting'}</span>}
        </div>
      </header>
      <main className="main-content">{children}</main>
    </div>
  </div>;
}

type AuthMode = 'login' | 'signup' | 'reset-password';
const authCopy: Record<AuthMode, { title: string; text: string; button: string }> = {
  signup: { title: 'Create your workspace', text: 'Create an account to manage your own queues.', button: 'Create account' },
  login: { title: 'Welcome back', text: 'Sign in with your password and the secret key you saved at sign-up.', button: 'Sign in' },
  'reset-password': { title: 'Reset your password', text: 'Prove the account is yours with its secret key, then choose a new password.', button: 'Reset password' },
};

function AuthPage({ mode }: { mode: AuthMode }) {
  const navigate = useNavigate();
  const { session } = useWorkspace();
  const [issued, setIssued] = useState<AuthResult>();
  const copy = authCopy[mode];
  const mutation = useMutation({
    mutationFn: (input: AuthInput) => authenticate(mode, input),
    onSuccess: (result) => result.secretKey ? setIssued(result) : navigate('/'),
  });
  useEffect(() => { if (session && !issued) navigate('/', { replace: true }); }, [session, issued, navigate]);

  if (issued?.secretKey) return <SecretKeyNotice secretKey={issued.secretKey} onDone={() => { enterSession(issued); navigate('/'); }} />;

  return <main className="auth-page"><Link to="/"><Brand /></Link><section className="panel auth-card">
    <IconTile icon={mode === 'signup' ? Boxes : KeyRound} />
    <h1>{copy.title}</h1>
    <p>{copy.text}</p>
    <form className="form" onSubmit={(event) => {
      const form = dataFrom(event);
      const secretKey = String(form.get('secretKey') ?? '').trim();
      mutation.mutate({ email: String(form.get('email')), password: String(form.get('password')), ...(secretKey ? { secretKey } : {}) });
    }}>
      <label>Email address<input type="email" name="email" placeholder="you@example.com" autoComplete="email" required /></label>
      {mode !== 'signup' && <label>Secret key<input name="secretKey" placeholder="qfsk_…" autoComplete="off" spellCheck={false}
        required={mode === 'reset-password'} /></label>}
      <label>{mode === 'reset-password' ? 'New password' : 'Password'}<input type="password" name="password"
        autoComplete={mode === 'login' ? 'current-password' : 'new-password'} minLength={8} required /></label>
      <ErrorNotice error={mutation.error} />
      <button className="button button-primary" disabled={mutation.isPending}>{copy.button}</button>
    </form>
    {mode === 'login' && <div className="auth-switch"><Link to="/forgot-password">Forgot password?</Link></div>}
    <div className="auth-switch">{mode === 'login' ? 'New to QueueForge?' : 'Already have an account?'} <Link to={mode === 'login' ? '/signup' : '/login'}>{mode === 'login' ? 'Create an account' : 'Sign in'}</Link></div>
    <Link className="back-demo" to="/">View demo workspace</Link>
  </section></main>;
}

function SecretKeyNotice({ secretKey, onDone }: { secretKey: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return <main className="auth-page"><Brand /><section className="panel auth-card">
    <IconTile icon={KeyRound} />
    <h1>Save your secret key</h1>
    <p>You need this key every time you sign in and to reset a forgotten password. QueueForge shows it once and cannot recover it.</p>
    <div className="form">
      <div className="key-display"><Code2 size={17} /><code>{secretKey}</code></div>
      <div className="form-actions">
        <button className="button button-secondary" onClick={async () => {
          try { await navigator.clipboard.writeText(secretKey); setCopied(true); } catch { setCopied(false); }
        }}><Copy size={16} /> {copied ? 'Copied' : 'Copy key'}</button>
        <button className="button button-primary" onClick={onDone}>I saved it, continue</button>
      </div>
    </div>
  </section></main>;
}

function ProjectModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { session, notify } = useWorkspace();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (name: string) => api<{ project: Project; apiKey: string }>('/projects', json('POST', { name })),
    onSuccess: (created) => {
      queryClient.setQueryData<Project[]>(['projects', session?.user.id], (previous) => [...(previous ?? []), created.project]);
      onCreated(created.project._id);
    },
  });

  return <Modal title={mutation.data ? 'Save your API key' : 'New project'} onClose={onClose}
    description={mutation.data ? 'Store this key now. QueueForge displays the full key once.' : 'Create a workspace for a set of queues and jobs.'}>
    {mutation.data ? <div className="form">
      <div className="key-display"><Code2 size={17} /><code>{mutation.data.apiKey}</code></div>
      <div className="form-actions">
        <button className="button button-secondary" onClick={async () => {
          try { await navigator.clipboard.writeText(mutation.data!.apiKey); notify('API key copied'); }
          catch { notify('Select and copy the API key from the dialog'); }
        }}><Copy size={16} /> Copy key</button>
        <button className="button button-primary" onClick={onClose}>Done</button>
      </div>
    </div> : <form className="form" onSubmit={(event) => mutation.mutate(String(dataFrom(event).get('name')))}>
      <label>Project name<input name="name" minLength={2} maxLength={60} placeholder="Production jobs" required /></label>
      <ErrorNotice error={mutation.error} />
      <FormActions busy={mutation.isPending} onClose={onClose}>Create project</FormActions>
    </form>}
  </Modal>;
}
