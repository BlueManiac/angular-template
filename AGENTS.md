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
- Put template bindings and directives before long static attributes.

## Styling

- Use component-scoped CSS via `styleUrl` and short semantic classes, not Tailwind utilities.
- Use Open Props tokens for spacing, typography, radii, borders and shadows.
- Define semantic theme colors in `src/styles.css`; use color tokens in components, not raw colors.
- Define shared breakpoints as `@custom-media` in `src/styles.css`; consume named queries such as `@media (--wide)`.

## TypeScript

- Preserve strict compiler settings and avoid `any`.
- Prefer inferred types from schemas, loaders and signals over duplicate DTOs.
- Narrow `unknown` values at untrusted boundaries.

## Testing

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

A change is complete when its behavior works, feature boundaries remain clear, incremental validation is healthy, and server or build-path changes pass a final production build.

## Workflow

- Inspect the owning feature before changing shared or infrastructure code.
- Keep temporary artifacts created for agent work in `.agent/`.

## Runtime Validation

- Use `bun run services:status` as the first validation step after an edit. It reports a compact summary for the development server, typecheck, test, ESLint, and Stylelint watchers, and waits for a pending status to settle.
- Use the registered typecheck, test, ESLint, and Stylelint watchers for routine validation; do not run `bun run typecheck`, `bun run test`, `bun run lint`, or `bun run stylelint` as one-shot substitutes when their watchers are healthy.
- Use a dedicated subagent only to launch long-running watcher processes asynchronously and return immediately with the terminal ID or launch error. The subagent must not run status checks, poll service state, or wait for readiness.
- The main agent owns service-state inspection and all status checks, including `bun run services:status`. Continue other work after the launch subagent returns; check watcher health from the main agent when validation is needed.
- Use `bun run services:watch` only when none of the five registered services is live. It starts Vite and all four watchers. If any service is live, inspect its state file and recover only missing or unhealthy services; start an individual watcher with `bun run typecheck:watch`, `bun run test:watch`, `bun run eslint:watch`, or `bun run stylelint:watch`, and start Vite with `bun run dev` only when no development server is live.
- Custom typecheck, ESLint, and Stylelint watchers use Bun runtime watch mode to reload their own code and imported infrastructure. Source edits remain handled incrementally by each watcher. The launcher leaves peer services running when one exits; stopping the launcher intentionally stops its remaining children.
- For an explicitly requested full service reset, inspect the registered service states, stop the existing services, then start `bun run services:watch`.
- A healthy status result means all five services are available and `ready`.
- If a service is missing, stale, degraded, or in `error`, inspect its `stateFile` and recover the service. If recovery is blocked, report that validation is blocked rather than silently switching to one-shot checks. Do not treat Vite's on-demand compilation result as project-wide validation.
- Run the full production build once as final validation only when the change affects server code or the production build path. Otherwise, healthy incremental services are sufficient.
- Do not weaken strictness or introduce broad abstractions to bypass local problems.

## Watcher Stress Tests

- Run `bun run services:stresstest` for all twelve live-watcher regression scenarios, or pass case names to run a subset. Use `--help` to list cases.
- This opt-in suite requires all five services to be healthy and temporarily modifies the home feature, its tests, the users tests and `tsconfig.json`. Do not edit these files during a run.
- Backups, reports and the exclusive run lock live in `.agent/watcher-stress/`. SIGINT and SIGTERM request cleanup; allow restoration to finish. After a force kill, restore affected files from the backups before removing `run.lock`.

## Services

- Treat `.agent/<service>/service.json` as authoritative before starting, stopping, restarting, or validating a registered service.
- `ready` means available with no blocking diagnostics; lint warnings are logged but do not degrade status. `degraded` means available with blocking diagnostics; `error` means the service failed. A fresh heartbeat confirms the recorded service is live.

### Development Server

- Never run more than one development server. Default to the user-managed service; start an agent-managed service with `AGENT_DEV_SERVER=1` only when no recorded service is live.
- Use `bun run services:watch` to start the development server and all four watchers together only when no registered service is live.
- Vite handles source and plugin changes through HMR or config reload. Restart only for an unhealthy, wedged, or deliberately reset service, after consulting state; run `bun run dev:restart` to request a loopback restart from the active Vite process. Restart activity is logged in `.agent/dev-server-control/history.jsonl`.
- Stale clients are removed automatically. Do not run builds or start another server while the recorded service is `ready` or `degraded`.