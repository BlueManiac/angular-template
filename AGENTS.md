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

## Agent Workflow

- Inspect the owning feature before changing shared or infrastructure code.
- Make small edits, run targeted tests, then typecheck and build when appropriate.
- Keep temporary artifacts created for agent work in `.agent/`.
- Inspect `.agent/issues.json` after relevant runtime or HMR changes.
- Do not weaken strictness or introduce broad abstractions to bypass local problems.

## Definition Of Done

A change is complete when its behavior works, feature boundaries remain clear, relevant tests pass, strict types pass, and no relevant runtime or build errors remain.