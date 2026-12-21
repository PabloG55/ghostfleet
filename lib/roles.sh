# lib/roles.sh — a project's STANDING RULES and the ROLE a worker is spawned in. Sourced.
#
# WHY. Measured over four months of one owner's leads: about two hundred messages re-typed the
# same handful of rules into brief after brief — acknowledge with fleet-ack, keep the load
# under a ceiling, never merge one particular PR, load a design skill, stop only what you
# started, no attribution trailer. A rule left out of ONE brief was broken by THAT worker:
# the rule was never the problem, the copy was. So the rules live in one place per project,
# and fleet-spawn appends them to every brief it sends; the lead writes the ask and nothing
# else.
#
# WHERE: <fleet-dir>/<sock>.rules, beside every other per-project setting (<sock>.model-<kind>,
# <sock>.review-gate), written only by `fleet-project rules`. Not a file in the repo, on
# purpose: these are the OWNER's operating rules for a fleet on this machine — "never merge
# #396" is about this week's queue, not about the code — and a repo can be public. One rule per
# line; a line that starts with `#` and a space is a comment, so `#396 is the owner's` is a
# rule and `# keep this short` is not. A leading `- `, `* ` or `3. ` is dropped, because the
# brief numbers them itself.
#
# WHEN: read at spawn and nowhere else. A brief is read once, so a rule changed later reaches
# the NEXT worker; the running ones keep the brief they were given. Both commands that change
# a rule say so.
#
# ROLES. `fleet-spawn --role verifier|gate|implementer` appends that role's standing text, and
# records the role on the session (<fleet-dir>/<sock>.<session>.role) for other code to read —
# lib/roles.mjs is the node reader. A project may replace a role's text with its own
# (<sock>.role-<role>, `fleet-project role`); the built-in texts below are the default.
# implementer is the default role and has NO built-in text: a project that sets nothing gets
# a brief byte-for-byte what it got before this existed. Like the agent marker, the default
# role writes no marker — absent means implementer.

ROLES="implementer verifier gate"
# Roles that change nothing in the tree: their deliverable is a verdict, not a commit. Kept
# in step with READONLY_ROLES in lib/roles.mjs; the suite compares the two.
ROLES_READONLY="verifier gate"

role_valid()    { case " $ROLES " in *" ${1:-} "*) [ -n "${1:-}" ] ;; *) return 1 ;; esac; }
role_readonly() { case " $ROLES_READONLY " in *" ${1:-} "*) [ -n "${1:-}" ] ;; *) return 1 ;; esac; }

# What each role is for, as `fleet-project role` lists it.
role_label() {
  case "$1" in
    implementer) printf 'builds the change (the default)' ;;
    verifier)    printf 'read-only: checks a SHA and reports PASS or FAIL' ;;
    gate)        printf 'runs the checks it is told to and reports' ;;
  esac
}

# The built-in text. A HERE-DOC PER ROLE rather than a file per role: one file is the whole
# source, and the suite reads it from here.
role_builtin() {
  case "$1" in
    verifier) cat <<'TXT'
Role: verifier. You are read-only on this work: do not edit, commit, push, merge, close or rebase anything, and run nothing destructive (no reset --hard, clean, rm -rf, force-push, kill, fleet-stop). Reading, building and running tests in your own worktree is fine.
First name the SHA you are checking (git rev-parse HEAD). Report one verdict, PASS or FAIL against that SHA. For each criterion you were given, say how you observed it, or mark it unchecked. For a FAIL, give the smallest reproduction you have. Then end your turn.
TXT
    ;;
    gate) cat <<'TXT'
Role: gate. Run exactly the checks this brief names, in this worktree, and nothing else: do not fix, edit, commit, push or merge — a failure is reported, not repaired.
First name the SHA you are at (git rev-parse HEAD). Report each check as PASS or FAIL against that SHA, with the command you ran and, for a FAIL, the lines that failed. Then end your turn.
TXT
      # THE LEASE, ONLY ONCE THERE IS ONE TO TAKE. A sentence that tells a gate to take a lease
      # from a command that does not exist yet is a sentence it will spend its turn looking for.
      command -v fleet-lease >/dev/null 2>&1 \
        && printf '%s\n' "Before a check that needs the machine's shared capacity (a test suite, a build), take a lease with fleet-lease (fleet-lease --help) and release it when the check ends, pass or fail."
    ;;
    implementer|*) ;;
  esac
}

# role_text <fleet-dir> <sock> <role> -> the project's own text for the role, else the built-in.
# A project file that holds nothing but whitespace is a deliberate blank: no text for that role.
role_text() {
  local dir="${1:-}" sock="${2:-}" role="${3:-}" f
  role_valid "$role" || return 0
  f="$dir/$sock.role-$role"
  if [ -n "$dir" ] && [ -n "$sock" ] && [ -f "$f" ]; then
    sed -e 's/[[:space:]]*$//' "$f" | awk 'NF{p=1} p' ; return 0
  fi
  role_builtin "$role"
}

# role_source <fleet-dir> <sock> <role> -> "project" | "built-in" | "none"
role_source() {
  local dir="${1:-}" sock="${2:-}" role="${3:-}"
  if [ -f "$dir/$sock.role-$role" ]; then echo project
  elif [ -n "$(role_builtin "$role")" ]; then echo built-in
  else echo none; fi
}

# role_of <fleet-dir> <sock> <session> -> the role a session was spawned in. Absent = implementer.
role_of() {
  local r=""
  r="$(head -n 1 "${1:-}/${2:-}.${3:-}.role" 2>/dev/null | tr -d '[:space:]')"
  role_valid "$r" && { printf '%s' "$r"; return 0; }
  printf 'implementer'
}

# rules_list <fleet-dir> <sock> -> the project's rules, one per line, comments and blanks
# dropped and a leading bullet or number taken off.
rules_list() {
  local f="${1:-}/${2:-}.rules"
  [ -n "${1:-}" ] && [ -n "${2:-}" ] && [ -f "$f" ] || return 0
  awk '
    /^[[:space:]]*#([[:space:]]|$)/ { next }
    { sub(/^[[:space:]]+/, ""); sub(/[[:space:]]+$/, "") }
    /^$/ { next }
    { sub(/^([-*•]|[0-9]+[.)])[[:space:]]+/, ""); if ($0 != "") print }
  ' "$f"
}
rules_count() { rules_list "$@" | grep -c . || true; }

# standing_block <fleet-dir> <sock> <role> -> what fleet-spawn appends under a brief: the
# role's text, then the rules, numbered. Nothing at all when the project has neither.
standing_block() {
  local dir="$1" sock="$2" role="$3" rt rl out=""
  rt="$(role_text "$dir" "$sock" "$role")"
  rl="$(rules_list "$dir" "$sock" | awk '{ printf "%d. %s\n", NR, $0 }')"
  [ -n "$rt" ] && out="$rt"
  if [ -n "$rl" ]; then
    [ -n "$out" ] && out="$out

"
    out="${out}Standing rules for this project — the owner keeps them (fleet-project rules) and they apply to every worker:
$rl"
  fi
  [ -n "$out" ] && printf '%s\n' "$out"
  return 0
}
