import { useEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertCircle, Box, Check, CircleDashed, Eye, Layers3, LoaderCircle, X, type LucideIcon } from 'lucide-react';
import type { Job, JobStatus } from '@queueforge/shared';

export const number = (value: number) => new Intl.NumberFormat().format(value);
export const dateTime = (value?: string | null) => value
  ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
  : '—';

export function relativeTime(value: string) {
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  if (Math.abs(seconds) < 45) return 'Just now';
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (Math.abs(seconds) < 3600) return format.format(Math.round(seconds / 60), 'minute');
  if (Math.abs(seconds) < 86_400) return format.format(Math.round(seconds / 3600), 'hour');
  return format.format(Math.round(seconds / 86_400), 'day');
}

const statusNames: Record<JobStatus, string> = {
  scheduled: 'Scheduled', queued: 'Queued', active: 'Active', completed: 'Completed',
  failed: 'Retrying', dead: 'Dead', cancelled: 'Cancelled',
};
export const statusLabel = (status: JobStatus) => statusNames[status];

export function Status({ status, label }: { status: JobStatus | 'online' | 'paused'; label?: string }) {
  return <span className={'status status-' + status}>
    <span className="status-dot" />
    {label ?? (status === 'online' ? 'Running' : status === 'paused' ? 'Paused' : statusLabel(status))}
  </span>;
}

export function Brand() {
  return <div className="brand"><span className="brand-mark"><Layers3 size={19} strokeWidth={2.5} /></span><span>QueueForge</span></div>;
}

export function IconTile({ icon: Icon, tone = 'violet' }: { icon: LucideIcon; tone?: string }) {
  return <span className={'icon-tile icon-' + tone}><Icon size={18} strokeWidth={1.9} /></span>;
}

export function PageHeading({ title, description, actions }: { title: string; description: string; actions?: ReactNode }) {
  return <header className="page-heading">
    <div><h1>{title}</h1><p>{description}</p></div>
    {actions && <div className="page-actions">{actions}</div>}
  </header>;
}

export function Empty({ title, children, action, icon: Icon = Box }: {
  title: string; children: ReactNode; action?: ReactNode; icon?: LucideIcon;
}) {
  return <div className="empty"><IconTile icon={Icon} /><strong>{title}</strong><p>{children}</p>{action}</div>;
}

export function ErrorNotice({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error-notice" role="alert"><AlertCircle size={16} />
    {error instanceof Error ? error.message : 'Something went wrong. Please try again.'}
  </div>;
}

export function Loading() {
  return <div className="loading" role="status"><LoaderCircle size={18} className="spin" /> Loading…</div>;
}

interface ModalProps {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
}
export function Modal({ title, description, onClose, children }: ModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="modal" aria-labelledby="modal-title"
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="modal-content">
      <div className="modal-header">
        <div><h2 id="modal-title">{title}</h2>{description && <p>{description}</p>}</div>
        <button className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={19} /></button>
      </div>
      {children}
    </div>
  </dialog>;
}

export function FormActions({ children, onClose, busy }: { children: ReactNode; onClose: () => void; busy?: boolean }) {
  return <div className="form-actions">
    <button type="button" className="button button-secondary" onClick={onClose}>Cancel</button>
    <button className="button button-primary" type="submit" disabled={busy}>{busy && <LoaderCircle size={15} className="spin" />}{children}</button>
  </div>;
}

export function dataFrom(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  return new FormData(event.currentTarget);
}

export function JobTable({ jobs, emptyText = 'Enqueue a job to see it here.' }: { jobs: Job[]; emptyText?: string }) {
  if (!jobs.length) return <Empty title="No jobs to display" icon={CircleDashed}>{emptyText}</Empty>;
  return <div className="table-scroll"><table className="data-table">
    <thead><tr><th scope="col">Job</th><th scope="col">Queue</th><th scope="col">Status</th><th scope="col">Attempts</th><th scope="col">Created</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
    <tbody>{jobs.map((job) => <tr key={job._id}>
      <td><Link className="job-link" to={'/jobs/' + job._id}><span className="job-symbol"><Box size={15} /></span>
        <span><strong>{job.type}</strong><small className="mono">#{job._id.slice(-8)}</small></span></Link></td>
      <td>{job.queueName ?? '—'}</td><td><Status status={job.status} /></td><td className="mono">{job.attempts}<span className="muted"> / {job.attemptLimit ?? job.maxAttempts}</span></td>
      <td title={dateTime(job.createdAt)}>{relativeTime(job.createdAt)}</td>
      <td><Link className="icon-button table-link" aria-label={'Open job ' + job._id.slice(-8)} to={'/jobs/' + job._id}><Eye size={16} /></Link></td>
    </tr>)}</tbody>
  </table></div>;
}

export function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  return <div className="toast" role="status"><Check size={17} />{message}<button className="icon-button" onClick={onClose} aria-label="Dismiss notification"><X size={16} /></button></div>;
}
