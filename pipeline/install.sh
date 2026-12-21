#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Links this checkout's pipeline into the box's Claude Code (spec APS-Conecta/.github#80). Run it from the checkout
# the box should follow; it is idempotent and prints one line per item.
#   <claude>/skills/aps-pipeline, <claude>/skills/aps-plan-review: links to pipeline/skills/<name>. Through its link,
#     the aps-pipeline skill reaches the command (aps-pipeline.mjs) and the ticket workflow (ticket.workflow.js).
#   <claude>/settings.json: one PreToolUse hook for Bash, Read, Grep and Glob that runs lib/box-guard.mjs in every
#     session on the box. An older box-guard entry is replaced; every other setting stays.
# <claude> is $CLAUDE_CONFIG_DIR (default ~/.claude). Nothing else is linked or written: no credentials or env files.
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

# hook FILE: FILE's PreToolUse list keeps every hook but box-guard's, then gets this checkout's box-guard entry
hook() {
  local file="$1" src='{}' new at cmd="node \"$PIPE/lib/box-guard.mjs\""
  [ -f "$file" ] && src="$(<"$file")"
  new="$(jq --arg cmd "$cmd" '.hooks.PreToolUse = ([(.hooks.PreToolUse // [])[]
      | .hooks = [(.hooks // [])[] | select((.command // "") | test("box-guard\\.mjs") | not)] | select(.hooks != [])]
    + [{matcher: "Bash|Read|Grep|Glob", hooks: [{type: "command", command: $cmd}]}])' <<<"$src" 2>/dev/null)" \
    || die "$file is not valid JSON; fix it first"
  if [ -f "$file" ] && [ "$new" = "$(jq . <<<"$src")" ]; then echo "unchanged $file"; return; fi
  # Write through a link, so a linked settings.json stays linked.
  mkdir -p "$(dirname "$file")" && at="$(readlink -f "$file")"
  printf '%s\n' "$new" > "$at.$$" && mv "$at.$$" "$at"
  echo "hooked $file -> $cmd"
}

install() {
  local claude="${CLAUDE_CONFIG_DIR:-$HOME/.claude}" s
  command -v jq >/dev/null || die "jq is required; install it first"
  for s in "${SKILLS[@]}"; do link "$PIPE/skills/$s" "$claude/skills/$s"; done
  hook "$claude/settings.json"
}

self_test() {
  local out got want s
  home="$(mktemp -d)" && trap 'rm -rf "$home"' EXIT
  run() { env -u CLAUDE_CONFIG_DIR HOME="$home" bash "$PIPE/install.sh" "$@"; }
  out="$(run 2>&1)" || die "self-test: install failed: $out"
  for s in "${SKILLS[@]}"; do
    [ -f "$home/.claude/skills/$s/SKILL.md" ] || die "self-test: ~/.claude/skills/$s has no SKILL.md"
    [ "$(readlink "$home/.claude/skills/$s")" = "$PIPE/skills/$s" ] || die "self-test: $s is not linked to $PIPE/skills/$s"
  done
  got="$(jq -c '.hooks.PreToolUse' "$home/.claude/settings.json")"
  want="[{\"matcher\":\"Bash|Read|Grep|Glob\",\"hooks\":[{\"type\":\"command\",\"command\":\"node \\\"$PIPE/lib/box-guard.mjs\\\"\"}]}]"
  [ "$got" = "$want" ] || die "self-test: settings.json holds $got, want $want"
  want=".claude .claude/settings.json .claude/skills .claude/skills/aps-pipeline .claude/skills/aps-plan-review"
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
  rm -r "$home/.claude/skills/aps-plan-review"
  # Other settings and hooks stay, in box-guard's group too; an older box-guard hook (another checkout's path) is
  # replaced, never doubled; a linked settings.json stays linked.
  printf '%s\n' '{"model":"opus","hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[{"type":"command","command":"other.sh"},
    {"type":"command","command":"node /old/pipeline/lib/box-guard.mjs"}]}]}}' > "$home/real.json"
  ln -sf "$home/real.json" "$home/.claude/settings.json"
  run >/dev/null
  got="$(jq -c '[.model, [.hooks.PreToolUse[].hooks[].command]]' "$home/.claude/settings.json")"
  [ "$got" = "[\"opus\",[\"other.sh\",\"node \\\"$PIPE/lib/box-guard.mjs\\\"\"]]" ] || die "self-test: settings merge gave $got"
  [ -L "$home/.claude/settings.json" ] || die "self-test: a linked settings.json was replaced by a file"
  rm "$home/.claude/settings.json"
  echo '{oops' > "$home/.claude/settings.json"
  out="$(run 2>&1)" && die "self-test: install took a settings.json that is not JSON: $out"
  [ "$(<"$home/.claude/settings.json")" = '{oops' ] || die "self-test: a bad settings.json was overwritten"
  out="$(CLAUDE_CONFIG_DIR="$home/c" HOME="$home" bash "$PIPE/install.sh")"
  if [ ! -L "$home/c/skills/aps-pipeline" ] || [ ! -f "$home/c/settings.json" ]; then
    die "self-test: CLAUDE_CONFIG_DIR was not followed: $out"
  fi
  run --bogus 2>/dev/null && die "self-test: install took an unknown argument"
  # Without jq, install stops before it changes anything.
  mkdir "$home/bin" && ln -s "$(command -v dirname)" "$home/bin/"
  out="$(env -u CLAUDE_CONFIG_DIR HOME="$home/nojq" PATH="$home/bin" "$BASH" "$PIPE/install.sh" 2>&1)" && die "self-test: install ran without jq"
  if [[ "$out" != *"jq is required"* ]] || [ -e "$home/nojq" ]; then die "self-test: a missing jq gave: $out"; fi
  echo "install: self-test ok"
}

case "${1:-} $#" in
  " 0") install ;;
  "--self-test 1") self_test ;;
  *) die "usage: install.sh [--self-test]" ;;
esac
