# Project Principles

This template uses Angular with Analog, Vite, Bun, Drizzle, Turso and Vitest.

## Workspace Layout

- `apps/web/` owns the Angular application, dependencies, database, migrations, and app-local tool configuration.
- `packages/watchtower/` is an independent tooling package with its own validation commands.
- Root scripts expose only `build`, `check`, `dev`, and `stop`. `build` runs every app workspace's build script; `check`, `dev`, and `stop` forward to Watchtower in `apps/web/`. App builds use workspace-root `dist/<app>/`; web client, SSR, and Nitro outputs always go under `dist/web/`, including direct app builds. Run all other commands in their owning workspace, for example `bun run --cwd apps/web db:sql` or `bun run --cwd packages/watchtower test`.
- Run commands below from the repository root unless another working directory is explicitly stated. Root `bun run check`, `bun run dev`, and `bun run stop` correspond to `bun run --cwd apps/web watchtower`, `bun run --cwd apps/web watchtower:watch`, and `bun run --cwd apps/web watchtower:stop`. There is no root `watchtower` script.
- Unless explicitly workspace-relative, paths below such as `src/`, `drizzle/`, `.watchtower/`, and `.agent/` are relative to `apps/web/`.
- App Watchtower services validate the app only. Validate package changes from `packages/watchtower/` with its own commands; the app watchers do not certify package health.

## Architecture

- Organize application behavior by vertical feature slice under `src/features/`.
- Keep `src/app/pages/` thin: it owns URL structure and Analog wiring, not business behavior.
- Keep feature-specific schema, queries, validation, UI and tests together.
- Move code to `src/shared/` only after it is genuinely used independently by multiple features.
- Keep Watchtower tooling and its adapters under workspace `packages/watchtower/`, outside application source. Neither `apps/web/src/` nor `packages/watchtower/` may import the other; integrate through app-local tool configuration.
- Organize Watchtower runtime/protocol code in `core/`, standalone checks in `plugins/`, and Vite and Vitest integrations in `plugins-vite/` and `plugins-vitest/`. Colocate specs with their owning modules; keep standalone stress tooling in `tests/`. Keep its public library and CLI entry points at the Watchtower root.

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
- Watchtower package tests use its Node-only `unit` project; application tests use the Angular `component` project. Typecheck app and tooling with their separate TypeScript configurations.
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
- After schema changes, run `bun run --cwd apps/web db:generate`, inspect SQL, then run `bun run --cwd apps/web db:migrate`.
- Use `bun run --cwd apps/web db:sql -- "SELECT * FROM users"` for ad hoc queries against local `local.db`; pass bound parameters as a JSON array.
- Never rewrite an applied migration to represent a new schema change.

## Definition Of Done

A change is complete when its behavior works, feature boundaries remain clear, incremental validation is healthy, and server or build-path changes pass a final production build.

## Workflow

- Inspect the owning feature before changing shared or infrastructure code.
- Keep temporary artifacts created for agent work in `.agent/`.

## Runtime Validation

- Use `bun run check` from the repository root as the first validation step after an app edit. It starts missing configured services in the background, reuses live ones, waits for current results, and prints diagnostics directly for unhealthy services; read `diagnosticMessages` before inspecting files. Validate Watchtower package edits with its own commands, not app services.
- Use the registered typecheck, test, ESLint, and Stylelint watchers for routine app validation; do not run app-local `typecheck`, `test`, `lint`, or `stylelint` scripts as one-shot substitutes when their watchers are healthy.
- Use a dedicated subagent only to launch long-running watcher processes asynchronously and return immediately with the terminal ID or launch error. The subagent must not run status checks, poll service state, or wait for readiness.
- The main agent owns service-state inspection and all status checks, including root `bun run check`; its automatic startup is part of that command. Continue other work after a manual launch subagent returns; check watcher health from the main agent when validation is needed.
- Configure Watchtower plugins and external commands in `watchtower.config.ts`. Vite's plugin and Vitest's reporter remain separate tool integrations.
- Use root `bun run dev` for foreground output. It reuses live services and starts only missing services through the same background launcher and startup lock as `bun run check`, then follows `.watchtower/launcher.log`. It stays attached even when all services are reused; Ctrl+C stops all configured services, including reused ones. Normally use `bun run check` to recover missing services automatically; manual subset recovery from `apps/web/` uses `bun --watch node_modules/.bin/watchtower watch <names...>`. Never start a second live service.
- Watchtower shares one native source subscription and scheduling lifecycle. Bun runtime watch mode reloads its config and imported infrastructure; ordinary source edits use incremental plugin checks. Services with the same PID share a process: restart that PID once, not each service, and leave Vite/Vitest running. The launcher leaves external peers running when a child exits; stopping it intentionally shuts down remaining children.
- Use root `bun run stop` to stop all configured services and their registered launchers, whether started in the foreground or background. It serializes against startup, stops shared PIDs once, and escalates after a bounded graceful shutdown. It retains diagnostic state and logs.
- For an explicitly requested full service reset, inspect the registered service states, run `bun run stop`, then start `bun run dev`.
- A healthy status result means all five services are available and `ready`.
- If a service is degraded, fix its reported diagnostics. For missing, stale, or failed services, inspect ownership in its `stateFile` before recovery; the runner rejects duplicate live services. If recovery is blocked, report blocked validation instead of switching to one-shot checks. Do not treat Vite's on-demand compilation result as project-wide validation.
- Run the full production build once as final validation only when the change affects server code or the production build path. Otherwise, healthy incremental services are sufficient.
- Do not weaken strictness or introduce broad abstractions to bypass local problems.

## Watcher Stress Tests

- From the workspace root, run `bun run --cwd packages/watchtower stresstest` for all live-watcher regression scenarios, or pass case names to run a subset. Use `--help` to list cases; `--root` is not supported.
- The suite owns a tiny temporary TypeScript project and five real services on an ephemeral port. It requires no application or running app services and never modifies app files or app service state. Its isolated Vite instance is a test fixture, not a second app development server.
- Projects, reports and the exclusive run lock live in `packages/watchtower/.agent/watcher-stress/`. SIGINT and SIGTERM stop the test services. Successful runs remove their project; failed runs retain it for diagnosis. After a force kill, inspect the lock's PID and project, stop only that project's services, then remove that project and the stale lock. Never stop app services for stress-test cleanup.

## Services

- Treat `.watchtower/<service>/service.json` as authoritative before starting, stopping, restarting, or validating a registered service. Runtime state, check requests, launcher logs and locks live in `.watchtower/`; temporary agent artifacts stay in `.agent/`.
- `ready` means available with no blocking diagnostics; lint warnings are logged but do not degrade status. `degraded` means available with blocking diagnostics; `error` means the service failed. A fresh heartbeat confirms the recorded service is live.

### Development Server

- Never run more than one development server. Default to the user-managed service; start an agent-managed service with `AGENT_DEV_SERVER=1` only when no recorded service is live.
- Both root `bun run dev` and `bun run check` reuse the registered development server and start it only when missing through the shared background launcher. They can run in either order without duplicating live services; `dev` stays attached to the launcher output.
- Vite handles source and plugin changes through HMR or config reload. Restart only for an unhealthy, wedged, or deliberately reset service, after consulting state. Watchtower does not expose an HTTP restart endpoint.
- Do not run builds or start another server while the recorded service is `ready` or `degraded`.

### Browser Observations

- The optional `watchtowerClientPlugin` writes `.watchtower/vite-client/state.json`, separately from service health. Inspect its PID, heartbeat and per-page issues for browser-dependent tasks; it is not a sixth required service.
- Client status is `unknown`, `observed`, or `issues`. No current browser observation is `unknown`, never healthy; observation does not certify framework readiness or an application revision.
- Source changes, HMR and disconnects invalidate coverage. Existing pages cannot regain it through heartbeats or reconnects; a fresh document load is required. Navigation clears previous-route issues. Hidden/closed pages are removed and stale clients expire automatically.