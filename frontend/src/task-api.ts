export type TaskStatus =
  | 'pending'
  | 'planning'
  | 'running'
  | 'testing'
  | 'reviewing'
  | 'awaiting_approval'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'cancelling';

export type Agent = 'frontend' | 'backend' | 'testing' | 'reviewer';
export type AgentState = 'running' | 'completed' | 'failed';

export type TaskEvent = { id: string; at: string } & (
  | { kind: 'status'; status: TaskStatus }
  | { kind: 'activity'; agent: Agent; state: AgentState; message: string }
  | { kind: 'log'; stream: 'stdout' | 'stderr' | 'system'; message: string }
);

export interface Task {
  id: string;
  title: string;
  requirements: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  history: TaskEvent[];
  workspace?: string;
  error?: string;
  checks?: { command: string; exitCode: number | null }[];
  result?: string;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.error === 'string' ? body.error : 'The task request failed. Try again.');
  }
  return response.json();
}

export function listTasks(signal: AbortSignal) {
  return request<Task[]>('/tasks', { signal });
}

export function createTask(input: { title: string; requirements: string }) {
  return request<Task>('/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

export function cancelTask(id: string) {
  return request<Task>(`/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
}

export function approveTask(id: string) {
  return request<Task>(`/tasks/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'completed' }),
  });
}
