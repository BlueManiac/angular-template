---
name: update-project
description: 'Update or migrate a project derived from this Angular, Analog, Vite, Bun, Drizzle, Turso, Vitest, and Watchtower template. Use when asked to bring a downstream project up to date with the template, sync template changes, migrate an older template layout, or adopt template tooling and dependency updates while preserving application behavior. Takes the target project path as its argument.'
---

# Update a project from this template

The required argument is `<project-path>`. In clients supporting slash commands,
invoke with `/update-project /absolute/path/to/project`. Otherwise, ask the agent
to use the `update-project` skill with that path. Treat all invocation text after
the skill name as one project path, including paths containing spaces.
If the path is missing or ambiguous, ask for it before doing anything else.

The goal is to bring the target up to the current template revision, not to turn
the target back into a starter application. Preserve its features, branding,
business rules, deployment requirements, database history, and data.

## 1. Establish source, target, and ownership

- Locate the source template checkout containing this skill. For the repository
  layout, its root is three directories above this skill's directory. Resolve
  both source and target paths to their canonical absolute paths.
- Require two distinct Git working trees. Reject the template itself, a path
  inside its working tree, or overlapping source and target trees. Confirm that
  the supplied path is the target repository root; ask before substituting a
  different root.
- Use the local template checkout's committed `HEAD` as the update source.
  Record its path and full commit ID. Do not silently include uncommitted source
  changes. If source changes could affect the migration, ask whether to wait
  until they are committed or proceed using only committed content.
- If this skill was copied into the target or installed without the source
  checkout, ask for the source template checkout. Do not assume that the
  target's `origin` is the template or invent an upstream URL.
- Read the source and target repository instructions. Inspect their Git status,
  scripts, workspace layout, dependency manifests, patches, tool configuration,
  migrations, and documentation before proposing edits.
- Record existing target changes and the target `HEAD`. Never discard, stash,
  overwrite, or commit those changes automatically. Ask before changing a file
  where existing edits conflict with the migration.
- Keep migration artifacts under the target's `.agent/template-update/`, respect
  existing artifacts, and keep sensitive data out of reports. Do not expose
  credentials, database contents, or environment file values.
- Maintain a compact migration ledger there with source and target commit IDs,
  baseline results, approved decisions, and applicable updates. Track updates as
  pending, applied, deferred, or blocked, linking each to changed surfaces and
  validation evidence. Record blockers and reasons for deferral so interrupted
  migrations can resume without losing decisions. Mark an update applied only
  after its integration and relevant validation are complete.

## 2. Discover updates and validate the baseline

- Determine which template revision the target started from using available
  ancestry, recorded provenance, or verified matching historical files.
  Prefer a three-way comparison: old template, current template, and target.
  Account for moved or renamed files and older single-app layouts.
- Do not require common Git ancestry: projects created from a template may have
  independent history. If no reliable base can be established, explicitly say
  so, compare the current source and target by responsibility, and treat
  ambiguous differences as decisions rather than automatic replacements.
- Inventory all template-owned surfaces, not just dependencies: workspace
  layout and scripts; Angular/Analog entry points and routing conventions;
  compiler and bundler configuration; database connection and migration setup;
  Watchtower package, adapters, service identifiers, and app integrations;
  test setup; lint/style configuration; dependency patches; editor/workspace
  configuration (including `.vscode/` and `*.code-workspace` files); agent
  customizations; and applicable documentation.
- Distinguish template examples from downstream behavior. Do not add starter
  pages, remove target features, or overwrite target styling just because they
  differ. Carry forward template fixes that also apply to customized code.
- Before proposing a restructure, inventory runtime contracts: process and
  subprocess working directories, relative database and asset paths, environment
  loading, development ports, browser-storage origins, and deployment commands.
  Identify which paths resolve from the repository, workspace, or process cwd.
  Preserve these semantics across moves; ask before intentional changes,
  including stopping another project's server to retain the target's origin.
- Before editing, run the target's existing supported validation workflow.
  Inspect authoritative service state and ownership first. With Watchtower,
  use its configured check command, reuse live services, and read diagnostics.
  Do not start a second server or replace healthy watchers with one-shot checks.
  If Watchtower is absent, use the target's existing targeted checks.
- Missing dependencies may justify restoring them using the target's package
  manager and lockfile. Do not upgrade dependencies merely to obtain a baseline.
- Record passing checks, pre-existing failures, and blocked checks separately.
  Do not claim a healthy baseline when validation could not run.

## 3. Resolve specific migration decisions

Present a concise migration summary: source revision, detected target baseline,
validation results, proposed updates, behavior changes, and conflicts.

The update request authorizes applying all applicable template updates while
retaining target behavior. Do not ask whether to start the migration or request
blanket approval of its scope. Proceed when there are no unresolved decisions.

Ask only specific questions needed to resolve consequential choices, such as
customized-file conflicts, deployment/runtime compatibility, a workspace
restructure that changes runtime contracts, or database schema changes. Use the
question tool, one question at a time, with concrete choices and a recommended
option. Explain the tradeoffs.

Do not silently omit a difficult update or choose between incompatible behaviors.
If the user defers an update, record it explicitly as deferred, not completed.
If baseline validation is blocked, ask whether to resolve the blocker first or
proceed with that limitation before modifying the target.

## 4. Apply the agreed migration

- Work in the target, not the template. Read each owning feature before changing
  shared infrastructure. Integrate changes surgically using the established
  base when available; do not copy the entire template tree over the target,
  merge unrelated histories blindly, or use a forceful reset/checkout.
- Apply coherent groups of changes and preserve target-specific dependencies,
  scripts, compiler strictness, routes, environment contracts, and deployment
  settings. Update imports, exports, path aliases, scripts, discovery globs,
  patches, documentation, and tests together when moving files.
- Migrate applicable editor settings, tasks, launch configurations, and extension
  recommendations as part of tooling updates. Adjust workspace-relative paths
  such as ESLint working directories after a restructure. Merge by setting or
  named entry, preserving target-specific customizations rather than replacing
  entire editor configuration files.
- Use dependency versions and patches from the selected template revision as
  the reference, but resolve compatibility with target-specific packages.
  Regenerate the lockfile with the project's package manager after manifest
  changes; do not manually splice or blindly replace the target lockfile.
- After installation, verify actual resolved versions of coupled framework,
  compiler, and tooling peers, not just manifest ranges or install success.
  Confirm required patches were applied and inspect peer warnings. Resolve
  incompatible or stale resolutions using the package manager; add an explicit
  pin only when needed and explain it. Restart affected long-running tools when
  they retain old dependencies before trusting their validation results.
- Preserve feature-owned database schemas and the central append-only migration
  history. Never copy the template's database, rewrite applied migrations, or
  run migrations against a remote/production database without explicit approval.
  For agreed schema changes, generate and inspect new SQL, then follow the
  target's local migration workflow.
- For Watchtower upgrades, wire the package and every consuming integration.
  Handle service-name/state-path changes explicitly. Inspect saved ownership
  before recovery; a renamed service must not cause a duplicate live server.
  Reload or restart only affected processes, once per shared PID, following the
  repository's lifecycle rules. Preserve user-managed services where possible.
- Add or adapt regression tests for actual migration behavior. Do not weaken
  validation, swallow diagnostics, or remove tests to make the upgrade pass.
- If an unforeseen conflict changes the approved plan, stop and ask before
  making that decision. Do not commit or push unless explicitly requested.

## 5. Validate the migrated project and hand back decisions

- After each coherent edit group, use the target's prescribed incremental
  validation, starting with Watchtower's check command where configured.
  Verify current-revision results and discovered test counts, not only process
  liveness or successful on-demand compilation.
- Validate the Watchtower package independently when its code changes; app
  watchers do not certify package health. Use its own typecheck, lint, and
  affected tests, broadening for shared infrastructure changes.
- Compare failures with the recorded baseline. Fix migration regressions;
  report unrelated failures without quietly taking on unrelated work.
- Verify migrated behavior, not just compilation: routing, server/database
  boundaries, and relevant user flows. Use a real browser when needed, keeping
  browser observations distinct from required service health.
- Verify the inventoried runtime contracts after relocation, including actual
  subprocess cwd and local database path resolution where applicable. Account
  for original source, assets, and migrations at their new locations; verify
  applied migrations remain byte-identical and storage keys/formats remain
  compatible unless a change was explicitly approved. Record unavailable
  external dependencies and the behavior they leave unverified.
- When server code or production build paths change, perform the required final
  production build. Follow the target's server/build mutual-exclusion rules:
  do not build beside a live development server if prohibited. Coordinate any
  necessary interruption and inspect ownership first. If development and
  production share output paths or could overwrite artifacts, use this order:
  stop development, build, start and smoke-test the production artifact, stop
  the production process, then restore development and verify service health.
  Do not restart development between the build and production smoke test.
  Ensure expected services are restored even if validation fails. Report
  blocked validation rather than bypassing those rules.
- Inspect the final target diff for unintended deletions, lost customization,
  generated secrets, and scope drift. Verify persistent changes and clean up
  only temporary artifacts created during this migration.
- Report the exact source revision applied, changed areas, validation commands
  and results, preserved baseline failures, and every deferred or blocked update.
  Reconcile the ledger with the final diff and validation evidence; no applicable
  agreed update may remain pending or disappear from the report. Claim "fully
  updated" only when all applicable agreed updates are integrated and verified.
- After final validation, use the question tool for any remaining migration
  choices or follow-up actions, one at a time. Explain unverified behavior
  before asking for acceptance. Offer a commit only if appropriate; never
  interpret acceptance of validation as permission to commit or push.
