// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UsersPage } from './UsersPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('UsersPage', () => {
  it('lists existing users in the directory table', async () => {
    const fetchUsers = vi.fn().mockResolvedValue(Response.json([
      { id: '1', name: 'Ada Lovelace', email: 'ada@example.com' },
    ]));
    vi.stubGlobal('fetch', fetchUsers);
    render(<UsersPage />);

    const table = await screen.findByRole('table', { name: 'User directory' });
    expect(within(table).getByRole('cell', { name: 'Ada Lovelace' })).toBeDefined();
    expect(within(table).getByRole('cell', { name: 'ada@example.com' })).toBeDefined();
    expect(fetchUsers).toHaveBeenCalledWith('/users', { signal: expect.any(AbortSignal) });
  });

  it('adds a user to an empty directory and clears the form', async () => {
    const fetchUsers = vi.fn()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({
        id: '1', name: 'Grace Hopper', email: 'grace@example.com',
      }, { status: 201 }));
    vi.stubGlobal('fetch', fetchUsers);
    render(<UsersPage />);

    expect(await screen.findByText('No users yet.')).toBeDefined();
    const name = screen.getByLabelText<HTMLInputElement>('Name');
    const email = screen.getByLabelText<HTMLInputElement>('Email');
    fireEvent.change(name, { target: { value: ' Grace Hopper ' } });
    fireEvent.change(email, { target: { value: 'Grace@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add user' }));

    expect(await screen.findByRole('cell', { name: 'grace@example.com' })).toBeDefined();
    expect(screen.getByRole('status').textContent).toBe('Grace Hopper was added.');
    expect(screen.queryByText('No users yet.')).toBeNull();
    expect(name.value).toBe('');
    expect(email.value).toBe('');
    expect(fetchUsers).toHaveBeenNthCalledWith(2, '/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Grace Hopper', email: 'Grace@example.com' }),
    });
  });

  it('retries a failed directory request', async () => {
    const fetchUsers = vi.fn()
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(Response.json([]));
    vi.stubGlobal('fetch', fetchUsers);
    render(<UsersPage />);

    expect((await screen.findByRole('alert')).textContent).toBe('Could not load users.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('No users yet.')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchUsers).toHaveBeenCalledTimes(2);
  });

  it('shows a duplicate email error and preserves the form', async () => {
    const error = 'A user with this email already exists.';
    const fetchUsers = vi.fn()
      .mockResolvedValueOnce(Response.json([]))
      .mockResolvedValueOnce(Response.json({ error }, { status: 409 }));
    vi.stubGlobal('fetch', fetchUsers);
    render(<UsersPage />);

    await screen.findByText('No users yet.');
    const name = screen.getByLabelText<HTMLInputElement>('Name');
    const email = screen.getByLabelText<HTMLInputElement>('Email');
    fireEvent.change(name, { target: { value: 'Ada Lovelace' } });
    fireEvent.change(email, { target: { value: 'ada@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add user' }));

    expect((await screen.findByRole('alert')).textContent).toBe(error);
    expect(name.value).toBe('Ada Lovelace');
    expect(email.value).toBe('ada@example.com');
    expect(screen.queryByRole('cell', { name: 'ada@example.com' })).toBeNull();
  });
});
