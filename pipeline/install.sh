#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Links this checkout's pipeline into the box's Claude Code and pi (APS-Conecta/.github#62, spec #57). Run it from
# the checkout the box should follow; it is idempotent and prints one line per item.
#   <claude>/skills/aps-pipeline, <claude>/skills/aps-plan-review: links to pipeline/skills/<name>. Through its link,
#     the aps-pipeline skill reaches the command (aps-pipeline.mjs) and the ticket workflow (pi/ticket.workflow.js).
#   <pi>/agents/aps-worker.md: pipeline/pi/aps-worker.md with the absolute path of pipeline/pi/guard.mjs, so every
#     pipeline pi agent loads the guard. The guard lets only the workflow scripts beside it run.
# <claude> is $CLAUDE_CONFIG_DIR (default ~/.claude); <pi> is $PI_CODING_AGENT_DIR (default ~/.pi/agent).
# Nothing else is linked or written: no credentials, settings or env files.
#   install.sh               install
#   install.sh --self-test   install into a temporary HOME and check the result
set -euo pipefail

PIPE="$(cd "$(dirname "$0")" && pwd -P)"
SKILLS=(aps-pipeline aps-plan-review)

die() { echo "install: $*" >&2; exit 1; }

# link TARGET AT: AT becomes a link to TARGET; an older link is replaced, anything else is left alone
link() {
  local target="$1" at="$2"
  if [ -L "$at" ] && [ "$(readlink "$at")" = "$target" ]; then echo "unchanged $at"; return; fi
  if [ -e "$at" ] && [ ! -L "$at" ]; then die "$at exists and is not a link; move it away first"; fi
  mkdir -p "$(dirname "$at")"
  ln -sfn "$target" "$at"
  echo "linked $at -> $target"
}

# agent AT: the aps-worker template, its "@APS_GUARD@" entry set to the guard's absolute path, written to AT
agent() {
  local at="$1" body q='"@APS_GUARD@"' r="\"$PIPE/pi/guard.mjs\""
  [ -f "$PIPE/pi/guard.mjs" ] || die "$PIPE/pi/guard.mjs is missing"
  body="$(<"$PIPE/pi/aps-worker.md")"
  [[ "$body" == *"$q"* ]] || die "pipeline/pi/aps-worker.md has no $q entry"
  body="${body//"$q"/"$r"}"
  if [ -f "$at" ] && [ ! -L "$at" ] && [ "$(<"$at")" = "$body" ]; then echo "unchanged $at"; return; fi
  mkdir -p "$(dirname "$at")"
  rm -f "$at"
  printf '%s\n' "$body" > "$at"
  echo "rendered $at with the guard $PIPE/pi/guard.mjs"
}

install() {
  local claude="${CLAUDE_CONFIG_DIR:-$HOME/.claude}" pi="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}" s
  for s in "${SKILLS[@]}"; do link "$PIPE/skills/$s" "$claude/skills/$s"; done
  agent "$pi/agents/aps-worker.md"
}

self_test() {
  local out got want s
  home="$(mktemp -d)" && trap 'rm -rf "$home"' EXIT
  run() { env -u CLAUDE_CONFIG_DIR -u PI_CODING_AGENT_DIR HOME="$home" bash "$PIPE/install.sh" "$@"; }
  out="$(run 2>&1)" || die "self-test: install failed: $out"
  for s in "${SKILLS[@]}"; do
    [ -f "$home/.claude/skills/$s/SKILL.md" ] || die "self-test: ~/.claude/skills/$s has no SKILL.md"
    [ "$(readlink "$home/.claude/skills/$s")" = "$PIPE/skills/$s" ] || die "self-test: $s is not linked to $PIPE/skills/$s"
  done
  grep -qxF "extensions: [\"$PIPE/pi/guard.mjs\"]" "$home/.pi/agent/agents/aps-worker.md" \
    || die "self-test: aps-worker.md does not load $PIPE/pi/guard.mjs"
  want=".claude .claude/skills .claude/skills/aps-pipeline .claude/skills/aps-plan-review .pi .pi/agent .pi/agent/agents .pi/agent/agents/aps-worker.md"
  got="$(cd "$home" && find . -mindepth 1 | sed 's|^\./||' | LC_ALL=C sort | tr '\n' ' ')"
  [ "$got" = "$want " ] || die "self-test: install wrote $got, want $want"
  out="$(run)"
  [ "$(grep -c '^unchanged ' <<<"$out")/$(wc -l <<<"$out")" = 3/3 ] || die "self-test: a second install changed something: $out"
  ln -sfn "$home/old" "$home/.claude/skills/aps-pipeline"
  run >/dev/null
  [ "$(readlink "$home/.claude/skills/aps-pipeline")" = "$PIPE/skills/aps-pipeline" ] || die "self-test: an older link stayed"
  rm "$home/.claude/skills/aps-plan-review" && mkdir "$home/.claude/skills/aps-plan-review"
  out="$(run 2>&1)" && die "self-test: install replaced a directory: $out"
  [[ "$out" == *"is not a link"* ]] || die "self-test: a directory in the way failed without naming it: $out"
  out="$(CLAUDE_CONFIG_DIR="$home/c" PI_CODING_AGENT_DIR="$home/p" HOME="$home" bash "$PIPE/install.sh")"
  if [ ! -L "$home/c/skills/aps-pipeline" ] || [ ! -f "$home/p/agents/aps-worker.md" ]; then
    die "self-test: CLAUDE_CONFIG_DIR and PI_CODING_AGENT_DIR were not followed: $out"
  fi
  run --bogus 2>/dev/null && die "self-test: install took an unknown argument"
  echo "install: self-test ok"
}

case "${1:-} $#" in
  " 0") install ;;
  "--self-test 1") self_test ;;
  *) die "usage: install.sh [--self-test]" ;;
esac
