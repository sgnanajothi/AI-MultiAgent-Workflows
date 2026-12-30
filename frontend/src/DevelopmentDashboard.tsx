import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  approveTask, cancelTask, createTask, listTasks,
  type Agent, type AgentState, type Task, type TaskStatus,
} from './task-api';

const statusLabels: Record<TaskStatus, string> = {
  pending: 'Pending',
  planning: 'Planning',
  running: 'Running',
  testing: 'Testing',
  reviewing: 'Reviewing',
  awaiting_approval: 'Awaiting approval',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  cancelling: 'Cancelling',
};

const activeStatuses = new Set<TaskStatus>(['pending', 'planning', 'running', 'testing', 'reviewing', 'cancelling']);
const pollInterval = 1500;

const agents: { id: Agent; label: string; initials: string }[] = [
  { id: 'frontend', label: 'Frontend', initials: 'FE' },
  { id: 'backend', label: 'Backend', initials: 'BE' },
  { id: 'testing', label: 'Testing', initials: 'QA' },
  { id: 'reviewer', label: 'Reviewer', initials: 'RV' },
];

const agentStateLabels: Record<AgentState | 'unreported', string> = {
  unreported: 'No activity reported',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
};

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function StatusBadge({ status }: { status: TaskStatus }) {
  return <span className="task-badge" data-status={status}>{statusLabels[status]}</span>;
}

function AgentCards({ task }: { task: Task | undefined }) {
  const states = new Map<Agent, AgentState>();
  for (const event of task?.history ?? []) {
    if (event.kind === 'activity') states.set(event.agent, event.state);
  }

  return (
    <section className="agent-status-section" aria-labelledby="agent-status">
      <h2 id="agent-status">Agent activity</h2>
      <ul className="agent-grid" role="list">
        {agents.map(({ id, label, initials }) => {
          const state = states.get(id) ?? 'unreported';
          return (
            <li className="agent-card" key={id}>
              <span className="agent-icon" data-agent={id} aria-hidden="true">{initials}</span>
              <div>
                <strong>{label}</strong>
                <span className="agent-state" data-state={state}>{agentStateLabels[state]}</span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ExecutionHistory({ task }: { task: Task | undefined }) {
  const events = task?.history.filter((event) => event.kind !== 'log') ?? [];
  return (
    <section className="dashboard-panel" aria-labelledby="execution-history">
      <h2 id="execution-history">Execution history</h2>
      {events.length > 0 ? (
        <ol className="execution-history" role="list">
          {events.map((event) => (
            <li key={event.id}>
              <time dateTime={event.at}>{timeFormat.format(new Date(event.at))}</time>
              {event.kind === 'status'
                ? <p>{statusLabels[event.status]}</p>
                : (
                  <>
                    <p>
                      <strong>{agents.find((agent) => agent.id === event.agent)?.label}</strong>
                      {' · '}
                      <span className="agent-state" data-state={event.state}>{agentStateLabels[event.state]}</span>
                    </p>
                    <p>{event.message}</p>
                  </>
                )}
            </li>
          ))}
        </ol>
      ) : <p className="panel-empty">No events to display.</p>}
    </section>
  );
}

function TaskOutput({ task }: { task: Task }) {
  const logs = task.history.filter((event) => event.kind === 'log');
  if (!task.result && !task.checks?.length && !logs.length) return null;

  return (
    <section className="dashboard-panel" aria-labelledby="task-output">
      <h2 id="task-output">Execution output</h2>
      {task.result && (
        <>
          <h3>Result</h3>
          <pre className="output-text">{task.result}</pre>
        </>
      )}
      {Boolean(task.checks?.length) && (
        <>
          <h3>Validation checks</h3>
          <ul className="check-results" role="list">
            {task.checks?.map(({ command, exitCode }, index) => (
              <li key={index}>
                <code>{command}</code>
                <span>{exitCode === null ? 'Interrupted' : `Exit code ${exitCode}`}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {logs.length > 0 && (
        <>
          <h3 id="task-logs">Logs</h3>
          <ol className="task-logs output-text" role="list" aria-labelledby="task-logs" tabIndex={0}>
            {logs.map((entry) => (
              <li key={entry.id}>
                <span>[{entry.stream}] </span>{entry.message}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}

export function DevelopmentDashboard() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [title, setTitle] = useState('');
  const [requirements, setRequirements] = useState('');
  const [action, setAction] = useState<'create' | 'cancel' | 'approve'>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pollError, setPollError] = useState(false);
  const pollGeneration = useRef(0);

  const selected = tasks.find((task) => task.id === selectedId);
  const hasActiveTasks = tasks.some((task) => activeStatuses.has(task.status));

  useEffect(() => {
    const controller = new AbortController();
    void listTasks(controller.signal).then((items) => {
      if (controller.signal.aborted) return;
      setTasks(items);
      setSelectedId((id) => items.some((item) => item.id === id) ? id : items[0]?.id);
      setLoadState('ready');
    }).catch(() => {
      if (!controller.signal.aborted) setLoadState('error');
    });
    return () => controller.abort();
  }, [loadAttempt]);

  useEffect(() => {
    if (!hasActiveTasks || action || loadState !== 'ready') return;
    const controller = new AbortController();
    const generation = pollGeneration.current;
    let timer: ReturnType<typeof setTimeout>;

    async function pollTasks() {
      try {
        const items = await listTasks(controller.signal);
        if (controller.signal.aborted || generation !== pollGeneration.current) return;
        setTasks(items);
        setSelectedId((id) => items.some((item) => item.id === id) ? id : items[0]?.id);
        setPollError(false);
      } catch {
        if (!controller.signal.aborted && generation === pollGeneration.current) setPollError(true);
      } finally {
        if (!controller.signal.aborted && generation === pollGeneration.current) {
          timer = setTimeout(() => void pollTasks(), pollInterval);
        }
      }
    }

    timer = setTimeout(() => void pollTasks(), pollInterval);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [hasActiveTasks, action, loadState]);

  function refreshTasks() {
    pollGeneration.current += 1;
    setLoadState('loading');
    setError('');
    setNotice('');
    setPollError(false);
    setLoadAttempt((current) => current + 1);
  }

  async function submitTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (action || loadState !== 'ready') return;
    setError('');
    setNotice('');
    if (!title.trim() || !requirements.trim()) {
      setError('Enter a task title and requirements.');
      return;
    }
    pollGeneration.current += 1;
    setAction('create');
    try {
      const task = await createTask({ title: title.trim(), requirements: requirements.trim() });
      setTasks((current) => [task, ...current]);
      setSelectedId(task.id);
      setTitle('');
      setRequirements('');
      setNotice('Task submitted for execution.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not create the task.');
    } finally {
      setAction(undefined);
    }
  }

  async function updateTask(nextAction: 'cancel' | 'approve') {
    if (action || loadState !== 'ready' || !selected) return;
    pollGeneration.current += 1;
    setAction(nextAction);
    setError('');
    setNotice('');
    try {
      const task = nextAction === 'cancel'
        ? await cancelTask(selected.id)
        : await approveTask(selected.id);
      setTasks((current) => current.map((item) => item.id === task.id ? task : item));
      setNotice(nextAction === 'cancel' ? 'Cancellation requested.' : 'Task approved.');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update the task.');
    } finally {
      setAction(undefined);
    }
  }

  return (
    <main className="development-dashboard">
      <header className="dashboard-heading">
        <h1>Development dashboard</h1>
        <p>Submit development requirements, monitor execution, and review results.</p>
      </header>

      <AgentCards task={selected} />
      {error && <p className="dashboard-feedback" role="alert">{error}</p>}
      {notice && <p className="dashboard-feedback" role="status">{notice}</p>}
      {pollError && <p className="dashboard-feedback" role="status">Live updates are temporarily unavailable. Retrying…</p>}

      <div className="dashboard-columns">
        <div className="dashboard-column">
          <section className="dashboard-panel" aria-labelledby="tasks-heading">
            <div className="task-list-heading">
              <h2 id="tasks-heading">Tasks</h2>
              <button type="button" disabled={Boolean(action) || loadState === 'loading'} onClick={refreshTasks}>
                Refresh tasks
              </button>
            </div>
            {loadState === 'loading' && <p className="panel-empty" role="status">Loading tasks…</p>}
            {loadState === 'error' && (
              <div className="panel-empty">
                <p role="alert">Could not load tasks.</p>
              </div>
            )}
            {loadState === 'ready' && tasks.length === 0 && <p className="panel-empty">No tasks yet.</p>}
            {tasks.length > 0 && (
              <ul className="task-list" role="list">
                {tasks.map((task) => (
                  <li key={task.id}>
                    <button
                      className="task-picker"
                      type="button"
                      aria-pressed={task.id === selectedId}
                      disabled={Boolean(action) || loadState !== 'ready'}
                      onClick={() => {
                        setSelectedId(task.id);
                        setError('');
                        setNotice('');
                      }}
                    >
                      <strong>{task.title}</strong>
                      <StatusBadge status={task.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="dashboard-panel" aria-labelledby="new-task-heading">
            <h2 id="new-task-heading">New task</h2>
            <form className="task-form" onSubmit={submitTask}>
              <label>
                Task title
                <input value={title} maxLength={120} required readOnly={action === 'create'}
                  onChange={(event) => setTitle(event.target.value)} />
              </label>
              <label>
                Requirements
                <textarea value={requirements} maxLength={5000} required rows={4} readOnly={action === 'create'}
                  onChange={(event) => setRequirements(event.target.value)} />
              </label>
              <button className="primary-action" disabled={Boolean(action) || loadState !== 'ready'}>
                {action === 'create' ? 'Creating task…' : 'Create task'}
              </button>
            </form>
          </section>
        </div>

        <div className="dashboard-column">
          <section className="dashboard-panel" aria-labelledby="task-details">
            <h2 id="task-details">Task details</h2>
            {selected ? (
              <div className="task-detail">
                <div className="task-detail-title">
                  <h3>{selected.title}</h3>
                  <span role="status"><StatusBadge status={selected.status} /></span>
                </div>
                <h4>Requirements</h4>
                <p className="task-requirements">{selected.requirements}</p>
                {selected.workspace && (
                  <>
                    <h4>Workspace</h4>
                    <p className="task-requirements"><code>{selected.workspace}</code></p>
                  </>
                )}
                {selected.error && <p className="dashboard-feedback" role="alert">{selected.error}</p>}
                {activeStatuses.has(selected.status) && selected.status !== 'cancelling' && (
                  <button className="primary-action" disabled={Boolean(action) || loadState !== 'ready'}
                    onClick={() => void updateTask('cancel')}>
                    {action === 'cancel' ? 'Requesting cancellation…' : 'Cancel task'}
                  </button>
                )}
                {selected.status === 'awaiting_approval' && (
                  <div className="approval-prompt">
                    <p>Review the execution output and validation checks before approving this task.</p>
                    <button className="primary-action" disabled={Boolean(action) || loadState !== 'ready'}
                      onClick={() => void updateTask('approve')}>
                      {action === 'approve' ? 'Approving task…' : 'Approve task'}
                    </button>
                  </div>
                )}
              </div>
            ) : <p className="panel-empty">Select or create a task to view its details.</p>}
          </section>
          {selected && <TaskOutput task={selected} />}
          <ExecutionHistory task={selected} />
        </div>
      </div>
    </main>
  );
}
