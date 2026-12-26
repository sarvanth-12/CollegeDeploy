import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowDown, ArrowRight, Box, CircleAlert, FolderKanban, GitBranch, Github,
  GraduationCap, Layers3, Link2, LoaderCircle, LogOut, Plus, ShieldCheck, Terminal
} from 'lucide-react';
import { DeploymentDetail, JobBadge, NewDeployment, repositoryName, templateName, type JobStatus } from './deployments';
import '@fontsource-variable/inter';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import './styles.css';

type Viewer = { id: string; login: string; name: string; role: 'student' | 'faculty' };
type Session = { viewer: Viewer | null; githubEnabled: boolean; deploymentsEnabled: boolean };
type Project = { id: string; repositoryUrl: string; template: string; createdAt: string; deploymentId?: string; status?: JobStatus };
type Resource<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: T };

function useResource<T>(url: string) {
  const [attempt, setAttempt] = useState(0);
  const [resource, setResource] = useState<Resource<T>>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error('Request failed');
        const data = await response.json() as T;
        if (!controller.signal.aborted) setResource({ status: 'ready', data });
      } catch {
        if (!controller.signal.aborted) setResource({ status: 'error' });
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt, url]);

  return {
    resource,
    retry() {
      setResource({ status: 'loading' });
      setAttempt(current => current + 1);
    }
  };
}

function Wordmark() {
  return (
    <a href="/" className="wordmark" aria-label="CollegeDeploy home">
      <span className="brand-mark"><Layers3 size={21} strokeWidth={1.8} aria-hidden="true" /></span>
      CollegeDeploy
    </a>
  );
}

function Loading({ text }: { text: string }) {
  return <p className="flex items-center gap-2 text-sm text-muted" role="status">
    <LoaderCircle size={17} className="spinner" aria-hidden="true" /> {text}
  </p>;
}

function ErrorNotice({ text, retry }: { text: string; retry?: () => void }) {
  return <div className="notice" role="alert">
    <CircleAlert size={17} aria-hidden="true" className="mt-0.5 shrink-0" />
    <div>
      <p>{text}</p>
      {retry && <button className="text-button" type="button" onClick={retry}>Try again</button>}
    </div>
  </div>;
}

function Blueprint() {
  return (
    <aside className="blueprint" aria-label="How CollegeDeploy works">
      <div className="blueprint-header">
        <span><GitBranch size={16} aria-hidden="true" /> Deployment workflow</span>
        <Box size={19} strokeWidth={1.4} aria-hidden="true" />
      </div>
      <div className="blueprint-body">
        <div className="blueprint-heading">
          <h2>From repository<br />to <em>review.</em></h2>
          <p>One workspace for publishing student projects and sharing them with faculty.</p>
        </div>
        <ol className="flow">
          <li className="flow-row">
            <div className="flow-icon"><Github size={20} aria-hidden="true" /></div>
            <div><strong>GitHub repository</strong><span>Start with a public repository</span></div>
          </li>
          <li className="flow-row flow-core">
            <div className="flow-icon"><Terminal size={20} aria-hidden="true" /></div>
            <div><strong>CollegeDeploy</strong><span>Build, scan and check the app</span></div>
          </li>
          <li className="flow-row">
            <div className="flow-icon"><Link2 size={20} aria-hidden="true" /></div>
            <div><strong>Application URL</strong><span>Share the link for review</span></div>
          </li>
        </ol>
      </div>
      <div className="blueprint-footer"><ArrowDown size={15} aria-hidden="true" /> Source to application URL</div>
    </aside>
  );
}

const authMessages = new Map([
  ['cancelled', 'GitHub authorization was cancelled. You can start again below.'],
  ['expired', 'The GitHub sign-in attempt expired. Please start again.'],
  ['failed', 'GitHub sign-in failed. Please try again.']
]);

function SignIn({ session, retry }: { session: Resource<Session>; retry: () => void }) {
  const callbackError = authMessages.get(new URLSearchParams(window.location.search).get('auth') ?? '');
  return (
    <main className="sign-in">
      <section className="sign-in-panel" aria-labelledby="sign-in-title">
        <header><Wordmark /></header>
        <div className="sign-in-content">
          <p className="section-label"><span /> Campus deployment workspace</p>
          <h1 id="sign-in-title">Sign in<span>.</span></h1>
          <p className="intro">Use your GitHub account to access your student or faculty workspace.</p>
          <div className="sign-in-action">
            {callbackError && <ErrorNotice text={callbackError} />}
            {session.status === 'loading' && <Loading text="Checking your session…" />}
            {session.status === 'error' && <ErrorNotice text="We couldn’t reach CollegeDeploy." retry={retry} />}
            {session.status === 'ready' && (
              session.data.githubEnabled
                ? <a className="primary-button" href="/api/auth/github">
                    <Github size={21} aria-hidden="true" /> Continue with GitHub
                    <ArrowRight className="ml-auto" size={18} aria-hidden="true" />
                  </a>
                : <ErrorNotice text="GitHub sign-in is unavailable until an administrator configures OAuth." />
            )}
          </div>
          <p className="identity-note"><ShieldCheck size={16} aria-hidden="true" /> Your GitHub password stays with GitHub.</p>
        </div>
        <footer className="sign-in-footer"><GraduationCap size={19} aria-hidden="true" /> For students and faculty</footer>
      </section>
      <Blueprint />
    </main>
  );
}

function Projects({ canDeploy }: { canDeploy: boolean }) {
  const { resource, retry } = useResource<{ projects: Project[] }>('/api/projects');
  if (resource.status === 'loading') return <div className="workspace-card"><Loading text="Loading projects…" /></div>;
  if (resource.status === 'error') return <ErrorNotice text="Your projects couldn’t be loaded." retry={retry} />;
  if (!resource.data.projects.length) return (
    <div className="workspace-card empty-state">
      <span className="empty-icon"><FolderKanban size={23} aria-hidden="true" /></span>
      <h2>No projects yet</h2>
      <p>{canDeploy ? 'Deploy a public GitHub repository to create your first project.' : 'Your projects will appear here once you create a deployment.'}</p>
    </div>
  );

  return <div className="table-card">
    <table className="w-full text-left text-sm">
      <thead><tr><th scope="col">Repository</th><th scope="col">Template</th><th scope="col">Status</th><th scope="col">Created</th></tr></thead>
      <tbody>{resource.data.projects.map(project => <tr key={project.id}>
        <td className="font-medium">{project.deploymentId
          ? <a className="repository-link" href={`/deployments/${project.deploymentId}`}>{repositoryName(project.repositoryUrl)} <ArrowRight size={14} /></a>
          : repositoryName(project.repositoryUrl)}</td>
        <td>{templateName(project.template)}</td>
        <td>{project.status ? <JobBadge status={project.status} /> : '—'}</td>
        <td className="whitespace-nowrap">{new Date(project.createdAt).toLocaleDateString()}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

type Submission = {
  id: string; repositoryUrl: string; student: string; commitSha: string; appUrl: string;
  submittedAt: string | null;
  functionality: number | null; reliability: number | null; documentation: number | null;
};

function ReviewRow({ submission }: { submission: Submission }) {
  const [history, setHistory] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [pending, setPending] = useState(false);
  async function grade(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const scores = Object.fromEntries(Array.from(fields, ([key, value]) => [key, Number(value)]));
    setPending(true);
    try {
      const response = await fetch(`/api/reviews/${submission.id}`, {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(scores)
      });
      setFeedback(response.ok ? 'Scores saved.' : 'Scores could not be saved.');
    } catch {
      setFeedback('Scores could not be saved.');
    } finally {
      setPending(false);
    }
  }
  return <article className="surface mb-4">
    <div className="surface-heading"><div><h2>{repositoryName(submission.repositoryUrl)}</h2>
      <p>@{submission.student} · <code title={submission.commitSha}>{submission.commitSha.slice(0, 12)}</code></p></div></div>
    {submission.submittedAt ? <form onSubmit={grade} className="surface-body flex flex-wrap gap-4 items-end">
      {(['functionality', 'reliability', 'documentation'] as const).map(key => <label key={key} className="grid gap-1 capitalize text-sm">
        {key}
        <input className="border rounded px-2 py-1 w-24" name={key} type="number" min="0" max="10" step="1" required
          defaultValue={submission[key] ?? ''} />
      </label>)}
      <button className="action-button" type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save scores'}</button>
      <a className="back-link" href={submission.appUrl} target="_blank" rel="noreferrer">Open application</a>
      {feedback && <p className="text-sm" role="status">{feedback}</p>}
    </form> : <div className="surface-body">
      <p className="text-sm text-muted">Awaiting student submission</p>
      <a className="back-link" href={submission.appUrl} target="_blank" rel="noreferrer">Open application</a>
    </div>}
    <div className="surface-body pt-0">
      <button type="button" className="text-button" aria-expanded={history} onClick={() => setHistory(value => !value)}>
        {history ? 'Hide contribution history' : 'View contribution history'}
      </button>
      {history && <ContributionHistory id={submission.id} />}
    </div>
  </article>;
}

function ContributionHistory({ id }: { id: string }) {
  const { resource, retry } = useResource<{ commits: { sha: string; author: string; date: string | null; subject: string }[] }>(
    `/api/reviews/${id}/contributions`
  );
  if (resource.status === 'loading') return <Loading text="Loading commit history…" />;
  if (resource.status === 'error') return <ErrorNotice text="Commit history could not be loaded." retry={retry} />;
  return <ul className="requirement-list">{resource.data.commits.map(commit => <li key={commit.sha}>
    <code>{commit.sha.slice(0, 8)}</code>
    <span>{commit.subject} · {commit.author}{commit.date && <> · {new Date(commit.date).toLocaleDateString()}</>}</span>
  </li>)}</ul>;
}

function Submissions() {
  const { resource, retry } = useResource<{ submissions: Submission[]; deadline: string | null }>('/api/reviews');
  if (resource.status === 'loading') return <Loading text="Loading submissions…" />;
  if (resource.status === 'error') return <ErrorNotice text="Submissions could not be loaded." retry={retry} />;
  const { deadline, submissions } = resource.data;
  return <>
    {deadline && <p className="mb-4 text-sm">Submission deadline {new Date(deadline).toLocaleString()}</p>}
    <a className="action-button mb-4" href="/api/reviews.csv">Download CSV</a>
    {submissions.length === 0 && <div className="workspace-card empty-state"><h2>No healthy deployments yet</h2></div>}
    {submissions.map(submission => <ReviewRow key={submission.id} submission={submission} />)}
  </>;
}

function FacultyReview() {
  const { resource, retry } = useResource<{ available: boolean }>('/api/faculty');
  if (resource.status === 'loading') return <div className="workspace-card"><Loading text="Checking faculty access…" /></div>;
  if (resource.status === 'error') return <ErrorNotice text="Faculty Review couldn’t be loaded." retry={retry} />;
  return <div className="workspace-card empty-state">
    <span className="empty-icon"><GraduationCap size={23} aria-hidden="true" /></span>
    <h2>Faculty access confirmed</h2>
    <p>Review submissions and grading will be available in Phase 6.</p>
  </div>;
}

function Workspace({ viewer, deploymentsEnabled }: { viewer: Viewer; deploymentsEnabled: boolean }) {
  const [logout, setLogout] = useState<'idle' | 'pending' | 'error'>('idle');
  const faculty = viewer.role === 'faculty';
  const path = window.location.pathname;
  const isReview = path === '/faculty' || (path === '/' && faculty);
  const isNew = path === '/deployments/new';
  const id = !isNew ? /^\/deployments\/([^/]+)$/.exec(path)?.[1] : undefined;
  const canDeploy = deploymentsEnabled && !faculty;

  async function signOut() {
    setLogout('pending');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error('Sign-out failed');
      window.location.replace('/');
    } catch {
      setLogout('error');
    }
  }

  return <div className="workspace">
    <aside className="sidebar">
      <Wordmark />
      <nav aria-label="Workspace">
        <a href="/projects" aria-current={!isReview && !isNew ? 'page' : undefined}>
          <FolderKanban size={18} aria-hidden="true" /> My Projects
        </a>
        {canDeploy && <a href="/deployments/new" aria-current={isNew ? 'page' : undefined}>
          <Plus size={18} aria-hidden="true" /> New Deployment
        </a>}
        {faculty && <a href="/faculty" aria-current={isReview ? 'page' : undefined}>
          <GraduationCap size={19} aria-hidden="true" /> Faculty Review
        </a>}
      </nav>
      <div className="account">
        <div className="account-person">
          <span className="avatar" aria-hidden="true">{viewer.login.slice(0, 2).toUpperCase()}</span>
          <div className="min-w-0"><strong title={viewer.name}>{viewer.name}</strong><span>@{viewer.login}</span></div>
        </div>
        <button type="button" title="Sign out" className="sign-out" onClick={signOut} disabled={logout === 'pending'}
          aria-label={logout === 'pending' ? 'Signing out' : 'Sign out'}>
          {logout === 'pending' ? <LoaderCircle size={18} className="spinner" aria-hidden="true" /> : <LogOut size={18} aria-hidden="true" />}
        </button>
      </div>
    </aside>
    <main className="workspace-main">
      <header className="workspace-header"><span>Workspace</span><span>{viewer.role}</span></header>
      <div className="workspace-content">
        {logout === 'error' && <ErrorNotice text="You couldn’t be signed out." retry={signOut} />}
        {(isNew || id) ? (
          isNew
            ? canDeploy ? <NewDeployment /> : <ErrorNotice text="New deployments require the deployment service and a student account." />
            : deploymentsEnabled && id ? <DeploymentDetail id={id} /> : <ErrorNotice text="Deployment details are unavailable." />
        ) : <>
          <div className="workspace-title detail-heading">
            <div>
              <h1>{isReview ? 'Faculty Review' : 'My Projects'}</h1>
              <p>{isReview ? 'Review and assess student deployments.' : 'Track the repositories and deployments in your workspace.'}</p>
            </div>
            {!isReview && canDeploy && <a className="action-button" href="/deployments/new"><Plus size={17} /> New deployment</a>}
          </div>
          {isReview
            ? faculty ? deploymentsEnabled ? <Submissions /> : <FacultyReview /> : <ErrorNotice text="This workspace requires a faculty account." />
            : <Projects canDeploy={canDeploy} />}
        </>}
      </div>
    </main>
  </div>;
}

function App() {
  const { resource, retry } = useResource<Session>('/api/session');
  return resource.status === 'ready' && resource.data.viewer
    ? <Workspace viewer={resource.data.viewer} deploymentsEnabled={resource.data.deploymentsEnabled} />
    : <SignIn session={resource} retry={retry} />;
}

createRoot(document.getElementById('root')!).render(<App />);
