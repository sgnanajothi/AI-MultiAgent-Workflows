# AI Multi-Agent Development Platform

An npm-workspaces monorepo for a React dashboard and a Fastify API. The dashboard starts local Codex CLI development runs and tracks their execution and approval. The sidebar also opens the Users page and API health view.

## Local development

Use Node.js 22.12 or newer and the bundled npm. From the repository root, run:

```sh
npm install
npm run dev
```

Open http://127.0.0.1:5173 for the dashboard. The API listens on http://127.0.0.1:3000 and serves `GET /health` with HTTP 200 and `{"status":"ok"}`. Vite proxies API requests to the backend.

## Workspace commands

| Command | Purpose |
| --- | --- |
| `npm run dev:frontend` | Start only the Vite development server |
| `npm run dev:backend` | Start only the Fastify API in watch mode |
| `npm run typecheck` | Check TypeScript in both workspaces |
| `npm test` | Run the frontend and backend Vitest suites |
| `npm run build` | Build both workspaces into their respective `dist/` directories |
| `npm run start:backend` | Run the compiled API after building |
| `npm run preview:frontend` | Preview the compiled dashboard at http://127.0.0.1:4173 |

To preview the complete build, run the last two commands in separate terminals after building. When hosting the frontend outside Vite, route same-origin requests to `/health`, `/users`, and `/tasks` and its subpaths to the backend.

## Development tasks

Install Git and Codex CLI (the runner targets CLI 0.171.0), and run `codex login` to sign in with ChatGPT before starting the backend. On native Windows the runner requires the **MXC sandbox** for restricted filesystem reads. It discovers `codex.exe` directly or in the npm installation. Set `CODEX_EXECUTABLE` to an absolute native executable path if discovery fails. Install the project's npm dependencies before creating a task.

Submit a title and requirements to start a run. Each run snapshots the current application files, role definitions, and installed dependencies into a fresh local Git repository. The dashboard shows the snapshot path, available CLI logs and agent results, and exit codes from separate sandboxed typecheck, test, and build commands. The permission profile limits access to the snapshot and required runtimes, protects Git metadata, and denies command network access and permission escalation. The runner checks workspace write access and Git and source-repository restrictions before sending the task to Codex.

Successful runs wait for **Approve task**. Approval records a dashboard state change. Apply reviewed edits from the displayed workspace yourself. The runner creates zero commits and never pushes. **Cancel task** stops the active run. If Windows cannot confirm that the process tree stopped, the run reports a failure. One run is active at a time, with a 30-minute timeout. Task records and logs are in memory and reset when the API restarts. Snapshot directories remain on disk for inspection.

The backend is intended for trusted local use. Submitted requirements and relevant project context are processed by the signed-in Codex service. Tool commands have no network access. The runner requests the repository's configured roles, and the dashboard displays real subagent thread events when the CLI provides them. Codex CLI 0.171.0 does not include role identity in those JSONL events.

Pending → Planning → Running → Testing → Reviewing → Awaiting Approval → Completed

| Request | Response |
| --- | --- |
| `GET /tasks` | HTTP 200 with tasks, newest first |
| `POST /tasks` with `{ "title": "...", "requirements": "..." }` | HTTP 201 with the new task and a running job |
| `GET /tasks/:id` | HTTP 200 with the task and its history |
| `PATCH /tasks/:id/status` with `{ "status": "completed" }` | HTTP 200 after explicitly approving a task awaiting approval |
| `POST /tasks/:id/cancel` | HTTP 202 with the task marked as cancelling |

Runs can also enter `cancelling`, `cancelled`, or `failed`. Invalid input, unknown tasks, and invalid lifecycle operations return HTTP 400, 404, and 409 respectively, with an `error` message.

## Users API

| Request | Response |
| --- | --- |
| `GET /users` | HTTP 200 with an array of users in creation order |
| `POST /users` with JSON `{ "name": "Ada Lovelace", "email": "ada@example.com" }` | HTTP 201 with the created user |

Each user has an `id` (a server-generated UUID), `name`, and `email`. The API trims names and emails, lowercases emails, and rejects invalid input with HTTP 400 or duplicate email addresses with HTTP 409. Validation and duplicate errors return an `error` message. Users are stored in memory and reset when the API restarts.

## Repository layout

- `frontend/` contains the React dashboard and Vite configuration.
- `backend/` contains the Fastify server and API routes.
- The root `package-lock.json` covers both workspaces.
