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
- Browser tests cost more to write and run; use them only when happy-dom cannot reliably verify the behavior: layout/scrolling, native focus and keyboard behavior, real navigation, or browser-only APIs and libraries.
- Keep business logic, state changes, ordinary clicks, and rendered-content assertions in unit/component tests. Do not duplicate that coverage in Browser Mode; test only the browser-dependent interaction there.
- For routine browser validation, use `bun run check vitest-browser` to start or reuse its persistent headless Chromium watcher, including for changes to specific test files. It needs no browser tab. Do not launch a separate `test:browser` process; reserve one-shot browser runs for CI or explicit user requests.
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

A change is complete when its behavior works, feature boundaries remain clear, and incremental validation is healthy.

## Workflow

- Inspect the owning feature before changing shared or infrastructure code.
- Keep temporary artifacts created for agent work in `.agent/`.

## Documentation

- Document how the project works, not how it changed. Keep change history in commits and pull requests. A code change does not automatically need a documentation change.
- Keep READMEs focused on purpose, setup, supported workflows, configuration, and important user-facing limitations or compatibility changes.
- Keep agent instructions focused on durable project conventions, boundaries, and non-obvious safety or validation rules. Do not turn them into a feature inventory or a record of past fixes.
- Put implementation details and regression examples in code and tests; put fix summaries, investigation history, and validation results in commit messages, pull requests, or the task handoff, not permanent project docs.
- Update existing documentation when its contract changes. Keep detailed package guidance with the owning package and link to it rather than duplicating it elsewhere.
- Before adding a paragraph, ask whether a future reader needs it to make a decision or complete a task. Omit incidental rendering details, routine framework behavior, transient warnings, and one-off workarounds unless they require ongoing action; document actionable workarounds with their removal condition.

## Runtime Validation

- After an app edit, run `bun run check` from the repository root. It starts missing services, reuses live ones, and waits for current results, including when selecting `vitest-browser`. Run checks directly without sleeps or output filtering; report failures as shown. Healthy default validation means all five services are available and `ready`.
- Use the live typecheck, test, ESLint, and Stylelint watchers for routine app validation, not duplicate one-shot checks. On-demand Vite compilation is not project-wide validation. Report blocked checks rather than bypassing or weakening them.
- Validate Watchtower package changes separately with `bun run --cwd packages/watchtower typecheck`, `lint`, and `test`.
- Use root `bun run dev` for foreground logs and `bun run stop` to stop configured services. Ctrl+C in `dev` also stops all configured services, including reused ones.
- Before service recovery, inspect ownership, PID, and heartbeat in `.watchtower/<service>/service.json`. Reuse user-managed services; never start a second app development server. Let HMR/config reload handle normal edits; restart only affected unhealthy services, once per shared PID.
- For an explicitly requested full reset, inspect ownership, run `bun run stop`, then `bun run dev`.
- Keep Watchtower running for routine validation, including server and build-path changes. Leave production builds to CI unless the user explicitly requests a local build. For a requested local build, stop app services before building and restore them afterward; never build alongside a live app development server.
- For browser-dependent work, inspect `.watchtower/vite-client/state.json` separately from service health. Missing observations are unknown, not healthy; load a fresh document after source changes or disconnects.
- See the [Watchtower README](packages/watchtower/README.md) for configuration, service lifecycle, recovery, browser observations, and stress-test cleanup.