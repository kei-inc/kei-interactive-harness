#!/usr/bin/env bash
# Proves the source-level checks find what they should and nothing else.
#
#   bash test/run-checks.sh
#
# Builds a throwaway git repo per case, runs the check against it, and compares
# the exit code (and, where it matters, the output) with what the case expects.
# Needs only bash, git and node. Leaves nothing behind.
#
# Add a case here whenever a check gains a pattern or loses a false positive.
# The cases are the specification of what each check means.

set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LIB="$(cd "$HERE/../lib" && pwd)"
BIN="$(cd "$HERE/../bin" && pwd)/harness.js"
PASS=0; FAILN=0
TMPROOT="$(mktemp -d)"
trap 'rm -rf "$TMPROOT"' EXIT

# new_repo <name> [branch]: a clean git repo to write files into.
new_repo() {
  local d="$TMPROOT/$1"; mkdir -p "$d"
  git -C "$d" init -q -b "${2:-play}"
  git -C "$d" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
  printf '%s' "$d"
}

# expect <name> <want-exit> <cmd...>  (run inside $REPO)
expect() {
  local name="$1" want="$2"; shift 2
  local out code
  out="$(cd "$REPO" && HARNESS_PROJECT_ROOT="$REPO" HARNESS_LIB="$LIB" "$@" 2>&1)"; code=$?
  if [ "$code" = "$want" ]; then PASS=$((PASS + 1)); printf '  ok    %s\n' "$name"
  else FAILN=$((FAILN + 1)); printf '  FAIL  %s (exit %s, wanted %s)\n' "$name" "$code" "$want"; printf '%s\n' "$out" | sed 's/^/        /'; fi
  LAST_OUT="$out"
}

# expect_out <name> <grep -E pattern> : the last command's output matches
expect_out() {
  if printf '%s' "$LAST_OUT" | grep -qE "$2"; then PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"
  else FAILN=$((FAILN + 1)); printf '  FAIL  %s (output did not match /%s/)\n' "$1" "$2"; printf '%s\n' "$LAST_OUT" | sed 's/^/        /'; fi
}
expect_no_out() {
  if printf '%s' "$LAST_OUT" | grep -qE "$2"; then FAILN=$((FAILN + 1)); printf '  FAIL  %s (output matched /%s/)\n' "$1" "$2"; printf '%s\n' "$LAST_OUT" | sed 's/^/        /'
  else PASS=$((PASS + 1)); printf '  ok    %s\n' "$1"; fi
}

B="bash $LIB/scripts/check-boundaries.sh"
S="bash $LIB/scripts/spikes.sh"

echo "boundaries"

REPO="$(new_repo clean)"
printf 'export const x = 1\n' > "$REPO/a.ts"
expect "clean code passes" 0 $B

REPO="$(new_repo eval)"
printf 'export const run = (s: string) => eval(s)\n' > "$REPO/a.ts"
expect "eval in code blocks" 1 $B

REPO="$(new_repo eval-comment)"
printf '// never call eval( on user input\n/* eval(x) is how this breaks */\nexport const x = 1\n' > "$REPO/a.ts"
expect "eval in a comment does not block" 0 $B

REPO="$(new_repo sql)"
printf 'export const q = (id: string) => db.query(`select * from t where id = ${id}`)\n' > "$REPO/a.ts"
expect "interpolated SQL blocks" 1 $B

REPO="$(new_repo public-secret)"
printf 'const k = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY\n' > "$REPO/a.ts"
expect "secret behind NEXT_PUBLIC blocks" 1 $B

REPO="$(new_repo spike-play play)"
printf '// SPIKE(2026-01-01): fake data\nexport const x = 1\n' > "$REPO/a.ts"
expect "spike on play passes" 0 $B

REPO="$(new_repo spike-main main)"
printf '// SPIKE(2026-01-01): fake data\nexport const x = 1\n' > "$REPO/a.ts"
expect "spike on main blocks, even though it is a comment" 1 $B

echo "spikes"

REPO="$(new_repo spikes-none)"
printf 'export const x = 1\n' > "$REPO/a.ts"
expect "no markers passes --strict" 0 $S --strict

REPO="$(new_repo spikes-some)"
mkdir -p "$REPO/node_modules/dep"
printf '// SPIKE(2020-01-01): ancient\n' > "$REPO/old.ts"
printf '// SPIKE: undated\n' > "$REPO/undated.ts"
printf '// SPIKE(2020-01-01): not ours\n' > "$REPO/node_modules/dep/index.js"
expect "markers fail --strict" 1 $S --strict
expect_out "lists the dated marker" 'old\.ts:1'
expect_out "lists the undated marker first" 'undated.*undated\.ts:1'
expect_no_out "ignores node_modules" 'node_modules'
expect "plain listing never fails" 0 $S

echo "turn (end-of-turn hook)"

T="node $BIN turn"
commit_all() { git -C "$REPO" add -A && git -C "$REPO" -c user.email=t@t -c user.name=t commit -q -m c; }
# feed <json>: run the last-set command with this stdin
turn_with() { local json="$1"; shift; printf '%s' "$json" | "$@"; }

REPO="$(new_repo turn-clean)"
printf 'export const x = 1\n' > "$REPO/a.ts"
expect "clean change: claude hook stays quiet" 0 turn_with '{}' $T --agent claude
expect "clean change: cursor hook returns {}" 0 turn_with '{"status":"completed","loop_count":0}' $T --agent cursor
expect_out "cursor quiet output is an empty object" '^\{\}$'
expect "clean change: antigravity hook returns {}" 0 turn_with '{"terminationReason":"NO_TOOL_CALL"}' $T --agent antigravity
expect_out "antigravity quiet output is an empty object" '^\{\}$'

REPO="$(new_repo turn-block)"
printf 'export const run = (s: string) => eval(s)\n' > "$REPO/a.ts"
expect "blocked change: claude hook exits 2" 2 turn_with '{"stop_hook_active":false}' $T --agent claude
expect_out "claude sees the finding" 'eval of a dynamic expression'
expect_out "claude sees the file" 'a\.ts:1'
expect "blocked change: cursor hook exits 0" 0 turn_with '{"status":"completed","loop_count":0}' $T --agent cursor
expect_out "cursor gets a follow-up message" '"followup_message":".*eval of a dynamic expression'
expect "claude does not loop" 0 turn_with '{"stop_hook_active":true}' $T --agent claude
expect "cursor does not loop" 0 turn_with '{"status":"completed","loop_count":1}' $T --agent cursor
expect_out "cursor loop guard returns {}" '^\{\}$'
expect "cursor ignores aborted turns" 0 turn_with '{"status":"aborted","loop_count":0}' $T --agent cursor
expect_out "aborted turn returns {}" '^\{\}$'
expect "plain run exits 1 on a block" 1 $T
AG='{"cwd":"'"$REPO"'","continuationActive":false,"terminationReason":"NO_TOOL_CALL"}'
expect "blocked change: antigravity hook exits 0" 0 turn_with "$AG" $T --agent antigravity
expect_out "antigravity is told to continue" '"decision":"continue","reason":".*eval of a dynamic expression'
expect "antigravity does not loop" 0 turn_with '{"continuationActive":true}' $T --agent antigravity
expect_out "antigravity loop guard returns {}" '^\{\}$'
expect "antigravity ignores turns that ended otherwise" 0 turn_with '{"terminationReason":"ERROR"}' $T --agent antigravity
expect_out "an abnormal end returns {}" '^\{\}$'
mkdir -p "$REPO/.agents"
LAST_OUT="$(cd "$REPO/.agents" && printf '%s' "$AG" | env -u HARNESS_PROJECT_ROOT HARNESS_LIB="$LIB" $T --agent antigravity 2>&1)"
expect_out "run from .agents/, it checks the workspace named in the payload" '"decision":"continue".*a\.ts:1'

REPO="$(new_repo turn-old)"
printf 'export const run = (s: string) => eval(s)\n' > "$REPO/old.ts"
commit_all
printf 'export const x = 1\n' > "$REPO/data.ts"
expect "old finding in an untouched file does not interrupt" 0 turn_with '{}' $T --agent claude

REPO="$(new_repo turn-substring)"
printf 'export const run = (s: string) => eval(s)\n' > "$REPO/data.ts"
commit_all
printf 'export const x = 1\n' > "$REPO/a.ts"
expect "a change to a.ts does not claim data.ts" 0 turn_with '{}' $T --agent claude

REPO="$(new_repo turn-disabled)"
mkdir -p "$REPO/.harness"; printf 'HARNESS_DISABLE="turn"\n' > "$REPO/.harness/config.sh"
printf 'export const run = (s: string) => eval(s)\n' > "$REPO/a.ts"
expect "HARNESS_DISABLE=turn switches it off" 0 turn_with '{}' $T --agent claude

echo "route handlers"
K="bash $LIB/scripts/check-stack.sh"

REPO="$(new_repo routes)"
mkdir -p "$REPO/app/api/x" "$REPO/app/.well-known/workflow/v1/flow"
printf 'export async function GET() { await requireUser(); }\n' > "$REPO/app/api/x/route.ts"
printf 'export const POST = handler\n' > "$REPO/app/.well-known/workflow/v1/flow/route.js"
expect "unchecked generated route blocks" 1 $K
expect_out "it is named" 'no identity check: app/\.well-known/workflow/v1/flow/route\.js'
mkdir -p "$REPO/.harness"
printf 'app/.well-known/workflow/\n' > "$REPO/.harness/allow-public-routes.txt"
expect "an allowlist entry with no reason does not exempt" 1 $K
printf '# generated\napp/.well-known/workflow/ queue deliveries are signed\n' > "$REPO/.harness/allow-public-routes.txt"
expect "an allowlisted prefix with a reason passes" 0 $K
mkdir -p "$REPO/app/api/open"
printf 'export const GET = handler\n' > "$REPO/app/api/open/route.ts"
expect "routes outside the prefix still block" 1 $K

echo "ratchet"
R="bash $LIB/scripts/ratchet.sh"

REPO="$(new_repo ratchet-ignored)"
printf 'export const a = 1 as any\n' > "$REPO/a.ts"
commit_all
expect "baseline written" 0 $R --accept
mkdir -p "$REPO/gen"; printf '*\n' > "$REPO/gen/.gitignore"
printf '// eslint-disable\nexport const g = 1 as any\n' > "$REPO/gen/route.js"
expect "a gitignored generated file is not counted" 0 $R --check
expect_no_out "ignored file absent from the report" 'gen/route\.js'
printf 'export const b = 1 as any\n' > "$REPO/b.ts"
expect "an untracked, unignored file still counts" 1 $R --check
expect_out "the new file is named" 'b\.ts'

echo
if [ "$FAILN" -eq 0 ]; then echo "all $PASS passed"; exit 0; fi
echo "$FAILN failed, $PASS passed"; exit 1
