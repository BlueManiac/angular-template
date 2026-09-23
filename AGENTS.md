# Project Principles

This template uses Angular with Analog, Vite, Bun, Drizzle, Turso and Vitest.

## Architecture

- Organize application behavior by vertical feature slice under `src/features/`.
- Keep `src/app/pages/` thin: it owns URL structure and Analog wiring, not business behavior.
- Keep feature-specific schema, queries, validation, UI and tests together.
- Move code to `src/shared/` only after it is genuinely used independently by multiple features.

## Angular Conventions

- Use standalone components, zoneless change detection and signals.
- Prefer signal inputs, outputs, models and queries over decorator APIs.
- Use modern template control flow.
- Use Observables only for genuinely stream-oriented APIs.

## TypeScript

- Preserve strict compiler settings and avoid `any`.
- Prefer inferred types from schemas, loaders and signals over duplicate DTOs.
- Narrow `unknown` values at untrusted boundaries.

## Testing

- Default to targeted testing: run the smallest feature- or file-scoped test that covers the change first.
- Normal component tests use happy-dom and live beside their feature.
- Use Browser Mode only for behavior that depends on a real browser and is not reliably covered by happy-dom, such as focus or keyboard interactions, layout-sensitive DOM behavior, navigation, browser APIs, or browser-only libraries.
- Do not run Browser Mode for unit or component changes that happy-dom covers.
- Broaden to the full test suite only for shared test configuration, shared infrastructure, or cross-feature changes.
- Do not add tests for trivial route re-exports.

## Database

- Feature-owned tables belong in `src/features/<feature>/*.schema.ts`.
- Use Drizzle schemas as the database source of truth and discover them through the aggregate config.
- Keep feature queries near the feature that owns them.
- Keep connection and migration setup in `src/infrastructure/db/`.
- Keep `src/infrastructure/db/client.ts` schema-agnostic; do not manually register feature schemas there.
- Prefer standard Drizzle query-builder APIs with feature-local schema imports.
- Keep all migrations in the central append-only `drizzle/` history.
- After schema changes, run `bun run db:generate`, inspect SQL, then run `bun run db:migrate`.
- Use `bun run db:sql -- "SELECT * FROM users"` for ad hoc queries against local `local.db`; pass bound parameters as a JSON array.
- Never rewrite an applied migration to represent a new schema change.

## Definition Of Done

A change is complete when its behavior works, feature boundaries remain clear, incremental validation is healthy for the current workspace revision, and the final production build has no relevant errors.

## Workflow

- Inspect the owning feature before changing shared or infrastructure code.
- Keep temporary artifacts created for agent work in `.agent/`.

## Runtime Validation

- Use `bun run service:status` as the first validation step after an edit. It reports a compact summary for each registered service and waits for a pending status to settle. The command accepts one or more service names and reads `.agent/<service>/service.json` for each.
- When typecheck and test watcher services are available, validate the current iteration with one call: `bun run service:status dev-server-state typecheck test`. A healthy result means each watcher has successfully processed the current workspace revision.
- If a service is missing, stale, degraded, or in `error`, inspect its `stateFile` and recover or run the smallest relevant one-shot validation. Do not treat Vite's on-demand compilation result as project-wide validation.
- Run the full production build once as final validation, after incremental services are healthy and the task is otherwise complete.
- Do not weaken strictness or introduce broad abstractions to bypass local problems.

## Services

- Treat `.agent/<service>/service.json` as authoritative before starting, stopping, restarting, or validating a registered service.
- `ready` means available with no diagnostics; `degraded` means available with diagnostics; `error` means the service failed. A fresh heartbeat confirms the recorded service is live.

### Development Server

- Never run more than one development server. Default to the user-managed service; start an agent-managed service with `AGENT_DEV_SERVER=1` only when no recorded service is live.
- Vite handles source and plugin changes through HMR or config reload. Restart only for an unhealthy, wedged, or deliberately reset service, after consulting state; run `bun run service:restart` to request a loopback restart from the active Vite process. Restart activity is logged in `.agent/dev-server-control/history.jsonl`.
- Stale clients are removed automatically. Do not run builds or start another server while the recorded service is `ready` or `degraded`.