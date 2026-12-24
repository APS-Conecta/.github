#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The org's shared agent rules (spec APS-Conecta/.github#30), written once under agents/:
#
#   agents/block.md              the block every target repo's AGENTS.md carries
#   agents/docs/<file>           each file of the target's docs/agents/
#   agents/aps-agent-rules.yml   the target's .github/workflows/aps-agent-rules.yml, the rules check's caller
#
# A render reads them at a source commit, the last commit that changed SOURCE_PATHS, fills in {{repo}} (the
# target's name), {{visibility}} (public, private or internal) and {{commit}} (that source commit), and writes
# them into a target tree. In AGENTS.md the block sits between a start marker, which names the source commit,
# and an end marker; the rest of the file is the repo's own. A missing AGENTS.md becomes the block and an empty
# "## This repo" section; a file with no start marker gets the block and that heading above its text.
#
# The rules check (.github/workflows/agent-rules.yml) renders the block and each docs/agents/ file at the commit
# the start marker names and fails with a diff where the tree differs; it never reads a newer commit, so a block
# whose marker is older than main passes. It fails too on a missing file, a start marker that does not read
# exactly as a render writes it, or markers other than one start line followed by one end line.
#
#   agent-rules.sh render REPO VISIBILITY DIR   render at HEAD's source commit into DIR, a checkout of REPO
#   agent-rules.sh check REPO VISIBILITY [DIR]  the rules check on DIR (default: .)
#   agent-rules.sh sync [--dry-run] REPO|--all  render into a fresh clone of the target and open one draft PR
#                                               when a file changed; --dry-run lists the changes and writes
#                                               nothing remote. Running it again opens nothing new
#   agent-rules.sh report REPO|--all            say whether the target's marker is behind main's source commit
#   agent-rules.sh --self-test                  fixture repos that must pass and must fail
#
# sync and report clone from AGENT_RULES_REMOTE (default https://github.com/APS-Conecta) and need gh signed in;
# run them from a full clone of this repo. A sync that pushes refuses unless HEAD's source commit is main's.
# --all runs every target in TARGETS and goes on past one that fails.
set -euo pipefail
shopt -s inherit_errexit

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ROOT="$(dirname "$SELF")/.."

ORG=APS-Conecta
SOURCE_REPO="$ORG/.github"
REMOTE="${AGENT_RULES_REMOTE:-https://github.com/$ORG}"
# What a render reads: a change to any of them makes a new source commit.
SOURCE_PATHS=(agents scripts/agent-rules.sh .github/workflows/agent-rules.yml)
# The target repos of spec APS-Conecta/.github#30, plus sitio (APS-Conecta/sitio#1).
TARGETS=(.github Databases IntraVox aps-common buscador-documental documentation epidemiologia estadistica
  eurooffice farmacia files-fulltextsearch files-upload-guard gestion-aio ia recursos-humanos side_menu sitio territorio
  totem)
START_PREFIX='<!-- aps-agent-rules: start '
END_MARKER='<!-- aps-agent-rules: end -->'

die() { echo "agent-rules: $*" >&2; exit 1; }
usage() { die "usage: see the header of scripts/agent-rules.sh"; }

# start_marker COMMIT — the start marker line for a block rendered at COMMIT
start_marker() { printf '%s%s; generated, edit in %s -->\n' "$START_PREFIX" "$1" "$SOURCE_REPO"; }

# ghgit ARG... — git, signed in through gh for the network
ghgit() { git -c credential.helper= -c 'credential.helper=!gh auth git-credential' "$@"; }

# check_args REPO VISIBILITY — refuse what a render cannot fill in
check_args() {
  [[ "$1" =~ ^[A-Za-z0-9._-]+$ ]] || die "repo '$1' must be a bare repo name, such as totem"
  case "$2" in public | private | internal) ;; *) die "visibility '$2' must be public, private or internal" ;; esac
}

# is_target REPO — refuse a repo outside TARGETS
is_target() {
  local t
  for t in "${TARGETS[@]}"; do [ "$t" = "$1" ] && return 0; done
  die "$1 is not a target repo; the targets are: ${TARGETS[*]}"
}

# source_commit REV — the last commit at or before REV that changed SOURCE_PATHS
source_commit() {
  local c
  c="$(git -C "$ROOT" log -1 --format=%H "$1" -- "${SOURCE_PATHS[@]}")"
  [ -n "$c" ] || die "$1 holds no agent rules"
  echo "$c"
}

# fill COMMIT REPO VISIBILITY TEMPLATE — agents/TEMPLATE at COMMIT, its placeholders filled in
fill() {
  local text
  text="$(git -C "$ROOT" show "$1:agents/$4")"
  text="${text//"{{commit}}"/"$1"}"
  text="${text//"{{repo}}"/"$2"}"
  printf '%s\n' "${text//"{{visibility}}"/"$3"}"
}

# block COMMIT REPO VISIBILITY — the block between its markers
block() {
  start_marker "$1"
  fill "$@" block.md
  echo "$END_MARKER"
}

# docs COMMIT — the docs/agents/ templates at COMMIT, one name a line
docs() { git -C "$ROOT" ls-tree --name-only "$1:agents/docs"; }

# locate FILE — prints the start line, the end line and the commit of FILE's block; prints nothing when FILE has
# no start marker
locate() {
  local file="$1" starts ends line commit
  mapfile -t starts < <(awk -v p="$START_PREFIX" 'index($0, p) == 1 { print NR }' "$file")
  mapfile -t ends < <(awk -v m="$END_MARKER" '$0 == m { print NR }' "$file")
  [ "${#starts[@]}" -gt 0 ] || return 0
  if [ "${#starts[@]}" -ne 1 ] || [ "${#ends[@]}" -ne 1 ] || [ "${ends[0]}" -lt "${starts[0]}" ]; then
    die "$file: the block needs one start marker line, then one end marker line ($END_MARKER)"
  fi
  line="$(sed -n "${starts[0]}p" "$file")"
  commit="${line#"$START_PREFIX"}"
  commit="${commit%%;*}"
  if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || [ "$line" != "$(start_marker "$commit")" ]; then
    die "$file:${starts[0]}: the start marker must read $(start_marker '<40-hex commit>')"
  fi
  echo "${starts[0]} ${ends[0]} $commit"
}

# render COMMIT REPO VISIBILITY DIR — write the block, docs/agents/ and the caller at COMMIT into DIR
render() {
  local commit="$1" repo="$2" vis="$3" dir="$4" file pos s e text names name
  check_args "$repo" "$vis"
  [ -d "$dir" ] || die "$dir is not a directory"
  file="$dir/AGENTS.md"
  if [ ! -e "$file" ]; then
    text="$(block "$commit" "$repo" "$vis"; printf '\n## This repo\n')"
  else
    pos="$(locate "$file")"
    if [ -z "$pos" ]; then
      text="$(block "$commit" "$repo" "$vis"; printf '\n## This repo\n\n'; cat "$file")"
    else
      read -r s e _ <<<"$pos"
      text="$(head -n "$((s - 1))" "$file"; block "$commit" "$repo" "$vis"; tail -n "+$((e + 1))" "$file")"
    fi
  fi
  printf '%s\n' "$text" > "$file"
  mkdir -p "$dir/docs/agents" "$dir/.github/workflows"
  names="$(docs "$commit")"
  while read -r name; do
    fill "$commit" "$repo" "$vis" "docs/$name" > "$dir/docs/agents/$name"
  done <<<"$names"
  fill "$commit" "$repo" "$vis" aps-agent-rules.yml > "$dir/.github/workflows/aps-agent-rules.yml"
}

# check REPO VISIBILITY DIR — fail with a diff where DIR's block or docs/agents/ differ from their render at the
# commit the start marker names
check() {
  local repo="$1" vis="$2" dir="$3" pos s e commit names name bad=0
  check_args "$repo" "$vis"
  [ -f "$dir/AGENTS.md" ] || die "AGENTS.md is missing"
  pos="$(locate "$dir/AGENTS.md")"
  [ -n "$pos" ] || die "AGENTS.md has no start marker ($(start_marker '<commit>'))"
  read -r s e commit <<<"$pos"
  git -C "$ROOT" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$ROOT" fetch -q origin "$commit" 2>/dev/null ||
    die "the start marker names $commit, a commit $SOURCE_REPO does not have"
  git -C "$ROOT" cat-file -e "$commit:agents/block.md" 2>/dev/null || die "$commit holds no agent rules"

  diff -u --label "AGENTS.md as rendered at $commit" --label AGENTS.md \
    <(block "$commit" "$repo" "$vis") <(sed -n "${s},${e}p" "$dir/AGENTS.md") || bad=1
  names="$(docs "$commit")"
  while read -r name; do
    if [ ! -f "$dir/docs/agents/$name" ]; then
      echo "agent-rules: docs/agents/$name is missing"
      bad=1
    else
      diff -u --label "docs/agents/$name as rendered at $commit" --label "docs/agents/$name" \
        <(fill "$commit" "$repo" "$vis" "docs/$name") "$dir/docs/agents/$name" || bad=1
    fi
  done <<<"$names"
  [ "$bad" -eq 0 ] || die "the block and docs/agents/ are generated from $SOURCE_REPO: undo the edits above, or change agents/ there and render again"
}

# sync_repo DRY_RUN REPO — render into a fresh clone of REPO and open one draft PR when a file changed;
# DRY_RUN (--dry-run or empty) lists the changes instead
sync_repo() {
  local dry="$1" repo="$2" commit short vis dir branch changes title url
  is_target "$repo"
  commit="$(source_commit HEAD)"
  if [ -z "$dry" ]; then
    git -C "$ROOT" fetch -q origin main
    [ "$commit" = "$(source_commit FETCH_HEAD)" ] ||
      die "HEAD's agent rules ($commit) are not main's: sync from an up-to-date main"
  fi
  vis="$(gh repo view "$ORG/$repo" --json visibility --jq '.visibility | ascii_downcase')"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  dir="$work/$repo"
  ghgit clone -q --depth 1 "$REMOTE/$repo.git" "$dir"
  render "$commit" "$repo" "$vis" "$dir"
  git -C "$dir" add -A
  changes="$(git -C "$dir" diff --cached --name-status | awk '{ printf "%s%s %s", (NR > 1 ? ", " : ""), $1, $2 }')"
  if [ -z "$changes" ]; then
    echo "$repo: up to date at $commit"
    return
  fi
  short="${commit:0:7}"
  branch="chore/agent-rules-$short"
  title="chore: render the shared agent rules at $SOURCE_REPO@$short"
  if ghgit -C "$dir" ls-remote --exit-code --heads origin "$branch" >/dev/null; then
    echo "$repo: $branch is already pushed"
    return
  fi
  if [ -n "$dry" ]; then
    echo "$repo: would change $changes"
    return
  fi
  git -C "$dir" switch -q -c "$branch"
  # The author is the identity of main's commits.
  git -C "$dir" -c user.name="$(git -C "$dir" log -1 --format=%an)" -c user.email="$(git -C "$dir" log -1 --format=%ae)" \
    commit -q -m "$title"
  ghgit -C "$dir" push -q origin "$branch"
  url="$(gh pr create -R "$ORG/$repo" --draft --head "$branch" --title "$title" \
    --body "Rendered by scripts/agent-rules.sh sync from $SOURCE_REPO@$commit: the block in AGENTS.md, docs/agents/ and .github/workflows/aps-agent-rules.yml. Review the change in $SOURCE_REPO's agents/, not this copy.")"
  echo "$repo: opened $url"
}

# report_repo REPO — whether REPO's marker names main's source commit
report_repo() {
  local repo="$1" main pos marker
  is_target "$repo"
  git -C "$ROOT" fetch -q origin main
  main="$(source_commit FETCH_HEAD)"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  ghgit clone -q --depth 1 --no-checkout "$REMOTE/$repo.git" "$work/$repo"
  git -C "$work/$repo" show HEAD:AGENTS.md > "$work/AGENTS.md" 2>/dev/null || : > "$work/AGENTS.md"
  pos="$(locate "$work/AGENTS.md")"
  if [ -z "$pos" ]; then
    echo "$repo: no marker, main is at $main"
    return
  fi
  read -r _ _ marker <<<"$pos"
  if [ "$marker" = "$main" ]; then
    echo "$repo: up to date at $main"
  else
    echo "$repo: behind, marker $marker, main $main"
  fi
}

# each_target COMMAND [ARG...] — this script's COMMAND ARG... TARGET for every target; one that fails says so and
# the rest still run
each_target() {
  local repo bad=0
  for repo in "${TARGETS[@]}"; do
    "$BASH" "$SELF" "$@" "$repo" || { echo "$repo: failed"; bad=1; }
  done
  return "$bad"
}

self_test() {
  local failures=0 src a b c d
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT

  # Fixture git: no user or system config, main as the first branch
  export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$work/gitconfig"
  git config --file "$GIT_CONFIG_GLOBAL" user.name "Fixture Owner"
  git config --file "$GIT_CONFIG_GLOBAL" user.email owner@example.invalid
  git config --file "$GIT_CONFIG_GLOBAL" init.defaultBranch main

  # A stand-in for gh: Databases is private and every other repo public; each pr create is logged
  mkdir -p "$work/bin" "$work/remote" "$work/seed"
  cat > "$work/bin/gh" <<'GH'
#!/usr/bin/env bash
case "$1 $2" in
  "repo view") if [ "$3" = APS-Conecta/Databases ]; then echo private; else echo public; fi ;;
  "pr create") echo "$*" >> "$GH_LOG"; echo "https://example.invalid/pull" ;;
  *) echo "gh stand-in: unexpected gh $*" >&2; exit 1 ;;
esac
GH
  chmod +x "$work/bin/gh"
  : > "$work/gh.log"

  # run ARG... — the fixture source's copy of this script, against the fixture remote
  run() { AGENT_RULES_REMOTE="file://$work/remote" GH_LOG="$work/gh.log" PATH="$work/bin:$PATH" bash "$src/scripts/agent-rules.sh" "$@"; }

  # must_pass NAME CMD... — CMD must succeed; its output is kept in out
  must_pass() {
    local name="$1"; shift
    if ! out="$("$@" 2>&1)"; then echo "self-test: $name should pass, failed:"; echo "$out"; failures=1; fi
  }

  # must_fail NAME TEXT CMD... — CMD must fail, its output naming TEXT; the output is kept in out
  must_fail() {
    local name="$1" text="$2"; shift 2
    if out="$("$@" 2>&1)"; then
      echo "self-test: $name should fail, passed:"; echo "$out"; failures=1
    elif ! grep -q -F -- "$text" <<<"$out"; then
      echo "self-test: $name failed without naming '$text':"; echo "$out"; failures=1
    fi
  }

  # says NAME TEXT — the last output names TEXT
  says() {
    grep -q -F -- "$2" <<<"$out" || { echo "self-test: $1: the output does not name '$2':"; echo "$out"; failures=1; }
  }

  # same NAME GOT WANT — GOT is WANT
  same() {
    [ "$2" = "$3" ] || { printf 'self-test: %s:\n  got:  %s\n  want: %s\n' "$1" "$2" "$3"; failures=1; }
  }

  # holds NAME TEXT FILE — FILE has a line that is exactly TEXT
  holds() {
    grep -q -x -F -- "$2" "$3" 2>/dev/null || { echo "self-test: $1: $3 has no line '$2'"; failures=1; }
  }

  # marker COMMIT — the start marker the spec asks for, written apart from start_marker
  marker() { echo "<!-- aps-agent-rules: start $1; generated, edit in APS-Conecta/.github -->"; }

  # tracker REPO VISIBILITY — the issue tracker's line that names the repo and its visibility
  tracker() { echo "Issues and specs for this repo live as GitHub issues on **\`APS-Conecta/$1\`** ($2). Use the \`gh\` CLI for all operations."; }

  # pr_count — the number of PRs the gh stand-in has opened
  pr_count() { wc -l < "$work/gh.log"; }

  # publish NAME — the tree under seed/NAME becomes main of the fixture target NAME, committed by Main Author
  publish() {
    local s="$work/seed/$1"
    mkdir -p "$s"
    printf '# %s\n' "$1" > "$s/README.md"
    git -C "$s" init -q
    git -C "$s" add -A
    git -C "$s" -c user.name="Main Author" -c user.email=main@example.invalid commit -q -m init
    git clone -q --bare "$s" "$work/remote/$1.git"
  }

  # The fixture source: c0 holds no agent rules; a holds this repo's agents/ and this script
  src="$work/source"
  git init -q --bare "$work/remote/.github.git"
  git clone -q "file://$work/remote/.github.git" "$src" 2>/dev/null
  printf '# .github\n' > "$src/README.md"
  git -C "$src" add -A && git -C "$src" commit -q -m c0
  c="$(git -C "$src" rev-parse HEAD)"
  mkdir -p "$src/scripts"
  cp -R "$ROOT/agents" "$src/agents"
  cp "$SELF" "$src/scripts/agent-rules.sh"
  git -C "$src" add -A && git -C "$src" commit -q -m a && git -C "$src" push -q origin main
  a="$(git -C "$src" rev-parse HEAD)"
  # A clone that never sees commit b
  git clone -q "file://$work/remote/.github.git" "$work/early"

  # Fixture targets: Databases has no AGENTS.md; ia has rules written by hand; totem has a block rendered at a
  local old="$work/old"
  mkdir -p "$work/seed/ia" "$work/seed/totem" "$old"
  printf '# AGENTS.md — ia\n\n- Keep the Model pin.\n' > "$work/seed/ia/AGENTS.md"
  run render totem public "$work/seed/totem"
  sed -i '1i Text above the block.' "$work/seed/totem/AGENTS.md"
  printf -- '- Run make test.\n' >> "$work/seed/totem/AGENTS.md"
  publish Databases; publish ia; publish totem
  run render totem public "$old"

  # b changes the block
  printf -- '- Fixture rule added at b.\n' >> "$src/agents/block.md"
  git -C "$src" commit -q -am b && git -C "$src" push -q origin main
  b="$(git -C "$src" rev-parse HEAD)"

  # render
  d="$work/clean"; mkdir "$d"
  must_pass "render into a tree with no AGENTS.md" run render totem public "$d"
  same "a created AGENTS.md starts with the start marker" "$(head -n 1 "$d/AGENTS.md")" \
    "$(marker "$b")"
  same "a created AGENTS.md ends with the end marker and an empty This repo section" "$(tail -n 3 "$d/AGENTS.md")" \
    "$(printf '<!-- aps-agent-rules: end -->\n\n## This repo')"
  holds "the block names the repo" "# AGENTS.md: APS-Conecta/totem" "$d/AGENTS.md"
  holds "the block names the files rendered with it" "- \`docs/agents/\` and \`.github/workflows/aps-agent-rules.yml\` are rendered with this block from APS-Conecta/.github: edit them there." "$d/AGENTS.md"
  holds "the block holds b's rule" "- Fixture rule added at b." "$d/AGENTS.md"
  holds "the caller is pinned to the source commit" "    uses: APS-Conecta/.github/.github/workflows/agent-rules.yml@$b" "$d/.github/workflows/aps-agent-rules.yml"
  holds "the triage labels name the repo" "The skills speak in terms of five canonical triage roles. This file maps those roles to the actual label strings used in this repo's issue tracker (GitHub Issues on \`APS-Conecta/totem\`)." "$d/docs/agents/triage-labels.md"
  holds "the issue tracker names the repo and its visibility" "$(tracker totem public)" "$d/docs/agents/issue-tracker.md"
  holds "the domain docs are rendered" "# Domain Docs" "$d/docs/agents/domain.md"
  cp -R "$d" "$work/again"
  must_pass "a second render" run render totem public "$work/again"
  must_pass "a second render changes nothing" diff -r "$d" "$work/again"
  must_fail "render refuses an empty visibility" "visibility '' must be public, private or internal" run render totem "" "$work/again"
  must_fail "render refuses an owner in the repo name" "repo 'APS-Conecta/totem' must be a bare repo name" run render APS-Conecta/totem public "$work/again"

  # check
  must_pass "a clean render" run check totem public "$d"
  must_pass "a block whose marker is older than the source's HEAD" run check totem public "$old"
  must_pass "a marker commit the checkout does not hold is fetched" bash "$work/early/scripts/agent-rules.sh" check totem public "$d"
  git clone -q --bare "$work/remote/.github.git" "$work/remote/bare-c0.git"
  git -C "$work/remote/bare-c0.git" update-ref refs/heads/main "$c"
  git -C "$work/early" remote set-url origin "file://$work/remote/bare-c0.git"
  must_fail "report when main holds no agent rules" "FETCH_HEAD holds no agent rules" bash "$work/early/scripts/agent-rules.sh" report totem
  must_fail "a render for another repo" "+# AGENTS.md: APS-Conecta/totem" run check ia public "$d"
  must_fail "a render for another visibility" "+$(tracker totem public)" run check totem private "$d"

  # edit NAME SED FILE — a copy of the clean render with SED run on FILE
  edit() { rm -rf "${work:?}/$1"; cp -R "$d" "$work/$1"; sed -i "$2" "$work/$1/$3"; }
  edit block-edit 's/the smallest change/the biggest change/' AGENTS.md
  must_fail "a hand-edited block" "+- Change: the biggest change that fixes the root cause. DRY, KISS, YAGNI, SOLID." run check totem public "$work/block-edit"
  edit docs-edit 's/Will not be actioned/Never/' docs/agents/triage-labels.md
  must_fail "a hand-edited docs/agents/ file" "+++ docs/agents/triage-labels.md" run check totem public "$work/docs-edit"
  says "a hand-edited docs/agents/ file shows the edit" "+| \`wontfix\`                  | \`wontfix\`            | Never"
  edit docs-gone 's/x/x/' AGENTS.md; rm "$work/docs-gone/docs/agents/domain.md"
  must_fail "a missing docs/agents/ file" "docs/agents/domain.md is missing" run check totem public "$work/docs-gone"
  edit older-marker "s/$b/$a/" AGENTS.md
  must_fail "b's block under a's marker" "+- Fixture rule added at b." run check totem public "$work/older-marker"
  edit unknown-marker "s/$b/$(printf 'f%.0s' {1..40})/" AGENTS.md
  must_fail "a marker commit nobody has" "a commit APS-Conecta/.github does not have" run check totem public "$work/unknown-marker"
  edit no-rules-marker "s/$b/$c/" AGENTS.md
  must_fail "a marker commit with no agent rules" "$c holds no agent rules" run check totem public "$work/no-rules-marker"
  edit short-marker "s/$b/${b:0:7}/" AGENTS.md
  must_fail "a short commit in the marker" "the start marker must read" run check totem public "$work/short-marker"
  edit reworded-marker 's/generated, edit in/generated in/' AGENTS.md
  must_fail "a reworded start marker" "the start marker must read" run check totem public "$work/reworded-marker"
  edit no-end '/^<!-- aps-agent-rules: end -->$/d' AGENTS.md
  must_fail "a start marker with no end marker" "one start marker line, then one end marker line" run check totem public "$work/no-end"
  edit two-starts '1p' AGENTS.md
  must_fail "two start markers" "one start marker line, then one end marker line" run check totem public "$work/two-starts"
  edit end-first '/^<!-- aps-agent-rules: end -->$/d; 1i <!-- aps-agent-rules: end -->' AGENTS.md
  must_fail "an end marker above the start marker" "one start marker line, then one end marker line" run check totem public "$work/end-first"
  edit no-marker '1d' AGENTS.md
  must_fail "no start marker" "AGENTS.md has no start marker" run check totem public "$work/no-marker"
  edit quoted-marker "1s|.*|See \`$(marker "$b")\`.|" AGENTS.md
  must_fail "a marker quoted inside a line" "AGENTS.md has no start marker" run check totem public "$work/quoted-marker"
  edit empty 's/x/x/' AGENTS.md; : > "$work/empty/AGENTS.md"
  must_fail "an empty AGENTS.md" "AGENTS.md has no start marker" run check totem public "$work/empty"
  edit missing 's/x/x/' AGENTS.md; rm "$work/missing/AGENTS.md"
  must_fail "no AGENTS.md" "AGENTS.md is missing" run check totem public "$work/missing"
  must_fail "check refuses an unknown visibility" "visibility 'secret' must be public, private or internal" run check totem secret "$d"

  # sync
  must_pass "a dry run" run sync --dry-run Databases
  says "a dry run lists the files it would write" "Databases: would change A .github/workflows/aps-agent-rules.yml, A AGENTS.md, A docs/agents/domain.md, A docs/agents/issue-tracker.md, A docs/agents/triage-labels.md"
  same "a dry run pushes no branch" "$(git -C "$work/remote/Databases.git" for-each-ref --format='%(refname)' refs/heads)" refs/heads/main
  same "a dry run opens no PR" "$(pr_count)" 0
  local branch="chore/agent-rules-${b:0:7}" t
  for t in Databases ia totem; do
    must_pass "sync $t" run sync "$t"
    says "sync $t opens a PR" "$t: opened https://example.invalid/pull"
  done
  same "sync opens one draft PR per changed repo" "$(grep -c -F -e '--draft' "$work/gh.log")" 3
  must_pass "ia's PR is a draft from its branch" grep -q -F -- "pr create -R APS-Conecta/ia --draft --head $branch" "$work/gh.log"
  local got="$work/got"
  mkdir -p "$got"
  for t in Databases ia totem; do
    git -C "$work/remote/$t.git" archive "$branch" | tar -x -C "$got" --one-top-level="$t"
    must_pass "the PR branch of $t passes the check" run check "$t" "$( [ "$t" = Databases ] && echo private || echo public)" "$got/$t"
  done
  same "sync creates AGENTS.md with an empty This repo section" "$(tail -n 1 "$got/Databases/AGENTS.md")" "## This repo"
  holds "sync renders a private repo's visibility" "$(tracker Databases private)" "$got/Databases/docs/agents/issue-tracker.md"
  same "sync keeps hand-written rules under This repo" "$(sed -n '/^## This repo$/,$p' "$got/ia/AGENTS.md")" \
    "$(printf '## This repo\n\n# AGENTS.md — ia\n\n- Keep the Model pin.')"
  same "sync keeps the text above a stale block" "$(head -n 2 "$got/totem/AGENTS.md")" \
    "$(printf 'Text above the block.\n%s' "$(marker "$b")")"
  same "sync keeps the text below a stale block" "$(tail -n 2 "$got/totem/AGENTS.md")" "$(printf '## This repo\n- Run make test.')"
  same "the sync commit's author is main's" "$(git -C "$work/remote/ia.git" log -1 --format='%an <%ae>' "$branch")" \
    "Main Author <main@example.invalid>"
  must_pass "a second sync" run sync ia
  says "a second sync opens nothing" "ia: $branch is already pushed"
  same "a second sync opens no PR" "$(pr_count)" 3
  git -C "$work/remote/totem.git" update-ref refs/heads/main "refs/heads/$branch"
  must_pass "sync after the PR merged" run sync totem
  says "sync after the PR merged changes nothing" "totem: up to date at $b"
  must_fail "sync refuses a repo outside the targets" "foo is not a target repo" run sync foo

  # report
  must_pass "report on a merged block" run report totem
  says "report on a merged block" "totem: up to date at $b"
  must_pass "report on hand-written rules" run report ia
  says "report on hand-written rules" "ia: no marker, main is at $b"
  must_pass "report on no AGENTS.md" run report Databases
  says "report on no AGENTS.md" "Databases: no marker, main is at $b"

  # A source commit on main that is newer than totem's marker; HEAD ahead of main
  printf -- '- Fixture rule added at c.\n' >> "$src/agents/block.md"
  git -C "$src" commit -q -am c && git -C "$src" push -q origin main
  c="$(git -C "$src" rev-parse HEAD)"
  must_pass "report on a marker behind main" run report totem
  says "report on a marker behind main" "totem: behind, marker $b, main $c"
  printf -- '- Fixture rule added at d.\n' >> "$src/agents/block.md"
  git -C "$src" commit -q -am d
  must_fail "a pushing sync from a HEAD ahead of main" "are not main's: sync from an up-to-date main" run sync totem
  must_pass "a dry run from a HEAD ahead of main" run sync --dry-run totem
  says "a dry run from a HEAD ahead of main" "totem: would change M .github/workflows/aps-agent-rules.yml, M AGENTS.md"
  same "a refused or dry sync opens no PR" "$(pr_count)" 3

  # --all runs every target and goes on past those the fixture remote lacks
  # RESULT_LINE — a target's result line, as report or sync prints it
  local RESULT_LINE='^[^ ]+: (failed|behind|no marker|up to date|would change|[^ ]+ is already pushed)'
  must_fail "report --all" "gestion-aio: failed" run report --all
  says "report --all reports each target" "totem: behind, marker $b, main $c"
  says "report --all goes on to the last target" "totem: behind"
  same "report --all reports every target once" "$(grep -c -E "$RESULT_LINE" <<<"$out")" "${#TARGETS[@]}"
  must_fail "sync --dry-run --all" "side_menu: failed" run sync --dry-run --all
  says "sync --dry-run --all renders each fixture target" "totem: would change M .github/workflows/aps-agent-rules.yml, M AGENTS.md"
  same "sync --dry-run --all reports every target once" "$(grep -c -E "$RESULT_LINE" <<<"$out")" "${#TARGETS[@]}"
  same "sync --dry-run --all opens no PR" "$(pr_count)" 3
  for t in "${TARGETS[@]}"; do [ -d "$work/remote/$t.git" ] || publish "$t"; done
  must_pass "report --all with every target present" run report --all
  same "report --all with every target present reports each once" "$(grep -c -E "$RESULT_LINE" <<<"$out")" "${#TARGETS[@]}"

  [ "$failures" -eq 0 ] || die "self-test failed"
  echo "agent-rules: self-test ok"
}

case "${1:-}" in
  --self-test) self_test ;;
  render)
    [ "$#" -eq 4 ] || usage
    commit="$(source_commit HEAD)"
    render "$commit" "$2" "$3" "$4"
    ;;
  check)
    [ "$#" -eq 3 ] || [ "$#" -eq 4 ] || usage
    check "$2" "$3" "${4:-.}"
    ;;
  sync)
    dry=""
    if [ "${2:-}" = --dry-run ]; then dry=--dry-run; shift; fi
    [ "$#" -eq 2 ] || usage
    if [ "$2" = --all ]; then each_target sync ${dry:+"$dry"}; else sync_repo "$dry" "$2"; fi
    ;;
  report)
    [ "$#" -eq 2 ] || usage
    if [ "$2" = --all ]; then each_target report; else report_repo "$2"; fi
    ;;
  *) usage ;;
esac
