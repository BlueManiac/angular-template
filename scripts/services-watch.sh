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
setsid bun src/infrastructure/agent/typecheck/typecheck-watcher.ts & pids+=("$!")
setsid ./node_modules/.bin/vitest --project unit --project component --watch --reporter default --reporter ./src/infrastructure/agent/test/test-service-reporter.ts & pids+=("$!")
setsid bun src/infrastructure/agent/lint/lint-watcher.ts & pids+=("$!")

status=0
wait -n "${pids[@]}" || status=$?
shutdown "$status"
