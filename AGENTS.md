# Repository guidance

- Run npm commands from the repository root. Use `npm install --workspace frontend` or `npm install --workspace backend` when adding a workspace-specific dependency.
- Keep React and browser code in `frontend/` and Fastify and server code in `backend/`. Each workspace has a strict TypeScript configuration.
- Verify changes with `npm run typecheck` and `npm run build`. For API changes, run the server and check `GET /health` on port 3000.
- Keep the root lockfile with dependency changes. Leave generated output and local environment files out of version control.
- Add application agent functionality only when explicitly requested. Keep external model API keys and paid services out of this repository.
- Obtain explicit user approval before any commit, push, or destructive command. This applies to the main orchestrator and every specialist.

## Codex orchestration

1. Inspect the working tree and identify the affected files and dependencies. Delegate independent work to the native `frontend`, `backend`, `testing`, or `reviewer` roles as appropriate. Keep delegation with the main orchestrator.
2. Give each editing agent an explicit file list, expected outcome, and validation checks. Assign each file to one writer at a time, including the orchestrator. Run tasks in parallel only when their write scopes are disjoint and their dependencies are ready. Wait for the current writer to finish before reassigning a file.
3. Keep React and browser changes with the frontend specialist and Fastify/API changes with the backend specialist. Agree on the API contract before dependent work begins. Assign test files and test configuration to the testing specialist. Handle shared manifests and the lockfile centrally.
4. Collect each specialist's changes, validation results, and blockers. Inspect the combined diff and ask the read-only reviewer to examine the integrated result when review is in scope. Route fixes to the file owner or take over after that agent finishes.
5. Run the applicable tests, `npm run typecheck`, and `npm run build` on the integrated result. For API changes, check `GET /health`. Summarize what each specialist contributed, the validation results, and any remaining issues.
