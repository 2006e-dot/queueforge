import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Box, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, FlaskConical, Layers3, Plus, RotateCcw, Search, Square, Trash2 } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { jobStatuses, type Job, type JobLog, type JobStatus } from '@queueforge/shared';
import { api } from './api';
import { demoJobDetail, demoJobs } from './demo';
import { InvestigationModal } from './investigation';
import { EnqueueModal } from './management';
import { Empty, ErrorNotice, FormActions, JobTable, Loading, Modal, PageHeading, Status, dateTime, statusLabel } from './ui';
import { overviewKey, projectPath, useOverview, useWorkspace } from './workspace';

interface JobPage { jobs: Job[]; nextCursor: string | null }
interface JobDetail { job: Job; logs: JobLog[] }

export function JobsPage({ deadOnly = false }: { deadOnly?: boolean }) {
  const { project, demo } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const [enqueue, setEnqueue] = useState(false);
  const [investigatorProject, setInvestigatorProject] = useState('');
  const search = params.get('search') ?? '';
  const queueId = params.get('queueId') ?? '';
  const status = deadOnly ? 'dead' : params.get('status') ?? '';
  const [debouncedSearch, setDebouncedSearch] = useState(search);
  const [page, setPage] = useState<{ filter: string; cursors: string[] }>({ filter: '', cursors: [] });
  const filter = JSON.stringify([project?._id, queueId, status, debouncedSearch]);
  const cursors = filter === page.filter ? page.cursors : [];
  const cursor = cursors.at(-1);
  const overview = useOverview();
  const queues = overview.data?.queues ?? [];

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 240);
    return () => window.clearTimeout(timer);
  }, [search]);

  function changeFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  }

  const results = useQuery({
    queryKey: ['jobs', filter, cursor],
    enabled: demo || !!project,
    refetchInterval: demo ? false : 5000,
    queryFn: () => {
      if (demo) {
        const term = debouncedSearch.toLowerCase();
        const matches = demoJobs.filter((job) => (!status || status === job.status) && (!queueId || queueId === job.queueId)
          && (!term || [job._id, job.queueName, job.type].some((value) => value?.toLowerCase().includes(term))));
        return { jobs: matches, nextCursor: null } as JobPage;
      }
      const query = new URLSearchParams();
      if (queueId) query.set('queueId', queueId);
      if (status) query.set('status', status);
      if (debouncedSearch) query.set('search', debouncedSearch);
      if (cursor) query.set('cursor', cursor);
      return api<JobPage>(projectPath(project!._id, '/jobs?' + query.toString()));
    },
  });

  return <>
    <PageHeading title={deadOnly ? 'Dead letter' : 'Jobs'}
      description={deadOnly ? 'Inspect jobs that have exhausted their attempts and requeue them when ready.' : 'Find, inspect, and manage background jobs.'}
      actions={deadOnly ? (!demo && project && <button className="button button-primary" onClick={() => setInvestigatorProject(project._id)}><FlaskConical size={17} /> Investigate</button>) : (demo ? <Link className="button button-primary" to="/signup"><Plus size={17} /> Enqueue job</Link>
        : <button className="button button-primary" onClick={() => setEnqueue(true)} disabled={!queues.length}><Plus size={17} /> Enqueue job</button>)} />
    <section className="panel">
      <div className="filters">
        <label className="search-control"><Search size={17} /><span className="sr-only">Search jobs</span>
          <input type="search" value={search} onChange={(event) => changeFilter('search', event.target.value)} maxLength={100}
            placeholder="Search jobs, queues, or job IDs" /></label>
        <label className="select-control"><Layers3 size={15} /><span className="sr-only">Filter by queue</span>
          <select value={queueId} onChange={(event) => changeFilter('queueId', event.target.value)}>
            <option value="">All queues</option>{queues.map((queue) => <option key={queue._id} value={queue._id}>{queue.name}</option>)}
          </select><ChevronDown size={15} /></label>
        {!deadOnly && <label className="select-control"><span className="sr-only">Filter by status</span>
          <select value={status} onChange={(event) => changeFilter('status', event.target.value)}>
            <option value="">All statuses</option>{jobStatuses.map((value) => <option value={value} key={value}>{statusLabel(value)}</option>)}
          </select><ChevronDown size={15} /></label>}
      </div>
      <ErrorNotice error={results.error} />
      {results.isPending ? <Loading /> : results.data && <JobTable jobs={results.data.jobs} emptyText="Try a different search or filter." />}
      <div className="pagination"><span>Page {cursors.length + 1}</span><div>
        <button className="button button-secondary button-small" disabled={!cursors.length}
          onClick={() => setPage({ filter, cursors: cursors.slice(0, -1) })}><ChevronLeft size={16} /> Previous</button>
        <button className="button button-secondary button-small" disabled={!results.data?.nextCursor}
          onClick={() => setPage({ filter, cursors: [...cursors, results.data!.nextCursor!] })}>Next <ChevronRight size={16} /></button>
      </div></div>
    </section>
    {project && investigatorProject === project._id && <InvestigationModal key={project._id} projectId={project._id}
      jobs={results.data?.jobs ?? []} onClose={() => setInvestigatorProject('')} />}
    {enqueue && <EnqueueModal queues={queues} defaultQueue={queueId} onClose={() => setEnqueue(false)} />}
  </>;
}

type JobAction = 'cancel' | 'retry' | 'requeue' | 'delete';

function actionsFor(status: JobStatus): JobAction[] {
  if (status === 'active') return [];
  if (status === 'dead') return ['requeue', 'delete'];
  if (status === 'failed') return ['retry', 'cancel', 'delete'];
  if (status === 'cancelled') return ['retry', 'delete'];
  return status === 'queued' || status === 'scheduled' ? ['cancel', 'delete'] : ['delete'];
}

const actionText = {
  cancel: { label: 'Cancel job', icon: Square, success: 'Job cancelled' },
  retry: { label: 'Retry job', icon: RotateCcw, success: 'Job queued for retry' },
  requeue: { label: 'Requeue job', icon: RotateCcw, success: 'Job moved to the queue' },
  delete: { label: 'Delete job', icon: Trash2, success: 'Job deleted' },
};

export function JobDetailPage() {
  const { project, demo, notify } = useWorkspace();
  const { jobId } = useParams();
  const { hash } = useLocation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<JobAction | null>(null);
  const queryKey = ['job', project?._id, jobId];
  const path = projectPath(project?._id ?? '', '/jobs/' + jobId);
  const detail = useQuery({
    queryKey,
    queryFn: () => demo ? demoJobDetail(jobId!) : api<JobDetail>(path),
    refetchInterval: demo ? false : 2500,
  });
  const mutation = useMutation({
    mutationFn: (action: JobAction) => action === 'delete' ? api<void>(path, { method: 'DELETE' })
      : api<void>(path + '/' + action, { method: 'POST' }),
    onSuccess: (_, action) => {
      void queryClient.invalidateQueries({ queryKey: overviewKey(project?._id) });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      notify(actionText[action].success);
      setConfirm(null);
      if (action === 'delete') navigate('/jobs');
      else void queryClient.invalidateQueries({ queryKey });
    },
  });

  const loadedJob = detail.data?.job._id;
  useEffect(() => {
    if (loadedJob && hash.startsWith('#log-')) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'center' });
  }, [hash, loadedJob]);

  if (detail.isPending) return <Loading />;
  if (!detail.data) return <Empty title="Job unavailable" icon={CircleAlert}
    action={<Link to="/jobs" className="button button-secondary">Back to jobs</Link>}>{detail.error?.message}</Empty>;
  const { job, logs } = detail.data;
  const attempts = [...new Set(logs.map((log) => log.attempt))];

  return <>
    <Link to="/jobs" className="back-link">All jobs</Link>
    <PageHeading title={job.type} description={'Job ' + job._id}
      actions={demo ? <Status status={job.status} /> : <><Status status={job.status} />{actionsFor(job.status).map((action) => {
        const { icon: Icon, label } = actionText[action];
        return <button className={'button ' + (action === 'delete' ? 'button-danger' : 'button-secondary')}
          key={action} onClick={() => { mutation.reset(); setConfirm(action); }}><Icon size={16} /> {label}</button>;
      })}</>} />
    <div className="detail-grid">
      <section className="panel"><header className="panel-heading"><div><h2>Job metadata</h2></div></header>
        <dl className="metadata">
          <div><dt>Queue</dt><dd>{job.queueName}</dd></div><div><dt>Priority</dt><dd>{job.priority}</dd></div>
          <div><dt>Attempts</dt><dd>{job.attempts} / {job.attemptLimit ?? job.maxAttempts}</dd></div>
          <div><dt>Created</dt><dd>{dateTime(job.createdAt)}</dd></div><div><dt>Run at</dt><dd>{dateTime(job.runAt)}</dd></div>
          <div><dt>Finished</dt><dd>{dateTime(job.finishedAt)}</dd></div>
          {job.lockedBy && <div><dt>Worker</dt><dd>{job.lockedBy}</dd></div>}
          {job.lockExpiresAt && <div><dt>Lease ends</dt><dd>{dateTime(job.lockExpiresAt)}</dd></div>}
          {job.idempotencyKey && <div><dt>Idempotency key</dt><dd>{job.idempotencyKey}</dd></div>}
        </dl>
      </section>
      <section className="panel"><header className="panel-heading"><div><h2>Payload</h2></div><Box size={18} className="muted" /></header>
        <pre className="code-block">{JSON.stringify(job.payload, null, 2)}</pre>
        {job.result !== undefined && <><header className="panel-heading subsection"><div><h2>Result</h2></div></header>
          <pre className="code-block">{JSON.stringify(job.result, null, 2)}</pre></>}
      </section>
    </div>
    {job.lastError && <section className="panel detail-panel"><header className="panel-heading"><div><h2>Last error</h2><p>{job.lastError.message}</p></div></header>
      {job.lastError.stack && <pre className="code-block error-code">{job.lastError.stack}</pre>}</section>}
    <section className="panel detail-panel"><header className="panel-heading"><div><h2>Attempts and logs</h2><p>Worker and operator events for this job</p></div></header>
      {attempts.length ? <div className="timeline">{attempts.map((attempt) => <div className="timeline-attempt" key={attempt}>
        <h3>{attempt ? 'Attempt ' + attempt : 'Before processing'}</h3>
        {logs.filter((log) => log.attempt === attempt).map((log) => <div className="log-entry" id={'log-' + log._id} key={log._id}>
          <span className={'log-level log-' + log.level}>{log.level}</span><span>{log.message}</span><time>{dateTime(log.ts)}</time>
        </div>)}
      </div>)}</div> : <Empty title="No events yet">Logs will appear when a worker claims the job.</Empty>}
    </section>
    {confirm && <Modal title={actionText[confirm].label} description={confirm === 'delete'
      ? 'This permanently removes the job and its logs.' : 'Apply this action to job ' + job._id.slice(-8) + '?'} onClose={() => setConfirm(null)}>
      <form className="form" onSubmit={(event) => { event.preventDefault(); mutation.mutate(confirm); }}>
        <ErrorNotice error={mutation.error} />
        <FormActions busy={mutation.isPending} onClose={() => setConfirm(null)}>{actionText[confirm].label}</FormActions>
      </form>
    </Modal>}
  </>;
}
