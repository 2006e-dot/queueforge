import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, CalendarClock, Clock3, Code2, Copy, KeyRound, Layers3, Pause, Play, Plus, Settings2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { enqueueSchema, jobTypes, queueSchema, scheduleSchema, type Queue, type Schedule } from '@queueforge/shared';
import { api, json } from './api';
import { demoSchedules } from './demo';
import { Empty, ErrorNotice, FormActions, IconTile, Loading, Modal, PageHeading, Status, dataFrom, dateTime, number } from './ui';
import { overviewKey, projectPath, useOverview, useWorkspace } from './workspace';

export function QueuesPage() {
  const { demo, project, notify } = useWorkspace();
  const { data, error, isPending } = useOverview();
  const [editor, setEditor] = useState<Queue | 'new' | null>(null);
  const queryClient = useQueryClient();
  const pause = useMutation({
    mutationFn: (queue: Queue) => api(projectPath(project!._id, '/queues/' + queue._id), json('PATCH', { paused: !queue.paused })),
    onSuccess: (_, queue) => {
      void queryClient.invalidateQueries({ queryKey: overviewKey(project?._id) });
      notify(queue.paused ? 'Queue resumed' : 'Queue paused');
    },
  });
  const create = demo ? <Link to="/signup" className="button button-primary"><Plus size={17} /> New queue</Link>
    : <button className="button button-primary" onClick={() => setEditor('new')}><Plus size={17} /> New queue</button>;

  return <>
    <PageHeading title="Queues" description="Monitor workloads and manage concurrency, rate limits, and queue availability." actions={create} />
    <ErrorNotice error={error ?? pause.error} />
    {isPending && <Loading />}
    {data && (data.queues.length ? <div className="queue-card-grid">{data.queues.map((queue) => <section className="panel queue-card" key={queue._id}>
      <header className="panel-heading"><IconTile icon={Layers3} /><div className="queue-card-title"><h2>{queue.name}</h2>
        <p>{queue.concurrency} concurrent · {queue.ratePerMin ? number(queue.ratePerMin) + ' / min' : 'Unlimited rate'}</p>
      </div><Status status={queue.paused ? 'paused' : 'online'} /></header>
      <dl className="queue-card-counts">{(['active', 'queued', 'completed', 'dead'] as const).map((status) =>
        <div key={status}><dt>{status === 'dead' ? 'Dead letter' : status}</dt><dd>{number(queue.counts[status])}</dd></div>)}</dl>
      <div className="queue-card-actions">
        <Link className="button button-secondary button-small" to={'/jobs?queueId=' + queue._id}>View jobs</Link>
        {!demo && <><button className="icon-button" aria-label={'Configure ' + queue.name} onClick={() => setEditor(queue)}><Settings2 size={17} /></button>
          <button className="icon-button" aria-label={(queue.paused ? 'Resume ' : 'Pause ') + queue.name} onClick={() => pause.mutate(queue)} disabled={pause.isPending}>
            {queue.paused ? <Play size={17} /> : <Pause size={17} />}</button></>}
      </div>
    </section>)}</div> : <section className="panel"><Empty title="No queues yet" icon={Layers3} action={create}>
      Create a queue before submitting background jobs.</Empty></section>)}
    {editor && <QueueModal queue={editor === 'new' ? undefined : editor} onClose={() => setEditor(null)} />}
  </>;
}

export function QueueModal({ queue, onClose }: { queue?: Queue; onClose: () => void }) {
  const { project, notify } = useWorkspace();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (form: FormData) => {
      const settings = {
        concurrency: Number(form.get('concurrency')), ratePerMin: Number(form.get('ratePerMin')), paused: form.has('paused'),
      };
      const base = projectPath(project!._id, '/queues');
      return queue
        ? api(base + '/' + queue._id, json('PATCH', settings))
        : api(base, json('POST', queueSchema.parse({ name: form.get('name'), ...settings })));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: overviewKey(project?._id) });
      notify(queue ? 'Queue settings saved' : 'Queue created');
      onClose();
    },
  });

  return <Modal title={queue ? 'Configure ' + queue.name : 'New queue'} description="Set how workers pick up jobs from this queue." onClose={onClose}>
    <form className="form" onSubmit={(event) => mutation.mutate(dataFrom(event))}>
      {!queue && <label>Queue name<input name="name" placeholder="email-notifications" minLength={2} maxLength={50} required /></label>}
      <div className="form-row">
        <label>Concurrency<input type="number" name="concurrency" min={1} max={100} required defaultValue={queue?.concurrency ?? 4} /></label>
        <label>Rate limit per minute<input type="number" name="ratePerMin" min={0} max={60000} required defaultValue={queue?.ratePerMin ?? 0} />
          <small>Use 0 for unlimited.</small></label>
      </div>
      <label className="checkbox-label"><input type="checkbox" name="paused" defaultChecked={queue?.paused} /> Pause new job claims</label>
      <ErrorNotice error={mutation.error} />
      <FormActions onClose={onClose} busy={mutation.isPending}>{queue ? 'Save changes' : 'Create queue'}</FormActions>
    </form>
  </Modal>;
}

function JobFields() {
  return <>
    <label>Job type<select name="type" defaultValue="generate-report">{jobTypes.map((type) => <option value={type} key={type}>{type}</option>)}</select></label>
    <div className="form-row">
      <label>Priority<input type="number" name="priority" min={0} max={100} defaultValue={0} required /></label>
      <label>Max attempts<input type="number" name="maxAttempts" min={1} max={10} defaultValue={3} required /></label>
    </div>
    <label>Payload JSON<textarea name="payload" spellCheck={false} rows={4} defaultValue={'{\n  "report": "weekly-summary"\n}'} required /></label>
  </>;
}

function jobFields(form: FormData) {
  let payload: unknown;
  try {
    payload = JSON.parse(String(form.get('payload')));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error();
  } catch {
    throw new Error('Payload must be a valid JSON object.');
  }
  return {
    type: form.get('type'), priority: Number(form.get('priority')),
    maxAttempts: Number(form.get('maxAttempts')), payload,
  };
}

function QueueField({ queues, defaultQueue }: { queues: Queue[]; defaultQueue?: string }) {
  return <label>Queue<select name="queueId" defaultValue={defaultQueue || queues[0]?._id} required>
    {queues.map((queue) => <option value={queue._id} key={queue._id}>{queue.name}</option>)}
  </select></label>;
}

export function EnqueueModal({ queues, defaultQueue, onClose }: { queues: Queue[]; defaultQueue?: string; onClose: () => void }) {
  const { project, notify } = useWorkspace();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (form: FormData) => {
      const runAt = String(form.get('runAt'));
      const key = String(form.get('idempotencyKey')).trim();
      const input = enqueueSchema.parse({
        ...jobFields(form), runAt: runAt ? new Date(runAt).toISOString() : undefined, idempotencyKey: key || undefined,
      });
      return api(projectPath(project!._id, '/queues/' + form.get('queueId') + '/jobs'), json('POST', input));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: overviewKey(project?._id) });
      void queryClient.invalidateQueries({ queryKey: ['jobs'] });
      notify('Job request accepted');
      onClose();
    },
  });

  return <Modal title="Enqueue job" description="Submit a job to a queue for background processing." onClose={onClose}>
    <form className="form" onSubmit={(event) => mutation.mutate(dataFrom(event))}>
      <QueueField queues={queues} defaultQueue={defaultQueue} />
      <JobFields />
      <details className="advanced"><summary>Scheduling and idempotency</summary><div className="form-row">
        <label>Run at (local time)<input type="datetime-local" name="runAt" /></label>
        <label>Idempotency key<input name="idempotencyKey" maxLength={160} placeholder="Optional" /></label>
      </div></details>
      <ErrorNotice error={mutation.error} />
      <FormActions busy={mutation.isPending} onClose={onClose}>Enqueue job</FormActions>
    </form>
  </Modal>;
}

export function SchedulesPage() {
  const { project, demo, notify } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const overview = useOverview();
  const queues = overview.data?.queues ?? [];
  const path = projectPath(project?._id ?? '', '/schedules');
  const key = ['schedules', project?._id];
  const queryClient = useQueryClient();
  const schedules = useQuery({
    queryKey: key,
    queryFn: () => demo ? demoSchedules : api<Schedule[]>(path),
    refetchInterval: demo ? false : 5000,
  });
  const mutation = useMutation({
    mutationFn: (schedule: Schedule) => api(path + '/' + schedule._id, json('PATCH', { enabled: !schedule.enabled })),
    onSuccess: (_, schedule) => {
      void queryClient.invalidateQueries({ queryKey: key });
      notify(schedule.enabled ? 'Schedule disabled' : 'Schedule enabled');
    },
  });
  const create = demo ? <Link className="button button-primary" to="/signup"><Plus size={17} /> New schedule</Link>
    : <button className="button button-primary" onClick={() => setCreating(true)} disabled={!queues.length}><Plus size={17} /> New schedule</button>;

  return <>
    <PageHeading title="Schedules" description="Run recurring jobs using cron expressions in UTC." actions={create} />
    <ErrorNotice error={schedules.error ?? mutation.error} />
    {schedules.isPending && <Loading />}
    {schedules.data && <section className="panel">
      {schedules.data.length ? <div className="table-scroll"><table className="data-table">
        <thead><tr><th scope="col">Schedule</th><th scope="col">Queue</th><th scope="col">UTC cron</th>
          <th scope="col">Next run (local)</th><th scope="col">Status</th>{!demo && <th scope="col">Action</th>}</tr></thead>
        <tbody>{schedules.data.map((schedule) => <tr key={schedule._id}>
          <td><span className="job-link"><span className="job-symbol"><CalendarClock size={16} /></span><strong>{schedule.name}</strong></span></td>
          <td>{queues.find((queue) => queue._id === schedule.queueId)?.name ?? '—'}</td><td><code>{schedule.cron}</code></td>
          <td>{schedule.enabled ? dateTime(schedule.nextRunAt) : '—'}</td>
          <td><Status status={schedule.enabled ? 'online' : 'paused'} label={schedule.enabled ? 'Enabled' : 'Disabled'} /></td>
          {!demo && <td><button className="button button-secondary button-small" disabled={mutation.isPending}
            onClick={() => mutation.mutate(schedule)}>{schedule.enabled ? 'Disable' : 'Enable'}</button></td>}
        </tr>)}</tbody>
      </table></div> : <Empty title="No schedules yet" icon={Clock3} action={queues.length ? create : undefined}>
        {queues.length ? 'Create a schedule to enqueue jobs on a repeatable cadence.' : 'Create a queue before setting up a schedule.'}</Empty>}
    </section>}
    {creating && <ScheduleModal queues={queues} onClose={() => setCreating(false)} />}
  </>;
}

function ScheduleModal({ queues, onClose }: { queues: Queue[]; onClose: () => void }) {
  const { project, notify } = useWorkspace();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (form: FormData) => api(projectPath(project!._id, '/schedules'), json('POST', scheduleSchema.parse({
      name: form.get('name'), queueId: form.get('queueId'), cron: form.get('cron'), jobTemplate: jobFields(form),
    }))),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['schedules', project?._id] });
      notify('Schedule created');
      onClose();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    mutation.mutate(dataFrom(event));
  }

  return <Modal title="New schedule" description="Choose a queue, a UTC cron expression, and a job template." onClose={onClose}>
    <form className="form" onSubmit={submit}>
      <label>Schedule name<input name="name" minLength={2} maxLength={60} placeholder="Daily activity report" required /></label>
      <QueueField queues={queues} />
      <label>Cron expression<input name="cron" placeholder="0 6 * * *" maxLength={120} required /><small>Five fields in UTC. Example 0 6 * * * runs daily at 06:00 UTC.</small></label>
      <JobFields />
      <ErrorNotice error={mutation.error} />
      <FormActions busy={mutation.isPending} onClose={onClose}>Create schedule</FormActions>
    </form>
  </Modal>;
}

export function SettingsPage() {
  const { project, demo, notify } = useWorkspace();
  const endpoint = window.location.origin + '/api/v1/queues/<queue-name>/jobs';
  return <>
    <PageHeading title="Project settings" description="Find your project details and connect an application to the enqueue API." />
    <div className="detail-grid">
      <section className="panel"><header className="panel-heading"><IconTile icon={Settings2} /><div><h2>Project</h2></div></header>
        <dl className="metadata"><div><dt>Name</dt><dd>{demo ? 'Demo workspace' : project?.name}</dd></div>
          <div><dt>Project ID</dt><dd className="mono">{project?._id ?? '—'}</dd></div></dl>
      </section>
      <section className="panel"><header className="panel-heading"><IconTile icon={KeyRound} /><div><h2>Project API key</h2></div></header>
        <div className="settings-body"><code className="key-display">{project?.apiKeyPrefix ? project.apiKeyPrefix + '••••••••' : 'Demo workspace'}</code>
          <p>{demo ? 'Create a workspace to generate a project API key.' : 'Send your saved project key in the X-API-Key header.'}</p>
          {demo && <Link to="/signup" className="button button-primary">Create workspace</Link>}</div>
      </section>
    </div>
    <section className="panel detail-panel"><header className="panel-heading"><IconTile icon={Code2} /><div><h2>Enqueue endpoint</h2></div></header>
      <div className="settings-body"><div className="key-display"><code>POST {endpoint}</code>
        <button className="icon-button" aria-label="Copy endpoint" onClick={async () => {
          try { await navigator.clipboard.writeText(endpoint); notify('Endpoint copied'); }
          catch { notify('Select and copy the endpoint'); }
        }}><Copy size={16} /></button></div>
        <a href="/docs/" target="_blank" rel="noreferrer" className="button button-secondary"><BookOpen size={16} /> Open API documentation</a>
      </div>
    </section>
  </>;
}
