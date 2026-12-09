import { lazy, Suspense, useState } from 'react';
import { Activity, AlertTriangle, Boxes, CheckCircle2, Layers3, Plus, Zap } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Overview } from '@queueforge/shared';
import { Empty, ErrorNotice, IconTile, JobTable, Loading, PageHeading, Status, number } from './ui';
import { useOverview, useWorkspace } from './workspace';
import { EnqueueModal, QueueModal } from './management';

const ActivityChart = lazy(() => import('./activity-chart'));

function StatCards({ overview }: { overview: Overview }) {
  const cards = [
    { label: 'Active queues', value: overview.queues.filter((queue) => !queue.paused).length,
      context: 'of ' + overview.queues.length + ' configured queues', icon: Boxes, tone: 'violet' },
    { label: 'Processing', value: overview.counts.active, context: number(overview.counts.queued) + ' jobs in queue', icon: Zap, tone: 'blue' },
    { label: 'Completed', value: overview.counts.completed, context: 'Total successful jobs', icon: CheckCircle2, tone: 'green' },
    { label: 'Dead-letter jobs', value: overview.counts.dead, context: number(overview.counts.failed) + ' awaiting retry', icon: AlertTriangle, tone: 'rose' },
  ];

  return <div className="metrics-grid">{cards.map((card) => <section className="panel metric" key={card.label}>
    <div className="metric-label"><IconTile icon={card.icon} tone={card.tone} /><span>{card.label}</span></div>
    <strong>{number(card.value)}</strong><p>{card.context}</p>
  </section>)}</div>;
}

export function OverviewPage() {
  const { demo } = useWorkspace();
  const overview = useOverview();
  const [modal, setModal] = useState<'job' | 'queue' | null>(null);
  const queues = overview.data?.queues ?? [];

  return <>
    <PageHeading title="Overview" description="Monitor your queues, jobs, and execution health."
      actions={demo ? <Link className="button button-primary" to="/signup"><Plus size={17} /> Enqueue job</Link>
        : <button className="button button-primary" onClick={() => setModal(queues.length ? 'job' : 'queue')}><Plus size={17} /> {queues.length ? 'Enqueue job' : 'Create queue'}</button>} />
    {overview.isPending && <Loading />}
    <ErrorNotice error={overview.error} />
    {overview.data && <>
      <StatCards overview={overview.data} />
      <div className="analytics-grid">
        <Suspense fallback={<section className="panel"><Loading /></section>}><ActivityChart activity={overview.data.activity} /></Suspense>
        <section className="panel queue-panel">
          <header className="panel-heading">
            <div><h2>Queue health</h2><p>Current workload by queue</p></div>
          </header>
          {queues.length ? <div className="queue-summary">
            {queues.slice(0, 4).map((queue) => <Link className="queue-summary-row" to={'/jobs?queueId=' + queue._id} key={queue._id}>
              <span className="queue-icon"><Layers3 size={17} /></span>
              <span className="queue-summary-name"><strong>{queue.name}</strong>
                <small>{number(queue.counts.active)} active <i /> {number(queue.counts.queued)} queued</small></span>
              <Status status={queue.paused ? 'paused' : 'online'} />
            </Link>)}
          </div> : <Empty title="No queues yet" icon={Boxes}>Create a queue to track its workload here.</Empty>}
          <Link className="panel-footer-link" to="/queues">View all queues</Link>
        </section>
      </div>
      <section className="panel recent-panel">
        <header className="panel-heading">
          <div><h2>Recent jobs</h2><p>Latest work submitted across your queues</p></div>
          <Link className="button button-secondary button-small" to="/jobs">View all jobs</Link>
        </header>
        <JobTable jobs={overview.data.recentJobs} />
      </section>
    </>}
    {!overview.data && overview.isError && <Empty title="Overview unavailable" icon={Activity}
      action={<button className="button button-secondary" onClick={() => void overview.refetch()}>Try again</button>}>
      Queue activity could not be loaded.
    </Empty>}
    {modal === 'job' && <EnqueueModal queues={queues} onClose={() => setModal(null)} />}
    {modal === 'queue' && <QueueModal onClose={() => setModal(null)} />}
  </>;
}
