import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMe } from '../auth';
import { coverPath, loadLabels, loadMembers, loadOccurrences, loadTasks, restoreTask } from '../lib/data';
import { taskIcon } from '../lib/taskIcon';
import { addDays, localDateOf, todayIn } from '../lib/dates';
import { describeSchedule, formatDay, nextFloatingAfter, pendingDueDatesBetween } from '../lib/schedule';
import { errorText, supabase } from '../lib/supabase';
import { useAsync } from '../lib/useAsync';
import type { Member, Occurrence, TaskFull } from '../lib/types';
import { Avatar, BusyButton, ErrorBox, Loading, Photo, PriorityPill, SLOT_ICON } from '../components/ui';
import { STATUS_FILTERS, taskStatus, type TaskStatus } from './taskStatus';

type Tab = 'all' | 'upcoming' | 'overdue' | 'archived';

export function TasksPage() {
  const { household } = useMe();
  const today = todayIn(household.timezone);
  const [tab, setTab] = useState<Tab>('upcoming');
  const [worker, setWorker] = useState('');
  const [label, setLabel] = useState('');
  const [prio, setPrio] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');

  const base = useAsync(() => Promise.all([loadMembers(), loadLabels()]), []);
  const tasks = useAsync(() => loadTasks({ archived: tab === 'archived' }), [tab === 'archived']);
  const occ = useAsync(
    () => (tab === 'overdue' ? loadOccurrences({ to: addDays(today, -1), status: ['open'] })
      : tab === 'upcoming' ? loadOccurrences({ status: ['open'] }) : Promise.resolve([] as Occurrence[])),
    [tab, today],
  );
  // For the status column: every open occurrence, plus the rest from the last 90 days on
  // (including future ones, since a "this week / this month" task can be done early).
  const recent = useAsync(
    () => (tab === 'all' || tab === 'upcoming'
      ? Promise.all([loadOccurrences({ status: ['open'] }), loadOccurrences({ from: addDays(today, -90) })])
        .then(([a, b]) => [...new Map([...a, ...b].map((o) => [o.id, o])).values()])
      : Promise.resolve([] as Occurrence[])),
    [tab === 'all' || tab === 'upcoming', today],
  );

  const members = base.data?.[0] ?? [];
  const labels = base.data?.[1] ?? [];
  const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);
  const taskById = useMemo(() => new Map((tasks.data ?? []).map((t) => [t.id, t])), [tasks.data]);

  const matches = (t: TaskFull) =>
    (!worker || t.worker_id === worker) &&
    (!label || t.task_labels.some((l) => l.label_id === label)) &&
    (!prio || t.priority === Number(prio)) &&
    (!q || `${t.title} ${t.description}`.toLowerCase().includes(q.toLowerCase()));
  const occByTask = useMemo(() => {
    const byTask = new Map<string, Occurrence[]>();
    for (const o of recent.data ?? []) byTask.set(o.task_id, [...(byTask.get(o.task_id) ?? []), o]);
    return byTask;
  }, [recent.data]);
  const statusById = useMemo(
    () => new Map((tasks.data ?? []).map((t) => [t.id, taskStatus(t, occByTask.get(t.id) ?? [], today)])),
    [occByTask, tasks.data, today],
  );
  const withStatus = tab === 'all' && !!recent.data;
  const filtered = (tasks.data ?? []).filter(matches);
  const shown = withStatus && status ? filtered.filter((t) => statusById.get(t.id)?.key === status) : filtered;
  const counts = new Map<string, number>();
  if (withStatus) for (const t of filtered) { const k = statusById.get(t.id)!.key; counts.set(k, (counts.get(k) ?? 0) + 1); }

  return (
    <div className="stack lg">
      <div className="page-head">
        <h1>Tasks</h1>
        <Link className="btn primary" to="/admin/tasks/new">＋ New task</Link>
      </div>
      <div className="tabs" role="tablist">
        {(['upcoming', 'all', 'overdue', 'archived'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
            {{ all: 'All tasks', upcoming: 'Upcoming', overdue: 'Overdue', archived: 'Archived' }[t]}
          </button>
        ))}
      </div>
      <div className="row">
        <input id="tf-q" style={{ maxWidth: 220 }} placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        <select id="tf-worker" style={{ width: 'auto' }} value={worker} onChange={(e) => setWorker(e.target.value)}>
          <option value="">All workers</option>
          {members.filter((m) => m.role === 'worker').map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
        </select>
        <select id="tf-label" style={{ width: 'auto' }} value={label} onChange={(e) => setLabel(e.target.value)}>
          <option value="">All labels</option>
          {labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <select id="tf-prio" style={{ width: 'auto' }} value={prio} onChange={(e) => setPrio(e.target.value)}>
          <option value="">Any priority</option>
          {[1, 2, 3, 4].map((p) => <option key={p} value={p}>P{p}</option>)}
        </select>
        {tab === 'all' && (
          <select id="tf-status" style={{ width: 'auto' }} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any status</option>
            {STATUS_FILTERS.filter((f) => counts.get(f.key) || f.key === status).map((f) => (
              <option key={f.key} value={f.key}>{f.label} ({counts.get(f.key) ?? 0})</option>
            ))}
          </select>
        )}
      </div>
      <ErrorBox error={tasks.error ?? base.error ?? occ.error ?? recent.error} />
      {tasks.loading && !tasks.data ? <Loading /> :
        tab === 'all' || tab === 'archived' ? (
          <TaskList tasks={shown} byId={byId} labels={labels} archived={tab === 'archived'} onChange={tasks.reload}
            statusById={withStatus ? statusById : undefined} filtered={!!status && withStatus} />
        ) : tab === 'upcoming' ? (
          <Upcoming tasks={shown} occ={(occ.data ?? []).filter((o) => taskById.has(o.task_id) && matches(taskById.get(o.task_id)!))}
            byId={byId} taskById={taskById} today={today} occByTask={recent.data ? occByTask : undefined} tz={household.timezone} />
        ) : (
          <Overdue occ={(occ.data ?? []).filter((o) => taskById.has(o.task_id) && matches(taskById.get(o.task_id)!))}
            byId={byId} taskById={taskById} onChange={occ.reload} />
        )}
    </div>
  );
}

function TaskRow({ t, worker, right, sub, status }: {
  t: TaskFull; worker?: Member; right?: React.ReactNode; sub?: React.ReactNode; status?: TaskStatus;
}) {
  return (
    <Link to={`/admin/tasks/${t.id}`} className={`item prio-${t.priority}`}>
      <div className="thumb"><Photo path={coverPath(t)} fallback={taskIcon(t)} /></div>
      <div className="grow">
        <div className="title">{t.title} {t.photo_required && <span title="Photo required">📷</span>}</div>
        <small>{sub ?? <>{SLOT_ICON[t.time_slot]} {describeSchedule(t)}</>}</small>
        {status && (
          <div className="task-status">
            <span className={`pill ${status.tone}`}>{status.label}</span>
            {status.detail && <small>{status.detail}</small>}
          </div>
        )}
      </div>
      <PriorityPill p={t.priority} />
      {right}
      <Avatar member={worker} />
    </Link>
  );
}

function TaskList({ tasks, byId, labels, archived, onChange, statusById, filtered }: {
  tasks: TaskFull[]; byId: Map<string, Member>; labels: { id: string; name: string }[]; archived: boolean; onChange: () => void;
  statusById?: Map<string, TaskStatus>; filtered?: boolean;
}) {
  if (!tasks.length) {
    return <div className="list"><div className="empty">
      {archived ? 'No archived tasks.' : filtered ? 'No tasks with this status.' : 'No tasks yet. Create the first one.'}
    </div></div>;
  }
  const labelName = new Map(labels.map((l) => [l.id, l.name]));
  return (
    <div className="list">
      {tasks.map((t) => (
        <TaskRow key={t.id} t={t} worker={byId.get(t.worker_id)} status={statusById?.get(t.id)} right={
          <>
            {t.task_labels.map((l) => <span key={l.label_id} className="pill">{labelName.get(l.label_id)}</span>)}
            {archived && (
              <BusyButton className="small" onClick={async (e) => { e.preventDefault(); await restoreTask(t.id); await onChange(); }}>Restore</BusyButton>
            )}
          </>
        } />
      ))}
    </div>
  );
}

function Upcoming({ tasks, occ, byId, taskById, today, occByTask, tz }: {
  tasks: TaskFull[]; occ: Occurrence[]; byId: Map<string, Member>; taskById: Map<string, TaskFull>; today: string;
  occByTask?: Map<string, Occurrence[]>; tz: string;
}) {
  // Now (anything still open from earlier, then today) and later (the next two weeks,
  // plus the next date of anything that only comes up after that).
  const to = addDays(today, 14);
  const horizon = addDays(today, 400);
  const days = new Map<string, TaskFull[]>();
  const add = (d: string, t: TaskFull) => { if (!days.get(d)?.includes(t)) days.set(d, [...(days.get(d) ?? []), t]); };
  // "Repeat after it's done" tasks: the next date depends on when the current one is ticked.
  const expected = new Map<string, string>();
  const overdue: Occurrence[] = [];
  for (const o of occ) {
    if (o.due_date < today) overdue.push(o);
    else if (o.due_date <= to) add(o.due_date, taskById.get(o.task_id)!);
  }
  for (const t of tasks) for (const d of pendingDueDatesBetween(t, occByTask?.get(t.id) ?? [], today, to)) add(d, t);
  if (occByTask) for (const t of tasks) {
    const n = nextFloatingAfter(t, occByTask.get(t.id) ?? [], today, (ts) => localDateOf(ts, tz));
    if (!n || n.date > horizon) continue;
    add(n.date, t);
    if (n.waiting) expected.set(`${n.date}:${t.id}`, 'Expected, once the current one is done');
  }
  // Tasks with nothing in the next two weeks (monthly, yearly, far-off one-offs): show their next date.
  const seen = new Set([...days.values()].flat().map((t) => t.id));
  for (const t of tasks) if (!seen.has(t.id)) {
    const futureOpen = (occByTask?.get(t.id) ?? []).filter((o) => o.status === 'open' && o.due_date > to)
      .map((o) => o.due_date).sort()[0];
    const next = futureOpen ?? pendingDueDatesBetween(t, occByTask?.get(t.id) ?? [], addDays(to, 1), horizon)[0];
    if (next) add(next, t);
  }
  const sorted = [...days.entries()].sort(([a], [b]) => a.localeCompare(b));
  if (!sorted.length && !overdue.length) return <div className="list"><div className="empty">Nothing to do now or coming up.</div></div>;
  const tomorrow = addDays(today, 1);
  const heading = (d: string) => d === today ? `Today · ${formatDay(d)}` : d === tomorrow ? `Tomorrow · ${formatDay(d)}` : formatDay(d);
  let laterShown = false;
  return (
    <div className="stack">
      {overdue.length > 0 && (
        <div className="stack" style={{ gap: 6 }}>
          <h3>Still open from earlier</h3>
          <div className="list">
            {overdue.sort((a, b) => a.due_date.localeCompare(b.due_date)).map((o) => (
              <TaskRow key={o.id} t={taskById.get(o.task_id)!} worker={byId.get(o.worker_id)}
                sub={<>Was due {formatDay(o.due_date)}{o.attempt > 1 ? ' · sent back for a redo' : ''}</>} />
            ))}
          </div>
        </div>
      )}
      {sorted.map(([d, ts]) => {
        const later = d > to && !laterShown;
        if (later) laterShown = true;
        return (
          <div key={d} className="stack" style={{ gap: 6 }}>
            {later && <h2 style={{ marginTop: 8 }}>Later</h2>}
            <h3>{heading(d)}</h3>
            <div className="list">
              {ts.sort((a, b) => a.priority - b.priority).map((t) => {
                const note = expected.get(`${d}:${t.id}`);
                return <TaskRow key={t.id} t={t} worker={byId.get(t.worker_id)}
                  sub={note ? <>{SLOT_ICON[t.time_slot]} {describeSchedule(t)} · {note}</> : undefined} />;
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Overdue({ occ, byId, taskById, onChange }: {
  occ: Occurrence[]; byId: Map<string, Member>; taskById: Map<string, TaskFull>; onChange: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  if (!occ.length) return <div className="list"><div className="empty">Nothing overdue.</div></div>;
  const skip = async (id: string) => {
    const { error: e } = await supabase.rpc('skip_occurrence', { p_id: id, p_reason: 'Skipped from overdue list' });
    if (e) setError(errorText(new Error(e.message))); else await onChange();
  };
  return (
    <div className="stack">
      <ErrorBox error={error} />
      <div className="list">
        {occ.sort((a, b) => a.due_date.localeCompare(b.due_date)).map((o) => {
          const t = taskById.get(o.task_id)!;
          return (
            <TaskRow key={o.id} t={t} worker={byId.get(o.worker_id)} sub={<>Due {formatDay(o.due_date)}{o.attempt > 1 ? ' · sent back for a redo' : ''}</>}
              right={<BusyButton className="small" onClick={(e) => { e.preventDefault(); return skip(o.id); }}>Skip</BusyButton>} />
          );
        })}
      </div>
    </div>
  );
}
