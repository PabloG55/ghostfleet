#!/bin/bash
# ee/ghosts-team/test/rig/pages.sh <gfc-container> <minutes> [url]: a space's browser opens a page again and again,
# run where the spaces' Docker is, with browse.mjs beside it. Under the ghostfleet Team License (ee/LICENSE).
#
# Whether a machine's gVisor hangs is a question only that machine answers: the one hang seen was on an emulated
# one. A line for each page, and the last line counts: pages, Docker's health checks, and starts. For a TEST space:
# it makes a ghost called "probe" there and takes it away again.
set -uo pipefail
C=$1 MIN=$2 URL=${3:-https://example.com/}; here=$(cd "$(dirname "$0")" && pwd)
U=$(docker inspect "$C" --format '{{.Config.User}}') || exit 2
x() { timeout "$1" docker exec -i -u "$U" "$C" "${@:2}"; }
began() { docker inspect "$C" --format '{{.State.StartedAt}} {{.RestartCount}}'; }
x 30 sh -c 'cat > /tmp/browse.mjs' < "$here/browse.mjs" || { echo "the space does not take the script"; exit 2; }
t0=$(date +%s); now=$(date -u +%Y-%m-%dT%H:%M:%S); last=$(began); pages=0 failed=0 starts=0 checks=""
while [ $(( $(date +%s) - t0 )) -lt $(( MIN * 60 )) ]; do
  r=$(x 90 node /tmp/browse.mjs "$URL" 2>&1); ms=$(awk '$1 == "page_ms" { print $2 }' <<< "$r")
  if grep '^page open$' <<< "$r" >/dev/null && grep '^sandbox on' <<< "$r" >/dev/null; then pages=$((pages + 1)); said="open"; else failed=$((failed + 1)); said="FAILED $(tr '\n' ' ' <<< "$r" | cut -c1-160)"; fi
  # Docker keeps five results, so they are gathered on the way.
  checks=$(printf '%s\n%s' "$checks" "$(docker inspect "$C" --format '{{range .State.Health.Log}}{{.Start.UTC.Format "2006-01-02T15:04:05.000"}} {{.ExitCode}}{{println}}{{end}}')" | awk -v n="$now" 'NF && $1 >= n' | sort -u)
  s=$(began); if [ "$s" != "$last" ]; then starts=$((starts + 1)); last=$s; x 30 sh -c 'cat > /tmp/browse.mjs' < "$here/browse.mjs"; fi
  echo "$(( ($(date +%s) - t0) / 60 )) min  page $((pages + failed)) $said ${ms:+$ms ms}"; sleep 5
done
x 30 sh -c 'rm -rf /home/ghost/ghosts/probe /tmp/browse.mjs'
awk -v p=$pages -v f=$failed -v s=$starts '{ n++; if ($2 != 0) { b++; r++; if (r > m) m = r } else r = 0 }
  END { printf "%d pages, %d failed pages, %d checks, %d failed checks, worst %d in a row, started again %d times\n", p, f, n, b, m, s }' <<< "$checks"
[ "$failed$starts" = 00 ]
