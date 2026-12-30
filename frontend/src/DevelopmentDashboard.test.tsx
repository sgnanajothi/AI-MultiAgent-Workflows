// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DevelopmentDashboard } from './DevelopmentDashboard';
import type { Task } from './task-api';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const at = '2026-11-22T10:00:00.000Z';
const planning: Task = {
  id: 'dashboard-task',
  title: 'Build dashboard',
  requirements: 'Show execution progress.',
  status: 'planning',
  createdAt: at,
  updatedAt: at,
  history: [{ id: 'queued', at, kind: 'status', status: 'planning' }],
};

const awaitingApproval: Task = {
  ...planning,
  status: 'awaiting_approval',
  workspace: '/worktrees/dashboard',
  checks: [{ command: 'npm test', exitCode: 0 }],
  result: 'The dashboard is implemented.',
  history: [
    ...planning.history,
    { id: 'stdout', at, kind: 'log', stream: 'stdout', message: 'Changed React files' },
    { id: 'approval-requested', at, kind: 'status', status: 'awaiting_approval' },
  ],
};

it('starts a submitted task, polls for output, and waits for explicit approval', async () => {
  const completed: Task = {
    ...awaitingApproval,
    status: 'completed',
    history: [...awaitingApproval.history, { id: 'approved', at, kind: 'status', status: 'completed' }],
  };
  const fetchTasks = vi.fn()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json(planning, { status: 201 }))
    .mockResolvedValueOnce(Response.json([awaitingApproval]))
    .mockResolvedValueOnce(Response.json(completed));
  vi.stubGlobal('fetch', fetchTasks);
  render(<DevelopmentDashboard />);

  const create = screen.getByRole<HTMLButtonElement>('button', { name: /create task/i });
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.change(screen.getByLabelText(/task title/i), { target: { value: planning.title } });
  fireEvent.change(screen.getByLabelText(/requirements/i), { target: { value: planning.requirements } });
  fireEvent.click(create);
  expect(await screen.findByRole('button', { name: /cancel task/i })).toBeDefined();
  expect(screen.queryByRole('button', { name: /approve task/i })).toBeNull();

  const approve = await screen.findByRole('button', { name: /approve task/i }, { timeout: 4000 });
  expect(screen.getByText('The dashboard is implemented.')).toBeDefined();
  expect(screen.getByText('npm test')).toBeDefined();
  expect(screen.getByText('Exit code 0')).toBeDefined();
  expect(screen.getByText('Changed React files')).toBeDefined();
  expect(screen.getByText('/worktrees/dashboard')).toBeDefined();
  expect(fetchTasks).toHaveBeenCalledTimes(3);

  fireEvent.click(approve);
  const details = screen.getByRole('region', { name: 'Task details' });
  expect(await within(details).findByText('Completed')).toBeDefined();
  expect(screen.queryByRole('button', { name: /approve task/i })).toBeNull();

  expect(fetchTasks.mock.calls).toEqual([
    ['/tasks', { signal: expect.any(AbortSignal) }],
    ['/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: planning.title, requirements: planning.requirements }),
    }],
    ['/tasks', { signal: expect.any(AbortSignal) }],
    ['/tasks/dashboard-task/status', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'completed' }),
    }],
  ]);
});

it('requests cancellation and polls until the runner has stopped', async () => {
  const cancelling: Task = { ...planning, status: 'cancelling' };
  const cancelled: Task = { ...cancelling, status: 'cancelled' };
  const fetchTasks = vi.fn()
    .mockResolvedValueOnce(Response.json([planning]))
    .mockResolvedValueOnce(Response.json(cancelling, { status: 202 }))
    .mockResolvedValueOnce(Response.json([cancelled]));
  vi.stubGlobal('fetch', fetchTasks);
  render(<DevelopmentDashboard />);

  fireEvent.click(await screen.findByRole('button', { name: /cancel task/i }));
  const details = screen.getByRole('region', { name: 'Task details' });
  expect(await within(details).findByText('Cancelling')).toBeDefined();
  expect(await within(details).findByText('Cancelled', {}, { timeout: 4000 })).toBeDefined();
  expect(screen.queryByRole('button', { name: /cancel task|approve task/i })).toBeNull();
  expect(fetchTasks).toHaveBeenNthCalledWith(2, '/tasks/dashboard-task/cancel', { method: 'POST' });
  expect(fetchTasks).toHaveBeenNthCalledWith(3, '/tasks', { signal: expect.any(AbortSignal) });
});
