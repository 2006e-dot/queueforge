import { useId, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChevronDown, Clock3 } from 'lucide-react';
import type { ActivityPoint } from '@queueforge/shared';
import { number } from './ui';

const times = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const chartTime = (value: string) => times.format(new Date(value));

export default function ActivityChart({ activity }: { activity: ActivityPoint[] }) {
  const [range, setRange] = useState(24);
  const gradient = useId();
  const points = activity.slice(-range).map((point) => ({
    ...point,
    failureRate: point.completed + point.dead ? 100 * point.dead / (point.completed + point.dead) : 0,
  }));
  const completed = points.reduce((total, point) => total + point.completed, 0);
  const dead = points.reduce((total, point) => total + point.dead, 0);
  const failureRate = completed + dead ? (100 * dead / (completed + dead)).toFixed(2) : '0.00';

  return <section className="panel chart-panel">
    <header className="panel-heading chart-heading">
      <div><h2>Job activity</h2><p>Completions and failure rate by hour</p></div>
      <label className="select-control chart-range"><Clock3 size={14} /><span className="sr-only">Activity range</span>
        <select value={range} onChange={(event) => setRange(Number(event.target.value))}>
          {[24, 12, 6].map((hours) => <option value={hours} key={hours}>Last {hours} hours</option>)}
        </select><ChevronDown size={14} />
      </label>
    </header>
    <div className="chart-summary">
      <div><strong>{number(completed)}</strong><span><i className="legend-dot purple" /> Completed</span></div>
      <div><strong>{failureRate}%</strong><span><i className="legend-dot red" /> Failure rate</span></div>
    </div>
    <div className="chart-area" role="img" aria-label={'Hourly job activity, ' + number(completed) + ' completed jobs and ' + failureRate + '% failure rate'}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={190}>
        <AreaChart data={points} margin={{ top: 6, bottom: 0, right: 4, left: -12 }}>
          <defs><linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#9a7aff" stopOpacity={0.32} /><stop offset="100%" stopColor="#9a7aff" stopOpacity={0.015} />
          </linearGradient></defs>
          <CartesianGrid stroke="#222535" strokeDasharray="4 4" vertical={false} />
          <XAxis dataKey="time" tickFormatter={chartTime} stroke="#9298ad" fontSize={11} tickLine={false} axisLine={false}
            tickMargin={10} interval="preserveStartEnd" minTickGap={22} />
          <YAxis yAxisId="jobs" allowDecimals={false} stroke="#9298ad" fontSize={11} tickLine={false} axisLine={false} width={48} />
          <YAxis yAxisId="rate" orientation="right" stroke="#9298ad" fontSize={11} tickLine={false} axisLine={false}
            width={42} domain={[0, (maximum: number) => Math.max(2, Math.ceil(maximum))]} tickFormatter={(value) => value + '%'} />
          <Tooltip labelFormatter={(label) => chartTime(String(label))}
            formatter={(value, name) => name === 'Failure rate' ? [Number(value).toFixed(2) + '%', name] : [number(Number(value)), name]}
            contentStyle={{ background: '#141723', border: '1px solid #34384b', borderRadius: 8, fontSize: 13 }} />
          <Area yAxisId="jobs" type="monotone" dataKey="completed" name="Completed" stroke="#aa8dff"
            fill={'url(#' + gradient + ')'} strokeWidth={2.25} isAnimationActive={false} />
          <Area yAxisId="rate" type="monotone" dataKey="failureRate" name="Failure rate" stroke="#fb849a"
            fill="none" strokeDasharray="4 4" strokeWidth={1.5} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  </section>;
}

