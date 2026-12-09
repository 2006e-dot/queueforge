import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Job, JobStatus } from '@queueforge/shared';
import { api, ApiError, json } from './api';
import { ErrorNotice, Loading, Modal, dataFrom, statusLabel } from './ui';
import { overviewKey, projectPath } from './workspace';

interface Investigation {
  id: string;
  jobId: string;
  summary: { diagnosis: string; recommendation: string; source: 'groq' | 'local' };
  evidence: {
    tool: string; title: string; facts: string[];
    refs: { jobId: string; logId?: string; attempt?: number }[];
  }[];
  outcome?: 'replayed' | 'declined' | 'blocked';
  replayStatus?: JobStatus | 'removed' | 'superseded';
}

const terminal = new Set(['dead', 'completed', 'cancelled', 'removed', 'superseded']);

export function InvestigationModal({ projectId, jobs, onClose }: { projectId: string; jobs: Job[]; onClose: () => void }) {
  const storageKey = 'queueforge-investigation-' + projectId;
  const [id, setId] = useState(() => sessionStorage.getItem(storageKey) ?? '');
  const path = projectPath(projectId, '/investigations');
  const queryClient = useQueryClient();
  const key = ['investigation', projectId, id];

  const investigation = useQuery({
    queryKey: key,
    enabled: !!id,
    retry: false,
    queryFn: () => api<Investigation>(path + '/' + id),
    refetchInterval: (query) => {
      const value = query.state.data;
      return value?.outcome === 'replayed' && !terminal.has(value.replayStatus ?? '') ? 2000 : false;
    },
  });

  const start = useMutation({
    mutationFn: (input: { jobId: string; question: string }) => api<Investigation>(path, json('POST', input)),
    onSuccess: (result) => {
      sessionStorage.setItem(storageKey, result.id);
      queryClient.setQueryData(['investigation', projectId, result.id], result);
      setId(result.id);
    },
  });

  const decide = useMutation({
    mutationFn: (approved: boolean) => api<Investigation>(path + '/' + id + '/decision', json('POST', { approved })),
    onSuccess: (result) => {
      queryClient.setQueryData(key, result);
      void queryClient.invalidateQueries({ queryKey: overviewKey(projectId) });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['job', projectId, result.jobId] });
    },
  });

  function reset() {
    decide.reset();
    start.reset();
    sessionStorage.removeItem(storageKey);
    setId('');
  }

  const result = investigation.data;
  const expired = investigation.error instanceof ApiError && investigation.error.status === 404;
  const replayStatus = result?.replayStatus;
  const queuePaused = result?.evidence.some((item) => item.tool === 'queue' && item.facts.includes('The queue is paused.'));
  const outcomeText = result?.outcome === 'blocked'
    ? 'Replay was blocked. Check the job status and confirm the queue is resumed, then start a new investigation.'
    : result?.outcome === 'declined'
      ? 'Replay declined.'
      : replayStatus === 'superseded'
        ? 'A newer attempt ran. Open the job to inspect the replay in its timeline.'
        : replayStatus === 'removed'
          ? 'The job was removed.'
          : replayStatus
            ? 'Replay status · ' + statusLabel(replayStatus)
            : 'Replay approved. Waiting for the worker.';

  return <Modal title="Queue Operations Agent" description="Investigate one dead-letter job and review the evidence before a replay." onClose={onClose}>
    {id && !result && investigation.isPending && <Loading />}
    {id && !result && investigation.isError && <>
      <ErrorNotice error={investigation.error} />
      <button className="button button-secondary" onClick={expired ? reset : () => void investigation.refetch()}>
        {expired ? 'New investigation' : 'Try again'}
      </button>
    </>}
    {!id && <form className="form" onSubmit={(event) => {
      const fields = dataFrom(event);
      start.mutate({ jobId: String(fields.get('jobId')), question: String(fields.get('question')) });
    }}>
      {jobs.length ? <>
        <label>Dead-letter job<select name="jobId" required>
          {jobs.map((job) => <option value={job._id} key={job._id}>{job.type} · {job.queueName} · #{job._id.slice(-8)}</option>)}
        </select></label>
        <label>What should the agent investigate?<textarea name="question" rows={3} required maxLength={400}
          defaultValue="Why did this job fail, and should I replay it?" /></label>
        <p className="investigation-note">If Groq is configured, the agent shares your question and sanitized job facts. Keep secrets out of your question.</p>
        <ErrorNotice error={start.error} />
        <button className="button button-primary" disabled={start.isPending}>
          {start.isPending ? <LoaderCircle className="spin" size={16} /> : <FlaskConical size={16} />}
          {start.isPending ? 'Investigating…' : 'Investigate'}
        </button>
      </> : <p className="investigation-note">There are no dead-letter jobs in this view. Try another queue or clear your filters.</p>}
    </form>}
    {result?.summary && <div className="investigation-results">
      <section>
        <span className="investigation-note">{result.summary.source === 'groq' ? 'Groq diagnosis' : 'Local evidence summary'}</span>
        <h3>Diagnosis</h3><p>{result.summary.diagnosis}</p>
      </section>
      <section><h3>Suggested next step</h3><p>{result.summary.recommendation}</p></section>
      <section><h3>Evidence</h3>
        {result.evidence.map((item) => <details className="advanced" key={item.tool}>
          <summary>{item.title}</summary>
          <ul>{item.facts.map((fact, index) => <li key={index}>{fact}</li>)}</ul>
          <div className="evidence-links">{item.refs.map((ref) =>
            <Link key={ref.logId ?? ref.jobId} onClick={onClose} to={'/jobs/' + ref.jobId + (ref.logId ? '#log-' + ref.logId : '')}>
              {ref.logId ? 'Attempt ' + ref.attempt : 'Job #' + ref.jobId.slice(-8)}
            </Link>)}</div>
        </details>)}
      </section>
      <ErrorNotice error={decide.error} />
      {result.outcome ? <>
        <p className="investigation-status" role="status">{outcomeText}</p>
        <div className="form-actions">
          <button className="button button-secondary" onClick={reset}>New investigation</button>
          <Link className="button button-secondary" to={'/jobs/' + result.jobId} onClick={onClose}>View job</Link>
        </div>
      </> : <>
        <p className="investigation-note">{queuePaused ? 'The queue was paused when inspected. Resume it before approving.' : 'Approval gives this job one additional attempt.'}</p>
        <div className="form-actions">
          <button className="button button-secondary" disabled={decide.isPending} onClick={() => decide.mutate(false)}>Decline</button>
          <button className="button button-primary" disabled={decide.isPending} onClick={() => decide.mutate(true)}>Approve one replay</button>
        </div>
      </>}
    </div>}
  </Modal>;
}
