import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('users API', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    app = buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns an empty directory at startup', async () => {
    const response = await app.inject({ method: 'GET', url: '/users' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([]);
  });

  it('normalizes users and lists them in creation order', async () => {
    const first = await app.inject({
      method: 'POST', url: '/users', payload: { name: ' Ada Lovelace ', email: ' ADA@example.com ' },
    });
    const second = await app.inject({
      method: 'POST', url: '/users', payload: { name: 'Grace Hopper', email: 'grace@example.com' },
    });
    const list = await app.inject({ method: 'GET', url: '/users' });

    expect(first.statusCode).toBe(201);
    expect(first.json()).toEqual({
      id: expect.stringMatching(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i),
      name: 'Ada Lovelace',
      email: 'ada@example.com',
    });
    expect(second.statusCode).toBe(201);
    expect(second.json().id).not.toBe(first.json().id);
    expect(list.statusCode).toBe(200);
    expect(list.json()).toEqual([first.json(), second.json()]);
  });

  it.each([
    { name: '  ', email: 'ada@example.com' },
    { name: 'Ada', email: 'invalid-email' },
    { name: 'A'.repeat(101), email: 'ada@example.com' },
    { name: 'Ada', email: `${'a'.repeat(244)}@example.com` },
    { name: 'Ada' },
  ])('rejects invalid input without creating a user', async (payload) => {
    const response = await app.inject({ method: 'POST', url: '/users', payload });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: expect.any(String) });
    expect((await app.inject({ method: 'GET', url: '/users' })).json()).toEqual([]);
  });

  it.each([
    { label: 'malformed', payload: '{"name":' },
    { label: 'empty', payload: '' },
  ])('returns the error envelope for a $label JSON body', async ({ payload }) => {
    const response = await app.inject({
      method: 'POST',
      url: '/users',
      headers: { 'content-type': 'application/json' },
      payload,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: expect.any(String) });
  });

  it('rejects duplicate email addresses regardless of casing or whitespace', async () => {
    const first = await app.inject({
      method: 'POST', url: '/users', payload: { name: 'Ada', email: 'ada@example.com' },
    });
    const duplicate = await app.inject({
      method: 'POST', url: '/users', payload: { name: 'Another user', email: ' ADA@example.com ' },
    });

    expect(first.statusCode).toBe(201);
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json()).toEqual({ error: expect.any(String) });
    expect((await app.inject({ method: 'GET', url: '/users' })).json()).toEqual([first.json()]);
  });

  it('keeps storage isolated between app instances', async () => {
    const isolatedApp = buildApp();
    try {
      const created = await app.inject({
        method: 'POST', url: '/users', payload: { name: 'Ada', email: 'ada@example.com' },
      });
      const isolatedList = await isolatedApp.inject({ method: 'GET', url: '/users' });

      expect(created.statusCode).toBe(201);
      expect(isolatedList.statusCode).toBe(200);
      expect(isolatedList.json()).toEqual([]);
    } finally {
      await isolatedApp.close();
    }
  });

  it('preserves the health endpoint', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ status: 'ok' });
  });
});
