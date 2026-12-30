import { randomUUID } from 'node:crypto';
import type { FastifyInstance, RouteShorthandOptions } from 'fastify';
import { z } from 'zod';
import { ExecutionError, ProcessTerminationError, type RunnerEvent, type TaskRunner } from './codex-runner.js';

const statuses = [
  'pending', 'planning', 'running', 'testing', 'reviewing',
  'awaiting_approval', 'completed', 'cancelling', 'cancelled', 'failed',
] as const;
const taskInput = z.object({
  title: z.string().trim().min(1, 'Title is required.').max(120, 'Title must be at most 120 characters.'),
  requirements: z.string().trim().min(1, 'Requirements are required.').max(5000, 'Requirements must be at most 5000 characters.'),
});
const statusInput = z.object({ status: z.enum(statuses) });

type Status = (typeof statuses)[number];
type EventDetails = { kind: 'status'; status: Status } | Extract<RunnerEvent, { kind: 'log' | 'activity' }>;
type Event = { id: string; at: string } & EventDetails;
type Check = Omit<Extract<RunnerEvent, { kind: 'check' }>, 'kind'>;
type Task = z.output<typeof taskInput> & {
  id: string;
  status: Status;
  createdAt: string;
  updatedAt: string;
  history: Event[];
  checks: Check[];
  workspace?: string;
  error?: string;
  result?: string;
};

const localOrigins = new Set([
  'http://127.0.0.1:3000', 'http://127.0.0.1:4173', 'http://127.0.0.1:5173',
  'http://localhost:3000', 'http://localhost:4173', 'http://localhost:5173',
]);
const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const maxHistory = 250;
const maxChecks = 50;
const maxMessage = 2000;
const maxResult = 16_000;

function boundedText(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(0, limit - 1) + '…';
}

function makeEvent(details: EventDetails, at = new Date().toISOString()): Event {
  return { id: randomUUID(), at, ...details };
}

function appendEvent(task: Task, details: EventDetails): Task {
  const event = makeEvent(details);
  const history = [...task.history, event];
  if (history.length > maxHistory) {
    history.splice(history.findIndex((entry) => entry.kind !== 'status'), 1);
  }

  return {
    ...task,
    status: event.kind === 'status' ? event.status : task.status,
    updatedAt: event.at,
    history,
  };
}

function updateFromRunner(task: Task, event: RunnerEvent): Task {
  switch (event.kind) {
    case 'status':
      return statuses.indexOf(event.status) > statuses.indexOf(task.status)
        ? appendEvent(task, event)
        : task;
    case 'log':
    case 'activity':
      return appendEvent(task, { ...event, message: boundedText(event.message, maxMessage) });
    case 'workspace':
      return { ...task, workspace: boundedText(event.path, maxMessage), updatedAt: new Date().toISOString() };
    case 'result':
      return { ...task, result: boundedText(event.text, maxResult), updatedAt: new Date().toISOString() };
    case 'check':
      return {
        ...task,
        checks: [...task.checks, { command: boundedText(event.command, maxMessage), exitCode: event.exitCode }]
          .slice(-maxChecks),
        updatedAt: new Date().toISOString(),
      };
  }
}

export function registerTaskRoutes(app: FastifyInstance, jsonRouteOptions: RouteShorthandOptions, runner: TaskRunner) {
  const tasks = new Map<string, Task>();
  const taskNotFound = { error: 'Task not found.' };
  let activeRun: { id: string; controller: AbortController; done: Promise<void> } | undefined;
  let closing = false;
  const loopbackOnly: NonNullable<RouteShorthandOptions['onRequest']> = async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!loopbackHost.test(request.headers.host ?? '')) {
      return reply.code(403).send({ error: 'Task APIs are available only on a loopback host.' });
    }
  };
  const readOptions: RouteShorthandOptions = { onRequest: loopbackOnly };
  const mutationOptions: RouteShorthandOptions = {
    ...jsonRouteOptions,
    onRequest: [
      loopbackOnly,
      async (request, reply) => {
        const { origin } = request.headers;
        if (origin !== undefined && !localOrigins.has(origin)) {
          return reply.code(403).send({ error: 'This origin cannot change tasks.' });
        }
      },
    ],
  };

  app.addHook('preClose', async () => {
    closing = true;
    activeRun?.controller.abort();
    await activeRun?.done;
  });

  app.get('/tasks', readOptions, async () => {
    return Array.from(tasks.values()).reverse();
  });

  app.post('/tasks', mutationOptions, async (request, reply) => {
    const input = taskInput.safeParse(request.body);
    if (!input.success) {
      return reply.code(400).send({ error: input.error.issues[0].message });
    }
    if (closing || activeRun) {
      return reply.code(409).send({ error: 'A task cannot start while another run is active or the server is shutting down.' });
    }

    const initialEvent = makeEvent({ kind: 'status', status: 'pending' });
    const id = randomUUID();
    let task = appendEvent({
      id,
      ...input.data,
      status: 'pending',
      createdAt: initialEvent.at,
      updatedAt: initialEvent.at,
      history: [initialEvent],
      checks: [],
    }, { kind: 'status', status: 'planning' });
    tasks.set(id, task);
    const initialTask = task;
    const controller = new AbortController();

    const done = Promise.resolve().then(async () => {
      try {
        controller.signal.throwIfAborted();
        await runner({ id, ...input.data }, {
          signal: controller.signal,
          onEvent(event) {
            if (activeRun?.id !== id || controller.signal.aborted) return;
            task = updateFromRunner(task, event);
            tasks.set(id, task);
          },
        });
        task = controller.signal.aborted
          ? appendEvent(tasks.get(id) ?? task, { kind: 'status', status: 'cancelled' })
          : appendEvent(task, { kind: 'status', status: 'awaiting_approval' });
      } catch (error) {
        if (controller.signal.aborted && !(error instanceof ProcessTerminationError)) {
          task = appendEvent(tasks.get(id) ?? task, { kind: 'status', status: 'cancelled' });
        } else {
          const message = error instanceof ExecutionError
            ? error.message : 'Codex execution failed. See the task log for details.';
          task = appendEvent({ ...(tasks.get(id) ?? task), error: message }, { kind: 'status', status: 'failed' });
        }
      } finally {
        tasks.set(id, task);
        activeRun = undefined;
      }
    });

    activeRun = { id, controller, done };
    return reply.code(201).send(initialTask);
  });

  app.get<{ Params: { id: string } }>('/tasks/:id', readOptions, async (request, reply) => {
    const task = tasks.get(request.params.id);
    if (!task) return reply.code(404).send(taskNotFound);
    return task;
  });

  app.patch<{ Params: { id: string } }>('/tasks/:id/status', mutationOptions, async (request, reply) => {
    const task = tasks.get(request.params.id);
    if (!task) return reply.code(404).send(taskNotFound);

    const input = statusInput.safeParse(request.body);
    if (!input.success) {
      return reply.code(400).send({ error: input.error.issues[0].message });
    }
    if (task.status !== 'awaiting_approval' || input.data.status !== 'completed') {
      return reply.code(409).send({ error: 'Only a task awaiting approval can be marked completed.' });
    }

    const updated = appendEvent(task, { kind: 'status', status: 'completed' });
    tasks.set(task.id, updated);
    return updated;
  });

  app.post<{ Params: { id: string } }>('/tasks/:id/cancel', mutationOptions, async (request, reply) => {
    const task = tasks.get(request.params.id);
    if (!task) return reply.code(404).send(taskNotFound);
    if (request.body !== undefined) {
      return reply.code(400).send({ error: 'This endpoint does not accept a request body.' });
    }
    if (activeRun?.id !== task.id || activeRun.controller.signal.aborted) {
      return reply.code(409).send({ error: 'Only an active task can be cancelled.' });
    }

    const updated = appendEvent(task, { kind: 'status', status: 'cancelling' });
    tasks.set(task.id, updated);
    activeRun.controller.abort();
    return reply.code(202).send(updated);
  });
}
