import { randomUUID } from 'node:crypto';
import Fastify, { type RouteShorthandOptions } from 'fastify';
import { z } from 'zod';
import { createCodexRunner, type TaskRunner } from './codex-runner.js';
import { registerTaskRoutes } from './tasks.js';

const userInput = z.object({
  name: z.string().trim().min(1, 'Name is required.').max(100, 'Name must be at most 100 characters.'),
  email: z.string().trim().toLowerCase()
    .max(254, 'Email must be at most 254 characters.')
    .pipe(z.email('Enter a valid email address.')),
});

type User = z.output<typeof userInput> & { id: string };

const jsonRouteOptions: RouteShorthandOptions = {
  errorHandler(error, _request, reply) {
    if (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' || error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
      return reply.code(400).send({ error: error.message });
    }

    return reply.send(error);
  },
};

export function buildApp(options: { runner?: TaskRunner } = {}) {
  const app = Fastify({ logger: true });
  const usersByEmail = new Map<string, User>();

  app.get('/health', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { status: 'ok' };
  });

  app.get('/users', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return Array.from(usersByEmail.values());
  });

  app.post('/users', jsonRouteOptions, async (request, reply) => {
    const input = userInput.safeParse(request.body);
    if (!input.success) {
      return reply.code(400).send({ error: input.error.issues[0].message });
    }

    const { name, email } = input.data;
    if (usersByEmail.has(email)) {
      return reply.code(409).send({ error: 'A user with this email already exists.' });
    }

    const user: User = { id: randomUUID(), name, email };
    usersByEmail.set(email, user);
    return reply.code(201).send(user);
  });

  registerTaskRoutes(app, jsonRouteOptions, options.runner ?? createCodexRunner());
  return app;
}
