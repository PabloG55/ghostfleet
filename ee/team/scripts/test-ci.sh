#!/usr/bin/env bash
# The Team tier's tests, every file in test/, as CI runs them (.github/workflows/ee-team.yml) and as anyone can run
# them: `pnpm install --frozen-lockfile && pnpm build && scripts/test-ci.sh` from ee/team.
#
# A RUN THAT DID NOT RUN ANYTHING MUST NOT READ AS GREEN. `node --test` is happy to report
# success for an empty glob, and every browser test here SKIPS, rather than fails, on a machine
# with no Chrome (they `t.skip` so a laptop without one still gets the rest). Either one is a
# green leg that proved nothing, so this script is red unless all of these hold:
#   - node exited 0 (a failed assertion, and a file that throws on import, which node counts as
#     one failed test for that file);
#   - at least one test ran;
#   - none was skipped or cancelled.
# The count is read from node's own summary rather than from a number kept here, so it does not
# go stale as tests are added.
set -euo pipefail
cd "$(dirname "$0")/.."

# not `-d`: ci runs from a clean checkout, and a missing build is the commonest way for a browser
# test to fail with a message about something else (it waits 15 s for an element that was never built)
[ -f web/dist/index.html ] || { echo "no web/dist: run 'pnpm build' first" >&2; exit 2; }

log="$(mktemp)"
trap 'rm -f "$log"' EXIT

# Two files at a time: each browser test drives a headless Chrome and a few measure a 150 ms hover,
# which a runner running every file at once (node's default is one per core) does not keep.
# TEAM_TEST_CONCURRENCY=1 is one file at a time, for a machine that is busy with other work.
status=0
node --test --test-reporter=spec --test-concurrency="${TEAM_TEST_CONCURRENCY:-2}" test/*.test.mjs 2>&1 | tee "$log" || status=$?

# node's summary lines are `<glyph> tests 266`: three fields, the key second, a number third. Matched
# without the glyph, which this repo's emoji sweep refuses in a tracked file (and a locale that cannot
# print it would have made the line unmatchable anyway). Test names print with more fields than three.
count() { awk -v k="$1" 'NF == 3 && $2 == k && $3 ~ /^[0-9]+$/ { n = $3 } END { print n + 0 }' "$log"; }
tests="$(count tests)"; pass="$(count pass)"; fail="$(count fail)"
skipped="$(count skipped)"; cancelled="$(count cancelled)"
printf '\nee/team: %s tests, %s pass, %s fail, %s skipped, %s cancelled (node exit %s)\n' \
  "$tests" "$pass" "$fail" "$skipped" "$cancelled" "$status"

[ "$status" -eq 0 ]    || { echo "ee/team: node --test exited $status" >&2; exit 1; }
[ "$tests" -gt 0 ]     || { echo "ee/team: no test ran" >&2; exit 1; }
[ "$skipped" -eq 0 ]   || { echo "ee/team: $skipped test(s) skipped: Chrome missing, or a skip nobody meant" >&2; exit 1; }
[ "$cancelled" -eq 0 ] || { echo "ee/team: $cancelled test(s) cancelled" >&2; exit 1; }
