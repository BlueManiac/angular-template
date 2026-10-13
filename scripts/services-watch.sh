#!/usr/bin/env bash

set -uo pipefail

pids=()

shutdown() {
  local status="$1"
  trap - INT TERM
  for pid in "${pids[@]}"; do
    kill -- "-$pid" 2>/dev/null || true
  done
  wait "${pids[@]}" 2>/dev/null || true
  exit "$status"
}

trap 'shutdown 130' INT TERM

setsid bun dev & pids+=("$!")
setsid bun --watch src/infrastructure/agent/typecheck/typecheck-watcher.ts & pids+=("$!")
setsid ./node_modules/.bin/vitest --project unit --project component --watch --reporter default --reporter ./src/infrastructure/agent/test/test-service-reporter.ts & pids+=("$!")
setsid bun --watch src/infrastructure/agent/eslint/eslint-watcher.ts & pids+=("$!")
setsid bun --watch src/infrastructure/agent/stylelint/stylelint-watcher.ts & pids+=("$!")

status=0
for pid in "${pids[@]}"; do
  wait "$pid" || status=$?
done
exit "$status"
