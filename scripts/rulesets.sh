#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# rulesets/NAME.json holds the org ruleset NAME for gh api -X PUT orgs/APS-Conecta/rulesets/<id> --input FILE (POST
# orgs/APS-Conecta/rulesets creates it). aps-agent-rules goes through rulesets.sh render (--input -), which adds the
# TARGETS of scripts/agent-rules.sh as its repository list. rulesets.sh --self-test runs fixture TARGETS.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

die() { echo "rulesets: $*" >&2; exit 1; }

# render — rulesets/aps-agent-rules.json, the TARGETS of scripts/agent-rules.sh as its repository list
render() {
  local TARGETS=()
  eval "$(awk '/^TARGETS=\(/ { f = 1 } f { print } f && /\)$/ { exit }' "$ROOT/scripts/agent-rules.sh")"
  [ "${#TARGETS[@]}" -gt 0 ] || die "scripts/agent-rules.sh defines no TARGETS"
  jq --args '.conditions.repository_name.include = $ARGS.positional' "${TARGETS[@]}" < "$ROOT/rulesets/aps-agent-rules.json"
}

self_test() {
  local want got
  work="$(mktemp -d)" && trap 'rm -rf "$work"' EXIT
  # The targets as agent-rules.sh lists them when it refuses another repo
  want="$(bash "$ROOT/scripts/agent-rules.sh" report none 2>&1 | sed -n 's/.*; the targets are: //p')" || true
  got="$(render | jq -r '.conditions.repository_name.include // [] | join(" ")')"
  [ "$got" = "$want" ] || die "self-test: aps-agent-rules targets '$got', want '$want'"
  cp -R "$ROOT/rulesets" "$work/" && mkdir "$work/scripts" && cp "$ROOT/scripts/rulesets.sh" "$work/scripts/"
  printf '# TARGETS=(x y)\nTARGETS=(a b)\nTARGETS+=(c)\n' > "$work/scripts/agent-rules.sh"
  got="$(bash "$work/scripts/rulesets.sh" render | jq -c .conditions.repository_name.include)"
  [ "$got" = '["a","b"]' ] || die "self-test: a one-line TARGETS after a commented one renders $got, want [\"a\",\"b\"]"
  printf '# TARGETS=(x y)\n' > "$work/scripts/agent-rules.sh"
  got="$(bash "$work/scripts/rulesets.sh" render 2>&1)" && die "self-test: no TARGETS rendered $got"
  [[ "$got" == *"defines no TARGETS"* ]] || die "self-test: no TARGETS failed without naming it: $got"
  bash "$ROOT/scripts/rulesets.sh" render extra 2>/dev/null && die "self-test: render took an argument"
  echo "rulesets: self-test ok"
}

case "${1:-} $#" in
  "--self-test 1") self_test ;;
  "render 1") render ;;
  *) die "usage: see the header of scripts/rulesets.sh" ;;
esac
