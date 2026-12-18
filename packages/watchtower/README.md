# Watchtower

Watchtower is a local, library-style runner for background validation. Typecheck,
ESLint, and Stylelint are plugins sharing one process, one native source
subscription, scheduling, state publication, and heartbeat. Vite's isolated
plugins and Vitest's tool-integrated reporter remain separate; Watchtower's
launcher manages their commands, not their internal watching.

## Workspace Package

Watchtower is the private Bun workspace package `@angular-template/watchtower`.
It lives under `packages/watchtower/` in the application workspace.
Its [manifest](package.json) owns its runtime dependencies, public exports, CLI
binaries, and development commands. The application references it with
`"@angular-template/watchtower": "workspace:*"` in the [web app manifest](../../apps/web/package.json). Run
`bun install` from the workspace root to link the package and its binaries.

App-local configuration consumes package exports rather than relative implementation
paths:

```ts
import { defineConfig, snapshotInputs } from '@angular-template/watchtower';
import { typecheckPlugin } from '@angular-template/watchtower/plugins/typecheck';
import { watchtowerServerPlugin } from '@angular-template/watchtower/vite/server';
import TestServiceReporter from '@angular-template/watchtower/vitest';
```

The package exports TypeScript source for Bun and Node's native type stripping
(Node 22.18+). Internal runtime imports use explicit `.ts` extensions so Node can
resolve them when Vite and Vitest load configuration outside their bundlers.
`erasableSyntaxOnly` keeps the package compatible with native type stripping;
there is no generated build output to keep synchronized during development.
Vite and Vitest are optional peers required only by their respective adapters.

From this directory, `bun run typecheck`, `bun run lint`, and `bun run test`
validate the package independently of the application. Its compiler, lint, and
test configurations do not inherit application configuration. The Angular
regressions use the development dependency and patch declared in this manifest;
Bun workspaces also register that patch in the root manifest.

The stress CLI is self-contained: run `bun run --cwd packages/watchtower stresstest`
from the workspace root, or invoke `watchtower-stresstest` from any directory.
It creates a tiny vanilla TypeScript project under this package's
`.agent/watcher-stress/`, using package-owned dependencies and five real services:
TypeScript, ESLint, Stylelint, Vite, and Vitest. No web app, Angular runtime,
existing services, or fixed port is required. It never reads or modifies app
source, configuration, or service state. Add case names to select a subset, or
`--help` to list cases. The former `--root` option is rejected.

The 14 cases cover unrequested type errors, module/test discovery, type/lint/style
and transform errors, assertion/collection failures, persistent failures across
unrelated edits, invalid configuration, missing imports, deletion/recreation,
edit storms, and convergence to the latest revision. They check recovery and
stable service PIDs. A minimal Vite fixture exercises the server adapter's
compilation lifecycle with real module transforms; Angular-specific compiler
behavior remains covered by the colocated Angular adapter tests.

The runner stops only its own services on completion or SIGINT/SIGTERM. Successful
runs remove their temporary project; failures retain it and print its location.
Reports and an exclusive `run.lock` stay under `.agent/watcher-stress/`.
After a force kill, inspect the lock's PID and project, use the package CLI's
`stop` command from that project, and remove only the abandoned project and lock
after its services have stopped. No app files need restoration.

Vite adapters live in `plugins-vite/`; the server integration is
[vite-server-plugin.ts](plugins-vite/server/vite-server-plugin.ts), exported
as `watchtowerServerPlugin`. Its registered service is `vite`, with state and
check requests under `.watchtower/vite/`.
Plugin identifiers match runtime directories: `vite` for the server
adapter and `vite-client` for the optional browser adapter.

Vitest's reporter registers the `vitest` service and publishes its state and
check requests under `.watchtower/vitest/`. Pass `serviceName` to register an
independent test service, such as `vitest-browser`; each reporter owns its results,
input revisions, heartbeat, and check subscription.

## Persistent Browser Tests

The template configures `vitest-browser` as an opt-in external service. From the
repository root, run:

```sh
bun run check vitest-browser
```

Install the managed Chromium runtime once with
`bun run --cwd apps/web test:browser:install`. The first check starts
`test:browser:watch` with Playwright and headless Chromium. Vitest reuses the
managed browser for affected-test reruns; no default-browser tab is opened or
required to stay visible. Repeating the check reuses the live service and waits
for current results, with failures and test counts reported separately from
component tests. No app development server is needed. One-shot `test:browser`
remains available for CI.

Restarts close the managed browser and create a new runner session.
Global styles used outside the test import graph
(for example through PostCSS) must be included in `test.forceRerunTriggers`; the
app config includes `src/styles.css`.

An external service with `autoStart: false` is excluded from default `check`,
`status`, and `up` startup/reporting. Select it explicitly to validate it; selected
checks start only the requested services. Default app validation remains the five
standard services and does not start browser tests. Once started, the browser
watcher continues reacting to edits independently of those default checks.
`stop` and Ctrl+C in foreground `up` stop all configured services, including
opt-in services. For another consuming project, declare its browser-watch command,
input snapshot, and a reporter with the matching `serviceName`.

## Browser Observations

The optional [vite-client-plugin.ts](plugins-vite/client/vite-client-plugin.ts)
exports `watchtowerClientPlugin(accepts)`. Add it to Vite's serve-only plugins independently
of `watchtowerServerPlugin`. It injects and transpiles a browser observer without
adding tooling files to the application compiler. The app's Vite config enables it
for development only; production has no observer injection.

The adapter's [browser-status.ts](plugins-vite/client/browser-status.ts) exports
`reportBrowserObservations`. Register it in `watchtower.config.ts` with
`statusReporters: [reportBrowserObservations]` to include browser output in readable
`check` and `status` results. The app config does this independently of Vite's
observer injection. Core invokes configured reporters with the project root and
generic service names/PIDs; it has no browser-state path, schema, or plugin imports.
With no reporters configured, output includes only required services. Reporters
are not called for `--json` output and do not contribute to service readiness.

Reports are advisory and live separately in `.watchtower/vite-client/state.json`:

- `unknown`: no current, observed page context is available.
- `observed`: a current page context was sampled with no captured issues.
- `issues`: a current observed page has browser errors, console errors, or
  unhandled rejections. Console warnings are not blocking issues.

Each document has a new session ID and an immutable server/source generation,
retained across observer reinstallation. Navigation advances a document-lifetime
sequence and clears prior-route issues. Source changes and
HMR invalidate observations; existing pages cannot adopt the next generation.
A fresh document load is required. Connection loss also requires a fresh load;
reconnects and heartbeats establish liveness only, not renewed coverage.
Hidden/closed pages are removed, and clients expire after 45 seconds without reports.

A single publisher serializes state across plugin reloads and replaces old
subscriptions and timers. Middleware-only Vite instances do not publish client state.

Check the state PID and heartbeat before trusting saved observations. No browser
means `unknown`, not healthy. Page sampling is not framework readiness, whole-app
coverage, or certification of an application revision. This file never affects
`vite` or becomes a sixth required service: `watchtower` still requires
only the existing five services. Readable `check` and `status` output includes
the current observed routes and captured issue details separately from service health.
Missing, malformed, expired, invalidated, or dead-server observations report `unknown`;
when the Vite service is included, the browser publisher must match its PID.
Browser observations do not affect the required-service count or command exit code.
Inspect the optional state explicitly for additional context when the task depends
on browser behavior.

## Layout

[`tsconfig.json`](tsconfig.json) owns the package's strict compiler settings and
Node.js types. [`tsconfig.spec.json`](tsconfig.spec.json) adds its colocated tests.

- `index.ts`: public library exports; `cli.ts`: configuration and command routing.
- `core/`: runner, launcher lifecycle, contracts, input snapshots, state, and status.
  Windows and POSIX process spawning and shutdown live in `processes-windows.ts`
  and `processes-posix.ts`; the launcher owns shared registration and logging.
- `plugins/`: standalone TypeScript, ESLint, and Stylelint checks.
- `plugins-vite/`: `server/` for the server plugin and Nitro diagnostics, `client/` for the browser plugin/protocol/observer, and `angular/` for the compilation adapter.
- `plugins-vitest/`: Vitest reporter integration.
- `tests/`: the opt-in live-watcher stress harness. Node specs live beside their owning modules.

Runtime output stays in `.watchtower/`; temporary test artifacts stay in `.agent/`.
Standalone checks print their initial status once. Subsequent successful checks
are quiet; unhealthy statuses, diagnostics, and warnings remain visible.

## Application Boundary

All validation infrastructure, protocol helpers, reporters, patches, and Vite
adapters live here, not in `src/`. Neither application modules nor Watchtower
modules import the other; ESLint enforces both directions. App-local Vite, Vitest,
package, and Watchtower configuration files own integration. The development-only
client observer is served by the Vite adapter, not imported by application code.

The app's `tsconfig.json` checks the app and its database config;
`tsconfig.watchtower.json` checks app-local tool integrations. Its registered
typecheck plugin aggregates these app programs, not the package's programs.
The package's own configurations check Watchtower and its tests independently.
Public export compatibility and
the package's own import restrictions are tested inside Watchtower. Package tests use its own
Node-only `unit` project. The app uses happy-dom `component` tests.
Run validation commands in each owning workspace;
the root exposes only the all-apps build and web Watchtower lifecycle commands.
Vite watch subscriptions ignore `.agent/` fixtures and `.watchtower/` runtime
files to avoid tool-test reloads and state-write feedback loops.

## Usage

From the workspace root, app commands forward to `apps/web/`:

```sh
bun run check                 # Start missing services, then report status
bun run dev                   # Reuse/start services and follow their output until Ctrl+C
bun run stop                  # Stop registered services and their launchers
bun run check -- eslint stylelint
bun run check -- --json        # JSON Lines for scripts and structured diagnostics
bun run --cwd packages/watchtower stresstest  # Self-contained regression suite
```

Status defaults to a compact ready-count summary and one line per service, with
the development URL included. Unhealthy services also print their state path,
PID, errors and diagnostics. Pass `--json` to `check` or `status` for the original
JSON Lines records, including heartbeat and revision-check details. JSON output
remains service-only; advisory browser observations appear only in readable output:

```text
5/5 services ready
  ...
2 browser clients connected
  OK       /weather
  UNKNOWN  /users
```

The `Browser` section counts fresh registered visible page sessions, including
clients whose observation coverage is invalidated; it does not count every Vite
WebSocket connection. Expired clients are excluded. A missing, invalid, stale,
or mismatched publisher reports `browser client count unknown`, not zero.
Routes are grouped across clients: `OK` means all clients for that route have
current observations without captured issues; `UNKNOWN` means coverage is
incomplete or invalidated; `ISSUES` means a current observation captured errors.
`ISSUES` takes precedence and prints issue kinds, messages, repetition counts,
and available stacks. These advisory labels do not affect service health or
claim that application behavior or layout has been tested.

The Angular dependency patch normalizes relative and slash-prefixed include globs
for discovery and add/remove events. Vitest transforms refresh missing compiler
output before collecting newly added files, rather than relying on a debounced
filesystem callback. The colocated Angular adapter tests cover compiler discovery
and add/remove behavior independently of application features.

Background Angular compilations report whole-program errors before acknowledging
their input revision, including components that have never been requested by a
browser. JavaScript emission remains lazy. Declaration files and generated
typecheck shims are excluded from the diagnostic scan. The
Angular adapter tests cover reporting unrequested template diagnostics. The generic
stress suite checks whole-project type diagnostics and real Vite transform failures
without depending on Angular or any consuming application.

Keep one development server. Reuse healthy services and recover only missing or
unhealthy ones. For AI work, launch watchers in a launch-only subagent; the main
agent owns status checks. Unhealthy status records include `diagnosticMessages`
directly, preserving structured test/Vite diagnostics as well as lint strings.
The existing numeric `diagnostics` field is retained. Timeout/error records also
include saved diagnostics when available.

For a missing subset, run `bun run watchtower <names...>` from the app directory.
Never start another instance of a live service; the runner checks registered PIDs
and rejects duplicates.

Normally `bun run watchtower` handles missing services automatically and exits
after reporting results. It starts a detached launcher for only the missing
services, with output in `.watchtower/launcher.log`. A startup lock prevents
concurrent status commands from duplicating services. Live degraded or stale
services are reported, not silently restarted. Existing processes retain their
PIDs; environment variables such as `AGENT_DEV_SERVER` are inherited.
Starting a fresh session with no configured services running clears the previous
launcher log under the startup lock. Attaching to live services or recovering
only a missing subset preserves the current session's output.
From `apps/web`, use `bun ../../packages/watchtower/cli.ts status` for inspection
without automatic startup.

Managed `check`, `up`, `start`, and `watch` startup share this lock and can run
in either order or concurrently. The lock does not coordinate independently
started processes.
`watchtower:watch` starts only missing services through the same background
launcher, then stays attached to `.watchtower/launcher.log`, including when every
service was already running. It prints up to the last 16 KiB of output before
streaming new stdout and stderr from those launchers. No services are restarted
just to attach. Ctrl+C (or SIGTERM) stops all configured services and their
registered launchers, including reused services.
Repeated interrupts forwarded by nested package scripts do not interrupt shutdown;
the foreground command keeps handling signals until cleanup completes.

Background launchers default to `FORCE_COLOR=1` so tools retain ANSI colors when
writing to the shared log; the foreground follower preserves those sequences.
Explicit `FORCE_COLOR` and `NO_COLOR` settings are inherited unchanged, and
`TERM=dumb` does not enable colors automatically. Existing services need a restart
to pick up this environment change; attaching cannot restore colors absent from
their logs.

Output from services launched outside Watchtower cannot be captured retroactively;
those processes retain their original terminal output. Watchtower-managed
services use the shared log in either startup order. An attached command exits
when all configured services have stopped; one service exiting leaves the others
running and their output visible.

`watchtower:stop` shuts down all configured services regardless of which startup
command launched them. It shares the startup lock, deduplicates service PIDs,
and uses `.watchtower/launchers/` ownership records to stop launcher child trees.
On Unix it allows five seconds for graceful shutdown before forcing termination.
On Windows it force-stops recorded trees only if their PIDs still refer to
processes that predate the ownership record. On startup, a PID that belongs to
a newer process does not prevent the service from restarting. Bun checks process
creation times through the Windows API; Node uses PowerShell for the same check.
If a PID is
skipped, check its ownership before stopping anything manually. Repeated stop calls are safe;
diagnostic state and logs are retained. A subsequent `watchtower` or
`watchtower:watch` starts the services again.
Successful shutdown lists each previously live service with its PID and any live
launchers stopped. If none were running, it reports `nothing to stop` instead of
claiming services were stopped. Shared service PIDs are still signaled only once.

The normal three plugins share a PID. They watch application inputs for
incremental checks, not Watchtower's own source. A process restart restarts all
plugins in that process, not Vite or Vitest; ordinary diagnostic failures stay
isolated and recover on subsequent relevant edits. Restart Watchtower to load
changes to its code or to `watchtower.config.ts`.
Windows background services do not open console windows; use `bun run dev` to
follow their output in your current terminal.
External command changes take effect when the launcher is restarted. One child
exiting does not stop external peers; stopping a background launcher intentionally
shuts down only the child process trees it started. Stopping the foreground
`watchtower:watch` command instead shuts down all configured services.

## Configuration And Plugins

Edit [watchtower.config.ts](../../apps/web/watchtower.config.ts), using the typed
`defineConfig` export from [index.ts](index.ts).
`plugins` selects standalone checks; `externalServices` supplies named commands
and their input snapshots. `debounceMs`, `heartbeatMs`, and additional `ignore` paths configure the
shared runner. Run it from the configured project root.

A plugin has a unique `name` and a `check(context)` function returning
`diagnostics`, optional `warnings`, and an optional explicit status. The context
contains the root, current input snapshot, changed files (including deletions),
and whether a full initial/recovery check is needed. Checks are serial per plugin
and run independently across plugins. Edits received during a check schedule a
follow-up if the input revision changed. Exceptions publish an error for that
plugin without stopping its peers. Optional `dispose()` releases plugin resources.

Checks may also return an optional `summary` string. It is persisted in service
state and JSON status output, and appended to the readable service line alongside
any server URL. Whitespace is collapsed so each service remains on one line.
Older services without a summary keep their existing output. Typecheck reports
configured project counts; ESLint and Stylelint report tracked file counts and
any warnings. Vitest reports discovered test counts, outcomes, and test file counts,
retaining totals for unchanged files across incremental reruns and removing deleted
files. These totals describe the tracked suite, not just the latest rerun.

Every plugin and external service declares `snapshot(root)` to identify its
relevant files and revision. Status uses that same callback; there are no implicit
service-name defaults. Optional `accepts(file)` routes native source events cheaply.
Without it, the runner checks membership in the previous and current snapshots,
including newly created or deleted inputs. Accepted paths must cover all snapshot inputs.

Project input selection belongs to root configuration files. Standalone factories
receive an explicit `inputs` definition from Watchtower's config. Vite and Vitest
export their input definitions and snapshot callbacks from their own configs;
Watchtower imports those callbacks for its external service declarations. Neither
tool config imports standalone plugin construction.
Vite tracks application files, public assets, its configuration, and runtime Vite
adapters, excluding specs and unrelated Watchtower tooling. Typecheck, ESLint, and
Vitest still validate Watchtower source and tests. Stylelint tracks application CSS
and its configuration inputs rather than the tooling tree.
The browser adapter receives its source matcher, and Vitest receives the TypeScript
configuration paths and eligibility predicate for incremental test coverage.
[core/input-revisions.ts](core/input-revisions.ts) only provides generic
`inputMatches`/`snapshotInputs` helpers and the check-request protocol. A definition
supplies directories, explicit files (including missing files), and an optional
matcher; core does not know plugin names, configuration filenames, or source layout.

The exported `startWatchtower(config)` returns a runner with async `close()` for
library use. `runWatchtower(config)` additionally installs CLI shutdown handlers.
The built-in TypeScript plugin accepts `{ inputs, tsconfig: 'path/to/config.json' }`
or an array of configuration paths, retaining an independent builder for each.
Stylelint receives `{ inputs, configFile, files }`; ESLint receives `{ inputs }`.
The Vite server receives a snapshot callback; Angular compilation activity receives
the matching revision callback. Root Vitest config creates the configured reporter
only for `--watch`; ordinary test runs do not publish registered service state.

The source backend is `@parcel/watcher`, a native recursive subscription with
ignored dependency/output/artifact directories. Plugins own no filesystem
watchers. Small per-service `check.json` control subscriptions remain separate
from source watching; Vite/Vitest retain their tool-native watchers. Source events
are filtered before debouncing, avoiding repeated snapshots for irrelevant edits.
This reduces standalone source subscriptions and processes from three to one;
backend throughput relative to Chokidar has not been benchmarked.

## Savings

- **Time:** validation overlaps AI work. Long-lived processes avoid repeated
  startup, and Vite/TypeScript can reuse incremental compilation state. The
  TypeScript plugin reuses an incremental semantic builder and unchanged source
  files without a separate TypeScript filesystem watcher.
- **Tokens:** compact status summaries replace repeated dev-server and Vitest
  logs in the AI context. Quiet successful commands offer less scope for savings.
- **Builds:** incremental development checks avoid unnecessary full rebuilds.
  They do not replace the final production build for server or build-path changes;
  stop Vite before running that build.
- **Tests:** local edits reuse Vitest's importer graph to run affected tests rather
  than the whole suite. A live failure/recovery probe produced three one-file runs,
  with no full-suite rerun requested by status.
- **Lint:** ordinary edits reuse ESLint and check only changed files, retaining
  unrelated results. Live edit and recovery probes used seven one/two-file checks
  without a full-project rescan. Stylelint runs independently and retains
  per-file CSS results; TypeScript edits do not schedule CSS checks and CSS
  edits do not schedule ESLint checks.

Matching validated status results return without a fixed quiet-period delay.
The config and its imports are loaded for status too. Overall session speedups
and token savings have not been benchmarked against a cold-command workflow.

## How It Works

Each service atomically publishes its status, diagnostics, PID, heartbeat, and
validated input revision to `.watchtower/<service>/service.json`.
[core/input-revisions.ts](core/input-revisions.ts) fingerprints relevant paths, sizes, and
nanosecond modification/change timestamps; it does not hash file contents.

The status command checks process health and compares the recorded revision with
current inputs. Matching completed results return immediately, without a fixed
quiet-period delay. Changed inputs request a check through `check.json` in the
existing service process. Pending or outdated validation waits for a completed,
matching result, with a bounded timeout. Exit code zero requires all five services
to be available and ready.

The test reporter retains per-file input snapshots and unrelated test failures.
A partial run can acknowledge the current revision when it covers every affected
test identified by Vitest's importer graph. Status requests target that same set;
known changes without test dependents need no rerun. Filtered test lines do not
certify coverage.

The ESLint plugin retains per-file results after the initial project
scan. Added and edited files are linted individually; deleted files lose their
cached results. Unchanged failures and warnings remain visible. Configuration,
package or TypeScript configuration changes recreate ESLint and rescan the
project, since they can affect other files. A failed lint invocation also forces
a fresh full check on the next cycle.

Stylelint reads `stylelint.config.json` fresh on each cycle. It checks changed
CSS files, removes deleted files from its results, and preserves errors in
unrelated files. Configuration or package changes trigger a full CSS check.
Its diagnostics and revisions live separately in `.watchtower/stylelint/service.json`.

## Current Limits

- Full test validation remains the fallback for configuration or setup changes,
  added/removed files, changed test inventory, unknown/incomplete graph information,
  and unresolved run-level errors. A full run establishes the initial baseline.
- Initial lint validation and shared configuration changes still require a
  full-project scan; ordinary watched-file edits do not.
- Five logical services still consume memory and CPU, now in three validation
  processes by default (plus the launcher). The benefit depends on how often
  validation would otherwise block development.
- Ignore rules exclude `node_modules`, `.git`, `.agent`, `.watchtower`, and `dist` from source
  events. Dependency upgrades require fresh tool processes; control requests
  recover missed events but do not unload cached dependency modules.