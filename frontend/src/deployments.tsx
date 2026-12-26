import { useEffect, useState, type FormEvent } from 'react';
import { ArrowDownRight, ArrowLeft, ArrowRight, ArrowUpRight, Box, Check, CircleAlert, CircleDashed,
  Database, GitBranch, GitCommitHorizontal, Github, LoaderCircle, Server, Terminal, X } from 'lucide-react';

export type JobStatus = 'queued' | 'running' | 'ready' | 'failed' | 'expired';
type Stage = 'source' | 'secret_scan' | 'build' | 'image_scan' | 'provision' | 'deploy' | 'health';
type Deployment = {
  id: string;
  status: JobStatus;
  stage: Stage | null;
  repositoryUrl: string;
  template: string;
  commitSha: string | null;
  appUrl: string | null;
  failure: string | null;
  createdAt: string;
  events: { stage: Stage; message: string; at: string; readiness?: {
    score: number; checks: { label: string; passed: boolean; fix: string }[];
  } | null }[];
};

const statusText: Record<JobStatus, string> = {
  queued: 'Queued', running: 'Deploying', ready: 'Ready', failed: 'Failed', expired: 'Expired'
};
const stages = [
  { key: 'source', label: 'Validate source', detail: 'Pin the commit and check the Maven project' },
  { key: 'secret_scan', label: 'Scan source', detail: 'Check the repository for secrets' },
  { key: 'build', label: 'Build image', detail: 'Package the application for the selected runtime' },
  { key: 'image_scan', label: 'Scan image', detail: 'Check the runtime image with Trivy' },
  { key: 'provision', label: 'Provision services', detail: 'Create the project network and any template database' },
  { key: 'deploy', label: 'Start application', detail: 'Launch the application container' },
  { key: 'health', label: 'Check health', detail: 'Verify the health endpoint and application route' }
] as const;

export function JobBadge({ status }: { status: JobStatus }) {
  return <span className={`job-badge job-${status}`}><span />{statusText[status]}</span>;
}

export function repositoryName(url: string) {
  return url.replace(/^https:\/\/github\.com\//i, '');
}

const templateOptions = {
  'spring-postgres': { name: 'Spring Boot + PostgreSQL', requirements: ['Root pom.xml', 'Executable Spring Boot JAR', 'Dependencies available on Maven Central', 'Actuator at /actuator/health'], detail: 'Java 21 · Maven · PostgreSQL' },
  'node-postgres': { name: 'Node.js + PostgreSQL', requirements: ['Root server.js', 'Listen on 0.0.0.0:8080', 'Use Node built-ins or the included pg driver', 'GET /health returns {"status":"UP"}'], detail: 'Node.js 24 · pg · PostgreSQL' },
  fastapi: { name: 'Python FastAPI', requirements: ['Root main.py exporting app', 'Use the included FastAPI and Uvicorn packages', 'GET /health returns {"status":"UP"}'], detail: 'Python 3.13 · FastAPI · Uvicorn' }
};
type Template = keyof typeof templateOptions;
export function templateName(key: string) {
  return Object.hasOwn(templateOptions, key) ? templateOptions[key as Template].name : key;
}

export function NewDeployment() {
  const [repository, setRepository] = useState(() => new URLSearchParams(window.location.search).get('repository') ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [template, setTemplate] = useState<Template>('spring-postgres');
  const selected = templateOptions[template];

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError('');
    try {
      const response = await fetch('/api/deployments', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repositoryUrl: repository, template })
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error ?? 'The deployment could not be started.');
        return;
      }
      window.location.assign(`/deployments/${encodeURIComponent(result.id)}`);
    } catch {
      setError('Couldn’t reach CollegeDeploy. Check your connection and try again.');
    } finally {
      setPending(false);
    }
  }

  return <>
    <a className="back-link" href="/projects"><ArrowLeft size={15} /> My Projects</a>
    <div className="workspace-title">
      <h1>New deployment</h1>
      <p>Connect a public GitHub repository and choose a deployment template.</p>
    </div>
    <div className="deployment-grid">
      <form className="surface" onSubmit={submit}>
        <div className="surface-heading"><Github size={19} /><div><h2>Repository</h2><p>CollegeDeploy builds the latest commit on the default branch.</p></div></div>
        <div className="surface-body">
          <label className="field-label" htmlFor="repository-url">GitHub repository URL</label>
          <div className="repo-field"><GitBranch size={17} aria-hidden="true" /><input id="repository-url" name="repository"
            type="url" maxLength={200} placeholder="https://github.com/owner/repository" value={repository}
            onChange={event => setRepository(event.target.value)} autoComplete="off" autoCapitalize="off"
            spellCheck={false} required /></div>
        </div>
        <div className="surface-body template-section">
          <label className="field-label" htmlFor="deployment-template">Deployment template</label>
          <select className="border rounded p-2 w-full mb-3" id="deployment-template" value={template}
            onChange={event => setTemplate(event.target.value as Template)}>
            {Object.entries(templateOptions).map(([key, option]) => <option key={key} value={key}>{option.name}</option>)}
          </select>
          <div className="template-option">
            <span className="feature-icon"><Box size={20} aria-hidden="true" /></span>
            <div><strong>{selected.name}</strong><p>{selected.detail}</p></div>
            <span className="selection-check" aria-label="Selected"><Check size={14} /></span>
          </div>
        </div>
        <div className="surface-footer">
          {error && <p className="form-error" role="alert"><CircleAlert size={16} />{error}</p>}
          <button className="action-button" type="submit" disabled={pending}>
            {pending ? <LoaderCircle size={17} className="spinner" /> : <ArrowRight size={17} />}
            {pending ? 'Submitting…' : 'Deploy repository'}
          </button>
        </div>
      </form>
      <aside className="surface requirements" aria-labelledby="requirements-title">
        <div className="surface-heading">
          <Server size={19} /><div><h2 id="requirements-title">Build requirements</h2><p>Prepare your repository for this template.</p></div>
        </div>
        <ul className="requirement-list">
          {selected.requirements.map(requirement => <li key={requirement}><Check size={16} /><span>{requirement}</span></li>)}
        </ul>
        {template !== 'fastapi' && <div className="requirement-note"><Database size={17} />
          <p>CollegeDeploy provides an isolated PostgreSQL database and connection settings.</p></div>}
      </aside>
    </div>
  </>;
}

type DeploymentResult = { deployment?: Deployment; error?: string };

function useDeployment(id: string) {
  const [result, setResult] = useState<DeploymentResult>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let events: EventSource | undefined;
    async function refresh() {
      try {
        const response = await fetch(`/api/deployments/${encodeURIComponent(id)}`, { signal: controller.signal });
        if (response.status === 404) {
          setResult({ error: 'Deployment not found.' });
          return;
        }
        if (!response.ok) throw new Error('Request failed');
        const { deployment } = await response.json() as { deployment: Deployment };
        if (controller.signal.aborted) return;
        setResult({ deployment });
        if (deployment.status === 'queued' || deployment.status === 'running') {
          events = new EventSource(`/api/deployments/${encodeURIComponent(id)}/events`);
          events.onmessage = (event) => {
            const snapshot = JSON.parse(event.data) as { deployment: Deployment };
            setResult(snapshot);
            if (!['queued', 'running'].includes(snapshot.deployment.status)) events?.close();
          };
          events.onerror = () => {
            events?.close();
            if (!controller.signal.aborted) setResult(previous => ({
              ...previous, error: 'The live connection closed. Try again to reconnect.'
            }));
          };
        }
      } catch {
        if (!controller.signal.aborted) setResult(previous => ({
          ...previous, error: 'Couldn’t refresh deployment status.'
        }));
      }
    }
    void refresh();
    return () => {
      controller.abort();
      events?.close();
    };
  }, [id, attempt]);
  return { ...result, retry: () => setAttempt(value => value + 1) };
}

function DeploymentStages({ deployment }: { deployment: Deployment }) {
  const active = stages.findIndex(stage => stage.key === deployment.stage);
  return <section className="surface" aria-labelledby="pipeline-heading">
    <div className="surface-heading"><GitBranch size={19} /><div><h2 id="pipeline-heading">Deployment pipeline</h2></div></div>
    <ol className="stage-list">
      {stages.map((stage, index) => {
        const state = deployment.status === 'ready' || deployment.status === 'expired' || index < active ? 'Passed'
          : index !== active || deployment.status === 'queued' ? 'Pending'
          : deployment.status === 'failed' ? 'Failed' : 'Running';
        const Icon = state === 'Passed' ? Check : state === 'Failed' ? X : state === 'Running' ? LoaderCircle : CircleDashed;
        return <li key={stage.key} className={`stage-row stage-${state.toLowerCase()}`}>
          <span className="stage-icon"><Icon size={15} aria-hidden="true" className={state === 'Running' ? 'spinner' : undefined} /></span>
          <div><strong>{stage.label}</strong><p>{stage.detail}</p></div>
          <span className="stage-state">{state}</span>
        </li>;
      })}
    </ol>
  </section>;
}

function FailureDoctor({ id }: { id: string }) {
  const [pending, setPending] = useState(false);
  const [diagnosis, setDiagnosis] = useState('');
  const [error, setError] = useState('');
  const [repair, setRepair] = useState<{ pending?: boolean; url?: string; error?: string }>({});
  async function proposeRepair() {
    setRepair({ pending: true });
    try {
      const response = await fetch(`/api/deployments/${encodeURIComponent(id)}/repair-pr`, { method: 'POST' });
      const result = await response.json();
      if (response.ok && typeof result.url === 'string' && result.url.startsWith('https://github.com/')) {
        setRepair({ url: result.url });
      } else {
        setRepair({ error: result.error ?? 'Draft pull request unavailable.' });
      }
    } catch {
      setRepair({ error: 'Draft pull request unavailable.' });
    }
  }
  async function diagnose() {
    setPending(true);
    setError('');
    try {
      const response = await fetch(`/api/deployments/${encodeURIComponent(id)}/diagnosis`, { method: 'POST' });
      const result = await response.json();
      if (response.ok) setDiagnosis(result.explanation);
      else setError(result.error ?? 'Diagnosis unavailable.');
    } catch {
      setError('Diagnosis unavailable.');
    } finally {
      setPending(false);
    }
  }
  return <section className="surface mb-4" aria-label="Failure Doctor">
    <div className="surface-heading"><CircleAlert size={19} /><div><h2>Failure Doctor</h2>
      <p>Get possible causes and fixes for the failed stage.</p></div></div>
    <div className="surface-body">
      <button type="button" className="action-button" onClick={diagnose} disabled={pending || Boolean(diagnosis)}>
        {pending ? 'Checking…' : 'Explain failure'}
      </button>
      {error && <p className="form-error mt-3" role="alert">{error}</p>}
      {diagnosis && <p className="mt-3 whitespace-pre-wrap text-sm" role="status">{diagnosis}</p>}
      <div className="mt-3">
        {repair.url ? <a className="back-link" href={repair.url} target="_blank" rel="noreferrer">Open draft pull request</a>
          : <button type="button" className="text-button" disabled={repair.pending} onClick={proposeRepair}>
              {repair.pending ? 'Checking repository…' : 'Create draft repair PR if available'}
            </button>}
        {repair.error && <p className="form-error" role="alert">{repair.error}</p>}
      </div>
    </div>
  </section>;
}

function SubmitForReview({ id }: { id: string }) {
  const [state, setState] = useState({ pending: false, message: '' });
  async function submit() {
    setState({ pending: true, message: '' });
    try {
      const response = await fetch(`/api/reviews/${encodeURIComponent(id)}/submit`, { method: 'POST' });
      const result = await response.json();
      setState({ pending: false, message: response.ok ? 'Submitted for faculty review.' : result.error });
    } catch {
      setState({ pending: false, message: 'Submission could not be saved.' });
    }
  }
  return <div className="mb-4">
    <button type="button" className="action-button" onClick={submit}
      disabled={state.pending || state.message === 'Submitted for faculty review.'}>Submit for review</button>
    {state.message && <p className="mt-2 text-sm" role="status">{state.message}</p>}
  </div>;
}

export function DeploymentDetail({ id }: { id: string }) {
  const { deployment, error, retry } = useDeployment(id);
  const readiness = deployment?.events.find(event => event.readiness)?.readiness;
  return <>
    <a className="back-link" href="/projects"><ArrowLeft size={15} /> My Projects</a>
    <div className="workspace-title detail-heading">
      <div>
        <h1>{deployment ? repositoryName(deployment.repositoryUrl) : 'Deployment'}</h1>
        <div className="detail-meta">
          {deployment && <><JobBadge status={deployment.status} /><span>{templateName(deployment.template)}</span></>}
          {deployment?.commitSha && <code title={deployment.commitSha}>
            <GitCommitHorizontal size={17} />{deployment.commitSha.slice(0, 10)}
          </code>}
        </div>
      </div>
      {deployment?.appUrl && <a className="action-button" href={deployment.appUrl} target="_blank" rel="noreferrer">
        Open application <ArrowUpRight size={17} />
      </a>}
    </div>
    {error && <div role="alert" className="notice detail-notice"><CircleAlert size={17} /><div>{error}
      <button type="button" className="text-button ml-2" onClick={retry}>Try again</button></div></div>}
    {!deployment && !error && <p className="loading-line" role="status"><LoaderCircle size={17} className="spinner" /> Loading deployment…</p>}
    {deployment?.status === 'ready' && <SubmitForReview id={id} />}
    {deployment?.failure && <div className="notice detail-notice" role="alert">
      <CircleAlert size={18} /><div><strong>Deployment failed</strong><p>{deployment.failure}</p>
        <a className="text-button" href={`/deployments/new?repository=${encodeURIComponent(deployment.repositoryUrl)}`}>Start a new attempt</a>
      </div>
    </div>}
    {deployment?.status === 'failed' && <FailureDoctor id={id} />}
    {readiness && <section className="surface mb-4" aria-label="Repository readiness">
      <div className="surface-heading"><Check size={19} /><div><h2>Readiness score {readiness.score}/100</h2>
        <p>{deployment?.template === 'spring-postgres' ? 'Based on the root Maven manifest. Inherited dependencies and plugins may be missed.' : 'Checks that the selected template can find its root entry point.'}</p></div></div>
      <ul className="requirement-list">{readiness.checks.map(check => <li key={check.label}>
        {check.passed ? <Check size={16} /> : <CircleAlert size={16} />}
        <span><strong>{check.label}</strong>{!check.passed && <> · {check.fix}</>}</span>
      </li>)}</ul>
    </section>}
    {deployment && <div className="deployment-grid detail-grid">
      <DeploymentStages deployment={deployment} />
      <section className="event-panel" aria-labelledby="events-heading">
        <div className="event-heading"><Terminal size={17} /><h2 id="events-heading">Deployment events</h2></div>
        <ol className="event-list" aria-live="polite">
          {deployment.events.length ? deployment.events.map((event, index) =>
            <li key={index}><time dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time><span>{event.message}</span></li>)
            : <li><ArrowDownRight size={15} /><span>Waiting for the deployment worker.</span></li>}
        </ol>
      </section>
    </div>}
  </>;
}
