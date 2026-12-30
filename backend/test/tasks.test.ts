import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';

type Runner = NonNullable<NonNullable<Parameters<typeof buildApp>[0]>['runner']>;
type Task = {
  id: string;
  status: string;
  history: Array<{ kind: string; status?: string }>;
};

describe('tasks API', () => {
  let app: ReturnType<typeof buildApp>;
  let gate: ReturnType<typeof Promise.withResolvers<void>>;
  let runner: ReturnType<typeof vi.fn<Runner>>;

  beforeEach(() => {
    gate = Promise.withResolvers<void>();
    runner = vi.fn<Runner>(() => gate.promise);
    app = buildApp({ runner });
  });

  afterEach(async () => {
    gate.resolve();
    await app.close();
  });

  function submitTask(title = ' Build dashboard ') {
    return app.inject({
      method: 'POST', url: '/tasks', payload: { title, requirements: ' Show task progress. ' },
    });
  }

  async function createTask(title?: string) {
    const response = await submitTask(title);
    expect(response.statusCode).toBe(201);
    return response.json<Task>();
  }

  async function readTask(id: string) {
    const response = await app.inject({ method: 'GET', url: `/tasks/${id}` });
    expect(response.statusCode).toBe(200);
    return response.json<Task>();
  }

  function approve(id: string, status = 'completed') {
    return app.inject({
      method: 'PATCH', url: `/tasks/${id}/status`, payload: { status },
    });
  }

  function cancel(id: string) {
    return app.inject({ method: 'POST', url: `/tasks/${id}/cancel` });
  }

  async function waitForStatus(id: string, status: string) {
    return vi.waitFor(async () => {
      const task = await readTask(id);
      expect(task.status).toBe(status);
      return task;
    });
  }

  it('normalizes fields, records initial stages, and starts the runner', async () => {
    const initialList = await app.inject({ method: 'GET', url: '/tasks' });
    expect(initialList.statusCode).toBe(200);
    expect(initialList.json()).toEqual([]);

    const task = await createTask();
    expect(task).toMatchObject({
      id: expect.any(String), title: 'Build dashboard', requirements: 'Show task progress.',
      status: 'planning', createdAt: expect.any(String), updatedAt: expect.any(String),
      history: [
        { id: expect.any(String), at: expect.any(String), kind: 'status', status: 'pending' },
        { id: expect.any(String), at: expect.any(String), kind: 'status', status: 'planning' },
      ],
    });
    await vi.waitFor(() => expect(runner).toHaveBeenCalledExactlyOnceWith(
      { id: task.id, title: 'Build dashboard', requirements: 'Show task progress.' },
      { signal: expect.any(AbortSignal), onEvent: expect.any(Function) },
    ));
  });

  it.each([
    { title: '  ', requirements: 'Valid content' },
    { title: 'Valid title', requirements: '\t ' },
    { title: 'T'.repeat(121), requirements: 'Valid content' },
    { title: 'Valid title', requirements: 'R'.repeat(5001) },
    { title: 'Missing requirements' },
  ])('rejects invalid creation details without invoking the runner', async (payload) => {
    const response = await app.inject({ method: 'POST', url: '/tasks', payload });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: expect.any(String) });
    expect(runner).not.toHaveBeenCalled();
  });

  it('returns JSON errors for malformed input and unknown tasks', async () => {
    const malformed = await app.inject({
      method: 'POST', url: '/tasks', headers: { 'content-type': 'application/json' }, payload: '{"title":',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toEqual({ error: expect.any(String) });

    const id = '00000000-0000-4000-8000-000000000000';
    const missing = await Promise.all([
      app.inject({ method: 'GET', url: `/tasks/${id}` }), approve(id), cancel(id),
    ]);
    for (const response of missing) {
      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({ error: expect.any(String) });
    }
  });

  it('allows only one concurrent run and lists accepted tasks newest first', async () => {
    const responses = await Promise.all([submitTask('First request'), submitTask('Concurrent request')]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
    const winner = responses.find((response) => response.statusCode === 201)!.json<Task>();
    const rejected = responses.find((response) => response.statusCode === 409)!;
    expect(rejected.json()).toEqual({ error: expect.any(String) });
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));

    gate.resolve();
    await waitForStatus(winner.id, 'awaiting_approval');
    const next = await createTask('Queued after runner finished');
    const list = await app.inject({ method: 'GET', url: '/tasks' });
    expect(list.statusCode).toBe(200);
    expect(list.json<Task[]>().map((task) => task.id)).toEqual([next.id, winner.id]);
  });

  it('records runner events and requires explicit approval after success', async () => {
    const { id } = await createTask();
    expect((await approve(id)).statusCode).toBe(409);
    expect((await approve(id, 'unknown')).statusCode).toBe(400);
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));
    const { onEvent } = runner.mock.calls[0][1];
    const events = [
      { kind: 'workspace', path: '/worktrees/dashboard' },
      { kind: 'status', status: 'running' },
      { kind: 'log', stream: 'stdout', message: 'Working on the dashboard' },
      { kind: 'log', stream: 'stderr', message: 'A diagnostic' },
      { kind: 'status', status: 'testing' },
      { kind: 'check', command: 'npm test', exitCode: 0 },
      { kind: 'status', status: 'reviewing' },
      { kind: 'result', text: 'Dashboard implemented' },
    ] as const;
    for (const event of events) onEvent(event);
    expect((await readTask(id)).status).toBe('reviewing');
    expect((await approve(id)).statusCode).toBe(409);

    gate.resolve();
    const finished = await waitForStatus(id, 'awaiting_approval');
    const historyEvents = events.filter((event) => event.kind === 'status' || event.kind === 'log');
    expect(finished.history.slice(2, -1)).toEqual(historyEvents.map((event) => expect.objectContaining(event)));
    expect(finished).toMatchObject({
      workspace: '/worktrees/dashboard',
      checks: [{ command: 'npm test', exitCode: 0 }],
      result: 'Dashboard implemented',
    });
    expect(finished.history.at(-1)).toMatchObject({ kind: 'status', status: 'awaiting_approval' });

    const approved = await approve(id);
    expect(approved.statusCode).toBe(200);
    expect(approved.json<Task>().status).toBe('completed');
    expect((await readTask(id)).history.at(-1)).toMatchObject({ kind: 'status', status: 'completed' });
    expect((await approve(id)).statusCode).toBe(409);
  });

  it('marks a rejected run failed and prevents approval', async () => {
    const { id } = await createTask();
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));
    gate.reject(new Error('Runner exited unexpectedly'));
    const failed = await waitForStatus(id, 'failed');
    expect(failed.history.at(-1)).toMatchObject({ kind: 'status', status: 'failed' });
    expect((await approve(id)).statusCode).toBe(409);
  });

  it('rejects non-loopback hosts and cross-origin task submissions before starting a runner', async () => {
    const untrustedHost = await app.inject({
      method: 'GET', url: '/tasks', headers: { host: 'dashboard.example' },
    });
    const untrustedOrigin = await app.inject({
      method: 'POST',
      url: '/tasks',
      headers: { origin: 'https://dashboard.example' },
      payload: { title: 'Request', requirements: 'Work requirements.' },
    });
    for (const response of [untrustedHost, untrustedOrigin]) {
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: expect.any(String) });
    }
    expect(runner).not.toHaveBeenCalled();
  });

  it('aborts the runner and retains the active slot until cancellation settles', async () => {
    const { id } = await createTask();
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));
    const { signal } = runner.mock.calls[0][1];
    expect(signal.aborted).toBe(false);

    const cancelling = await cancel(id);
    expect(cancelling.statusCode).toBe(202);
    expect(cancelling.json<Task>().status).toBe('cancelling');
    expect(signal.aborted).toBe(true);
    expect((await readTask(id)).status).toBe('cancelling');
    expect((await submitTask()).statusCode).toBe(409);

    gate.resolve();
    const cancelled = await waitForStatus(id, 'cancelled');
    expect(cancelled.history.slice(-2)).toEqual([
      expect.objectContaining({ kind: 'status', status: 'cancelling' }),
      expect.objectContaining({ kind: 'status', status: 'cancelled' }),
    ]);
    expect((await approve(id)).statusCode).toBe(409);
    expect((await submitTask()).statusCode).toBe(201);
  });
});
