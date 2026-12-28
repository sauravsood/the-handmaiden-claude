import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useAuth, useMe } from '../auth';
import { coverPath } from '../lib/data';
import { taskIcon } from '../lib/taskIcon';
import { completeOccurrence } from '../lib/offline';
import { canSpeak } from '../lib/speech';
import { errorText, supabase } from '../lib/supabase';
import type { Occurrence, TaskFull } from '../lib/types';
import { Avatar, BusyButton, Loading, Photo, SLOT_ICON } from '../components/ui';
import { useWorkerData } from './useWorkerData';
import { SpeakButton, WorkerTask } from './WorkerTask';

const SETTLE_MS = 2500;
const TAP_LOCK_MS = 600;

const SLOT_ORDER: Record<string, number> = { morning: 0, afternoon: 1, evening: 2, anytime: 3 };

export function WorkerHome() {
  const { id } = useParams();
  const nav = useNavigate();
  const { member, household } = useMe();
  const data = useWorkerData();
  const { occ, tasks, today } = data;
  const [toast, setToast] = useState<{ id: string; queued: boolean } | null>(null);
  const [celebrate, setCelebrate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toastTimer = useRef<number>(0);
  // Ticked tiles stay where they are (shown as done) so the next tile never
  // slides under the worker's finger. They leave together once the worker has
  // stopped ticking for SETTLE_MS, and taps are ignored for a moment after that.
  const [settling, setSettling] = useState<Set<string>>(new Set());
  const settleTimer = useRef<number>(0);
  const lockUntil = useRef(0);

  useEffect(() => () => { window.clearTimeout(toastTimer.current); window.clearTimeout(settleTimer.current); }, []);

  const restartSettle = () => {
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      setSettling(new Set());
      lockUntil.current = Date.now() + TAP_LOCK_MS;
    }, SETTLE_MS);
  };
  const holdInPlace = (occId: string) => {
    setSettling((s) => new Set(s).add(occId));
    restartSettle();
  };
  /** Any tap while tiles are held keeps them held, so nothing moves mid-tapping. */
  const onGridTap = () => { if (settling.size) restartSettle(); };
  const release = (occId: string) => setSettling((s) => { const n = new Set(s); n.delete(occId); return n; });

  // "This week" / "This month" tasks always show below today's, under 🗓️; on
  // their last day they join today's list.
  const isLater = (o: Occurrence) => o.flexible && o.due_date > today;
  const byOrder = (a: Occurrence, b: Occurrence) => {
    const ta = tasks.get(a.task_id), tb = tasks.get(b.task_id);
    return Number(b.due_date < today) - Number(a.due_date < today)
      || (ta?.priority ?? 4) - (tb?.priority ?? 4)
      || SLOT_ORDER[ta?.time_slot ?? 'anytime'] - SLOT_ORDER[tb?.time_slot ?? 'anytime']
      || (ta?.exact_time ?? '').localeCompare(tb?.exact_time ?? '');
  };
  const shown = (o: Occurrence) => o.status === 'open' || settling.has(o.id);
  const openCount = occ.filter((o) => o.status === 'open' && !isLater(o)).length;
  const todo = occ.filter((o) => shown(o) && !isLater(o)).sort(byOrder);
  const later = occ.filter((o) => shown(o) && isLater(o))
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || byOrder(a, b));

  /** Completes a task. Tasks that need a photo open their page instead. */
  const finish = async (o: Occurrence, photo: Blob | null = null, steps: string[] = []) => {
    const t = tasks.get(o.task_id);
    if (t?.photo_required && !photo) { nav(`/w/task/${o.id}?camera=1`); return; }
    setError(null);
    if (!id) holdInPlace(o.id);
    data.markLocal(o.id, { status: 'done', done_at: new Date().toISOString() });
    setCelebrate(true);
    window.setTimeout(() => setCelebrate(false), 700);
    try {
      const res = await completeOccurrence({ occurrenceId: o.id, householdId: household.id, photo, steps });
      if (res === 'queued') data.setQueued((q) => new Set(q).add(o.id));
      setToast({ id: o.id, queued: res === 'queued' });
      window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(null), 5000);
    } catch (e) {
      release(o.id);
      data.markLocal(o.id, { status: 'open', done_at: null });
      setError(errorText(e));
    }
    if (id) nav('/w');
  };

  /** Ticks from the home grid; ignored while the grid is re-arranging. */
  const tick = (o: Occurrence) => {
    if (Date.now() < lockUntil.current || o.status !== 'open') return;
    finish(o);
  };

  const undo = async () => {
    if (!toast) return;
    const occId = toast.id;
    window.clearTimeout(toastTimer.current);
    release(occId);
    if (toast.queued) { setToast(null); return; } // still on the phone; nothing reached the server
    // The toast keeps a spinner until the task is back on the grid.
    try {
      const { error: e } = await supabase.rpc('undo_completion', { p_id: occId });
      if (e) setError(errorText(new Error(e.message)));
      await data.reload();
    } finally {
      setToast(null);
    }
  };

  if (id) {
    const o = occ.find((x) => x.id === id);
    if (!data.loaded) return <div className="worker"><Loading /></div>;
    if (!o || !tasks.get(o.task_id)) { nav('/w', { replace: true }); return null; }
    return (
      <WorkerTask
        o={o} t={tasks.get(o.task_id)!} today={today} queued={data.queued.has(o.id)}
        comments={data.comments.filter((c) => c.occurrence_id === o.id)}
        onDone={(photo, steps) => finish(o, photo, steps)} onBack={() => nav('/w')}
      />
    );
  }

  return (
    <div className="worker">
      <header className="w-top">
        <Avatar member={member} />
        <ProfileMenu />
        <div className="count" aria-label={`${openCount} tasks left`}>
          {openCount === 0 && data.loaded ? '🎉' : <>{openCount} <span aria-hidden="true">🧹</span></>}
        </div>
      </header>
      {data.offline && <div className="w-note" role="status"><span style={{ fontSize: 28 }}>📵</span><span>No internet. Ticks are saved and sent later.</span></div>}
      {error && <div className="error" role="alert">{error}</div>}

      {!data.loaded && todo.length === 0 && later.length === 0 && <Loading />}
      {todo.length > 0 && (
        <div className="w-grid" onPointerDown={onGridTap}>
          {todo.map((o) => <Tile key={o.id} o={o} t={tasks.get(o.task_id)} today={today} onOpen={() => nav(`/w/task/${o.id}`)} onTick={o.status === 'open' ? () => tick(o) : undefined} />)}
        </div>
      )}
      {data.loaded && todo.length === 0 && (
        <div className="center-page" style={{ minHeight: later.length ? 140 : 200 }}><span style={{ fontSize: later.length ? 90 : 120 }} aria-label="All done">✅</span></div>
      )}

      {data.loaded && later.length > 0 && (
        <>
          <div className="w-section" aria-label="Extra, when you have time"><span>🗓️</span></div>
          <div className="w-grid" onPointerDown={onGridTap}>
            {later.map((o) => <Tile key={o.id} o={o} t={tasks.get(o.task_id)} today={today} onOpen={() => nav(`/w/task/${o.id}`)} onTick={o.status === 'open' ? () => tick(o) : undefined} />)}
          </div>
        </>
      )}

      {/* Done tasks leave the screen; the undo toast is the way back for a mistaken tick. */}
      {celebrate && <div className="celebrate" aria-hidden="true"><span>✅</span></div>}
      {toast && (
        <div className="w-toast" role="status">
          <span>{toast.queued ? '📵 ✅' : '✅'}</span>
          <BusyButton onClick={undo} aria-label="Undo">↩</BusyButton>
        </div>
      )}
    </div>
  );
}

function Tile({ o, t, today, queued, onOpen, onTick }: {
  o: Occurrence; t: TaskFull | undefined; today: string; queued?: boolean; onOpen: () => void; onTick?: () => void;
}) {
  if (!t) return null;
  const isDone = o.status === 'done';
  const cls = ['w-tile', isDone ? 'done' : '', !isDone && o.due_date < today ? 'overdue' : '', !isDone && o.due_date === today ? 'today' : '', !isDone && t.priority === 1 ? 'p1' : ''].join(' ');
  return (
    <div className={cls}>
      <button className="pic" onClick={onOpen} aria-label={t.title} style={{ border: 0, padding: 0, borderRadius: 0 }}>
        <Photo path={coverPath(t)} alt={t.title} fallback={taskIcon(t)} />
      </button>
      <div className="badges">
        <span>
          {SLOT_ICON[t.time_slot] && <span className="badge">{SLOT_ICON[t.time_slot]}</span>}
          {o.attempt > 1 && !isDone && <span className="badge" aria-label="Do again">↺</span>}
        </span>
        <span className="right">
          {canSpeak && <SpeakButton t={t} className="badge speak" />}
          {t.priority === 1 && !isDone && <span className="badge" aria-label="Urgent">⭐</span>}
          {t.photo_required && !isDone && <span className="badge" aria-label="Needs photo">📷</span>}
          {queued && <span className="badge" aria-label="Waiting for internet">📵</span>}
        </span>
      </div>
      {onTick ? (
        <button className="tick" onClick={onTick} aria-label={`Done: ${t.title}`}>{t.photo_required ? '📷' : '✓'}</button>
      ) : (
        <span className="tick" style={{ textAlign: 'center' }} aria-label="Done">✓</span>
      )}
    </div>
  );
}

function ProfileMenu() {
  const { member } = useMe();
  const { signOut } = useAuth();
  const [open, setOpen] = useState(false);
  return (
    <div className="w-menu">
      <strong>{member.display_name}</strong>
      <button className="ghost" aria-label="Menu" onClick={() => setOpen(!open)}>⋯</button>
      {open && <button className="small" onClick={signOut}>Sign out</button>}
    </div>
  );
}
