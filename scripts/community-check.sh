#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Checks the org's community files against spec APS-Conecta/.github#22, so the caps stay
# enforced in CI instead of by hand:
#
#   profile/README.md                at most 45 lines
#   CONTRIBUTING.md                  at most 15 lines
#   SECURITY.md                      at most 8 lines
#   .github/PULL_REQUEST_TEMPLATE.md at most 10 lines
#   CODE_OF_CONDUCT.md               at most 86 lines, the Contributor Covenant 2.1's length
#   each of the five exists and is not empty
#   CODE_OF_CONDUCT.md has one line naming both reporting routes, «Report content» →
#     «Report to repository admins» and «Report abuse»: its channel line
#   none of the other four contains (case-insensitive): privad, private, aprobaci,
#     approval, hackerone, apsconecta.cl; CODE_OF_CONDUCT.md is the Covenant verbatim, whose
#     own text says «privado», and is not scanned
#   every .github/ISSUE_TEMPLATE/*.yml or *.yaml carries a top-level `type:` of
#     Bug or Task, and both types are present; config.yml/config.yaml is GitHub's
#     chooser, not a form, and is not checked
#   a form of type Bug has the fields «Qué pasa» and «Qué hacer mientras tanto», both optional
#
# A "line" is a physical line, blank or not; the whole file counts.
#
#   community-check.sh [DIR]        check DIR's tree (default: this repository)
#   community-check.sh --self-test  fixture trees that must fail, then the live check
set -euo pipefail

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$SELF_DIR/.."

fail() { echo "community-check: $*" >&2; bad=1; }
die() { echo "community-check: $*" >&2; exit 1; }

lines() { awk 'END { print NR }' "$1"; }

# The Código de conducta's two reporting routes, which its channel line names together.
CHANNEL_ADMINS='«Report content» → «Report to repository admins»'
CHANNEL_ABUSE='«Report abuse»'

# has_optional_field FORM LABEL — FORM has a field labelled LABEL that is not required
has_optional_field() {
  awk -v label="      label: $2" '
    function end_field() { if (named && !required) found = 1; named = required = 0 }
    /^  - / { end_field() }
    $0 == label { named = 1 }
    /^      required: *true/ { required = 1 }
    END { end_field(); exit !found }' "$1"
}

# check_tree DIR — the contract, over one tree. Sets bad=1 and reports every violation.
check_tree() {
  local dir="$1" bad=0 f l n t types="" scanned=()
  local -A cap=([profile/README.md]=45 [CONTRIBUTING.md]=15 [SECURITY.md]=8
    [.github/PULL_REQUEST_TEMPLATE.md]=10 [CODE_OF_CONDUCT.md]=86)

  for f in "${!cap[@]}"; do
    if [ ! -f "$dir/$f" ]; then
      fail "$f is missing"
      continue
    fi
    # The Código de conducta is the Covenant verbatim: its own words stay out of the banned-word scan.
    [ "$f" = CODE_OF_CONDUCT.md ] || scanned+=("$dir/$f")
    n="$(lines "$dir/$f")"
    if [ "$n" -eq 0 ]; then
      fail "$f is empty"
    elif [ "$n" -gt "${cap[$f]}" ]; then
      fail "$f is $n lines, at most ${cap[$f]}"
    fi
  done

  if [ -f "$dir/CODE_OF_CONDUCT.md" ] && ! awk -v admins="$CHANNEL_ADMINS" -v abuse="$CHANNEL_ABUSE" \
    'index($0, admins) && index($0, abuse) { found = 1 } END { exit !found }' "$dir/CODE_OF_CONDUCT.md"; then
    fail "CODE_OF_CONDUCT.md has no channel line naming both $CHANNEL_ADMINS and $CHANNEL_ABUSE"
  fi

  if [ "${#scanned[@]}" -gt 0 ] && grep -riEn 'privad|private|aprobaci|approval|hackerone|apsconecta\.cl' "${scanned[@]}"; then
    fail "a banned word is in a community file (see matches above)"
  fi

  local base
  for f in "$dir"/.github/ISSUE_TEMPLATE/*.yml "$dir"/.github/ISSUE_TEMPLATE/*.yaml; do
    [ -f "$f" ] || continue
    base="$(basename "$f")"
    [ "$base" = config.yml ] || [ "$base" = config.yaml ] && continue   # the chooser, not a form
    t="$(grep -E '^type:[[:space:]]*(Bug|Task)[[:space:]]*$' "$f" | head -1 | sed 's/^type:[[:space:]]*//;s/[[:space:]]*$//' || true)"
    if [ -z "$t" ]; then
      fail "$base carries no top-level type: Bug or Task"
    else
      types="$types $t"
    fi
    [ "$t" = Bug ] || continue
    for l in 'Qué pasa' 'Qué hacer mientras tanto'; do
      has_optional_field "$f" "$l" || fail "$base has no optional «$l» field"
    done
  done
  [[ "$types" == *Bug* ]] || fail "no issue form carries type: Bug"
  [[ "$types" == *Task* ]] || fail "no issue form carries type: Task"

  return "$bad"
}

self_test() {
  local failures=0
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT

  # fixture NAME — a tree that passes the whole contract
  fixture() {
    local d="$work/$1" f
    mkdir -p "$d/.github/ISSUE_TEMPLATE" "$d/profile"
    for f in profile/README.md CONTRIBUTING.md SECURITY.md CODE_OF_CONDUCT.md .github/PULL_REQUEST_TEMPLATE.md \
      .github/ISSUE_TEMPLATE/bug.yml .github/ISSUE_TEMPLATE/task.yml; do
      cp "$ROOT/$f" "$d/$f"
    done
    echo "$d"
  }

  # pad FILE N — append filler lines until FILE has N lines
  pad() {
    while [ "$(lines "$1")" -lt "$2" ]; do printf 'línea de relleno\n' >> "$1"; done
  }

  # must_pass NAME DIR — the fixture must pass
  must_pass() {
    if ! check_tree "$2" 2>"$work/pass.err"; then
      echo "self-test: $1 should pass, failed:"; cat "$work/pass.err"; failures=1
    fi
  }

  # must_fail NAME DIR PATTERN [ABSENT] — the fixture must fail naming PATTERN, and not ABSENT when given
  must_fail() {
    local out
    if out="$(check_tree "$2" 2>&1)"; then
      echo "self-test: $1 should fail, passed"; failures=1
    elif ! grep -q "$3" <<<"$out"; then
      echo "self-test: $1 failed without naming '$3':"; echo "$out"; failures=1
    elif [ -n "${4:-}" ] && grep -q "$4" <<<"$out"; then
      echo "self-test: $1 failed naming '$4' as well:"; echo "$out"; failures=1
    fi
  }

  local d f
  d="$(fixture good)"
  must_pass "a tree that meets the contract" "$d"

  # The caps from APS-Conecta/.github#22, written here apart from check_tree's: each file at its
  # cap passes, one line over fails.
  local -A expected_cap=([profile/README.md]=45 [CONTRIBUTING.md]=15 [SECURITY.md]=8
    [.github/PULL_REQUEST_TEMPLATE.md]=10 [CODE_OF_CONDUCT.md]=86)
  for f in "${!expected_cap[@]}"; do
    d="$(fixture "at-cap-${f//\//-}")"; pad "$d/$f" "${expected_cap[$f]}"
    must_pass "$f at its cap of ${expected_cap[$f]} lines" "$d"
    d="$(fixture "over-cap-${f//\//-}")"; pad "$d/$f" "$((expected_cap[$f] + 1))"
    must_fail "$f over its cap" "$d" "$f is $((expected_cap[$f] + 1)) lines, at most ${expected_cap[$f]}"
  done

  d="$(fixture contributing-empty)"; : > "$d/CONTRIBUTING.md"
  must_fail "CONTRIBUTING.md empty" "$d" "CONTRIBUTING.md is empty"

  d="$(fixture no-security)"; rm "$d/SECURITY.md"
  must_fail "SECURITY.md missing" "$d" "SECURITY.md is missing"

  d="$(fixture no-code-of-conduct)"; rm "$d/CODE_OF_CONDUCT.md"
  must_fail "no Código de conducta" "$d" "CODE_OF_CONDUCT.md is missing" "has no channel line"

  d="$(fixture no-channel-line)"
  sed -i 's/«Report content» → «Report to repository admins».*aparezca\./[INSERTAR MÉTODO DE CONTACTO]./' "$d/CODE_OF_CONDUCT.md"
  must_fail "the Covenant's contact placeholder instead of the channel line" "$d" "CODE_OF_CONDUCT.md has no channel line"

  d="$(fixture channel-without-fallback)"
  sed -i 's/, o de «Report abuse» ante GitHub donde esa opción no aparezca//' "$d/CODE_OF_CONDUCT.md"
  must_fail "a channel line without «Report abuse»" "$d" "CODE_OF_CONDUCT.md has no channel line"

  d="$(fixture channel-without-admins)"
  sed -i 's/«Report content» → «Report to repository admins» en el issue, el pull request o el comentario, o de //' "$d/CODE_OF_CONDUCT.md"
  must_fail "a channel line without «Report to repository admins»" "$d" "CODE_OF_CONDUCT.md has no channel line"

  # The two routes on two lines, the leading blank line dropped so the length stays at the cap.
  d="$(fixture channel-split)"
  sed -i -e 1d -e 's/, o de «Report abuse»/,\no de «Report abuse»/' "$d/CODE_OF_CONDUCT.md"
  must_fail "the two routes on separate lines" "$d" "CODE_OF_CONDUCT.md has no channel line"

  d="$(fixture code-of-conduct-banned-word)"
  sed -i '1s/^/una línea con private dentro/' "$d/CODE_OF_CONDUCT.md"
  must_pass "a banned word in the Código de conducta, the Covenant's own text" "$d"

  d="$(fixture no-security-banned)"
  rm "$d/SECURITY.md"; printf 'a line with private inside\n' >> "$d/CONTRIBUTING.md"
  must_fail "banned word still reported beside a missing file" "$d" "banned word"

  local word
  for word in privad private aprobaci approval hackerone apsconecta.cl; do
    d="$(fixture "word-$word")"
    printf 'una línea con %s dentro\n' "$word" >> "$d/SECURITY.md"
    must_fail "banned word «$word»" "$d" "banned word"
  done

  d="$(fixture form-untyped)"
  sed -i '/^type:/d' "$d/.github/ISSUE_TEMPLATE/bug.yml"
  must_fail "form without a type" "$d" "bug.yml carries no top-level"

  d="$(fixture form-foreign-type)"
  sed -i 's/^type: Bug$/type: Feature/' "$d/.github/ISSUE_TEMPLATE/bug.yml"
  must_fail "form with a foreign type" "$d" "bug.yml carries no top-level"

  # The two Spanish fields of APS-Conecta/.github#111, each one absent, then required.
  local label
  for label in 'Qué pasa' 'Qué hacer mientras tanto'; do
    d="$(fixture "no-field-${label// /-}")"
    sed -i "s/label: $label\$/label: Other/" "$d/.github/ISSUE_TEMPLATE/bug.yml"
    must_fail "a bug form without «$label»" "$d" "bug.yml has no optional «$label» field"

    d="$(fixture "required-field-${label// /-}")"
    sed -i "/label: $label\$/{n;s/\$/\n    validations:\n      required: true/}" "$d/.github/ISSUE_TEMPLATE/bug.yml"
    must_fail "a bug form that requires «$label»" "$d" "bug.yml has no optional «$label» field"
  done

  d="$(fixture required-field-after)"
  printf '  - type: textarea\n    attributes:\n      label: Other\n    validations:\n      required: true\n' >> "$d/.github/ISSUE_TEMPLATE/bug.yml"
  must_pass "a required field after the two optional ones" "$d"

  d="$(fixture no-task)"; rm "$d/.github/ISSUE_TEMPLATE/task.yml"
  must_fail "no form carries type: Task" "$d" "no issue form carries type: Task"

  d="$(fixture form-yaml-untyped)"
  rm "$d/.github/ISSUE_TEMPLATE/bug.yml"
  printf 'name: Feature\ndescription: Something new.\nbody:\n  - type: textarea\n' > "$d/.github/ISSUE_TEMPLATE/feature.yaml"
  must_fail "an untyped .yaml form does not escape" "$d" "feature.yaml carries no top-level"

  d="$(fixture form-yaml-typed)"
  mv "$d/.github/ISSUE_TEMPLATE/bug.yml" "$d/.github/ISSUE_TEMPLATE/bug.yaml"
  must_pass "a typed .yaml form counts as a form" "$d"

  d="$(fixture with-chooser)"
  printf 'blank_issues_enabled: false\n' > "$d/.github/ISSUE_TEMPLATE/config.yml"
  must_pass "config.yml, the chooser, is not a form" "$d"

  [ "$failures" -eq 0 ] || die "self-test failed"
  echo "community-check: self-test ok"

  check_tree "$ROOT" || die "this repository's own community files fail the contract"
  echo "community-check: repository ok"
}

case "${1:-}" in
  --self-test) self_test ;;
  *) check_tree "${1:-$ROOT}" || die "community files fail the contract" ;;
esac
