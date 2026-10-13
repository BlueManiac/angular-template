# Background Validation For AI Development

This directory coordinates Vite and the typecheck, Vitest, ESLint, and Stylelint watchers.
They validate edits while the AI reads, reasons, and works, instead of starting
new validation processes after every change.

## Usage

From the project root:

```sh
bun run services:watch       # Start all five services when none is live
bun run services:status      # Check current validation results
bun run services:stresstest  # Opt-in watcher correctness and recovery tests
```

Keep one development server. Reuse healthy services and recover only missing or
unhealthy ones. For AI work, launch watchers in a launch-only subagent; the main
agent owns status checks. Read diagnostic details from the reported state file
when a service is not ready.

Use `bun run eslint:watch` and `bun run stylelint:watch` to launch individual lint
services. Custom typecheck, ESLint, and Stylelint commands use Bun's runtime
watch mode, so edits to their code or imported infrastructure restart that
watcher automatically. Application files still use the watcher's incremental
checks. One service exiting does not stop its peers; stopping the launcher
intentionally shuts down its remaining children.

## Savings

- **Time:** validation overlaps AI work. Long-lived processes avoid repeated
  startup, and Vite/TypeScript can reuse incremental compilation state.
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

Already-validated status checks measured **11-12 ms** on this template. This is
not the duration of validation itself. Overall session speedups and token savings
have not been benchmarked against an equivalent cold-command workflow.

## How It Works

Each service atomically publishes its status, diagnostics, PID, heartbeat, and
validated input revision to `.agent/<service>/service.json`.
[service-inputs.ts](service-inputs.ts) fingerprints relevant paths, sizes, and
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

The ESLint watcher retains per-file results after the initial project
scan. Added and edited files are linted individually; deleted files lose their
cached results. Unchanged failures and warnings remain visible. Configuration,
package or TypeScript configuration changes recreate ESLint and rescan the
project, since they can affect other files. A failed lint invocation also forces
a fresh full check on the next cycle.

Stylelint reads `stylelint.config.json` fresh on each cycle. It checks changed
CSS files, removes deleted files from its results, and preserves errors in
unrelated files. Configuration or package changes trigger a full CSS check.
Its diagnostics and revisions live separately in `.agent/stylelint/service.json`.

## Current Limits

- Full test validation remains the fallback for configuration or setup changes,
  added/removed files, changed test inventory, unknown/incomplete graph information,
  and unresolved run-level errors. A full run establishes the initial baseline.
- Initial lint validation and shared configuration changes still require a
  full-project scan; ordinary watched-file edits do not.
- Five persistent services consume memory and CPU. The benefit depends on how
  often validation would otherwise block development.