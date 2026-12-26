#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The shared loading check (spec APS-Conecta/.github#117, «Org check»): every wait shows aps-common's Spinner.
# It reads every file under the paths it is given (a caller gives the repo root) and reports file:line for
#
#   a text that opens with a gerund (a word ending -ando, -iendo, -yendo or, in a fork's English source string,
#   -ing, in any case) and ends with an ellipsis (… or ...): at the start of a line or after > ' " or `, and up to
#   a ' " ` < or the end of the line («Cargando…», 'Loading …'). A text on a line that holds label= or label: is
#   the Spinner's screen-reader label and passes (APS-Conecta/.github#118);
#   a spinner of its own: NcLoadingIcon or one of core's icon-loading classes.
#
# It skips .git, the folders aps-common's copies and other people's code sit in (any node_modules or vendor,
# aps-common's PHP half vendor/aps/common/src with it), and, under each path, src/aps (aps-common's JS half) and
# what a bundler writes (js/, dist/, any *.min.js and *.map); a binary file (one that holds a NUL byte) is not
# read. It fails when no path is given, a path does not exist or the paths hold no text file, so a wrong path
# can't pass on nothing.
#
#   loading-check.sh PATH...      check each PATH, a file or a directory; paths are reported as given, without a leading ./
#   loading-check.sh --self-test  fixture trees that must pass and must fail
set -euo pipefail

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$SELF_DIR/.."

die() { echo "loading-check: $*" >&2; exit 1; }

# check_paths PATH... — the rule, over the files under PATH... Prints file:line for every wait of its own and
# returns 1; returns 1 too, with a line on stderr, when no path is given, a path does not exist or it read no
# text file.
check_paths() {
  local files=() skipped=(-name .git -o -name node_modules -o -name vendor -o -name '*.min.js' -o -name '*.map') path
  [ "$#" -gt 0 ] || { echo "loading-check: no path given" >&2; return 1; }
  for path in "$@"; do
    [ -e "$path" ] || { echo "loading-check: $path does not exist" >&2; return 1; }
    skipped+=(-o -path "${path%/}/src/aps" -o -path "${path%/}/js" -o -path "${path%/}/dist")
  done
  mapfile -d '' files < <(find "$@" \( "${skipped[@]}" \) -prune -o -type f -print0 | sort -z)

  perl -e '
    use strict; use warnings; use utf8;
    binmode STDOUT, ":encoding(UTF-8)"; binmode STDERR, ":encoding(UTF-8)";
    my $text = qr{(?:^|[>\x27"`])[ \t]*\K(?i:\p{L}+(?:ando|iendo|yendo|ing))\b[^\x27"`<>\n]*?(?:…|\.\.\.)(?=[ \t]*(?:[\x27"`<]|$))};
    my $spinner = qr{\bNcLoadingIcon\b|\bicon-loading[\w-]*};
    my $label = qr{\blabel[=:]};
    my ($read, $found) = (0, 0);
    for my $file (@ARGV) {
      open my $in, "<:raw", $file or die "loading-check: cannot read $file: $!\n";
      my $whole = do { local $/; <$in> };
      next if $whole =~ /\0/;
      $read++;
      utf8::decode($whole);
      (my $shown = $file) =~ s{^\./}{};
      utf8::decode($shown);
      my $n = 0;
      for my $line (split /\r?\n/, $whole) {
        $n++;
        my @hits = $line =~ /$spinner/g;
        push @hits, $line =~ /$text/g unless $line =~ $label;
        printf "%s:%d: «%s» is a wait of its own: use aps-common\x27s Spinner, a text as its label\n", $shown, $n, $_ for @hits;
        $found ||= @hits;
      }
    }
    print STDERR "loading-check: no text file under the paths: nothing was checked\n" unless $read;
    exit($found || !$read ? 1 : 0);
  ' -- "${files[@]}"
}

self_test() {
  local failures=0
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT

  # fixture NAME — a copy of tests/loading-fixture, a tree that passes the rule
  fixture() {
    cp -r "$ROOT/tests/loading-fixture" "$work/$1"
    echo "$work/$1"
  }

  # must_pass NAME DIR PATH... — checking PATH... inside DIR must pass with no output
  must_pass() {
    local name="$1" dir="$2" out
    shift 2
    if ! out="$(cd "$dir" && check_paths "$@" 2>&1)" || [ -n "$out" ]; then
      printf 'self-test: %s should pass, reported:\n%s\n' "$name" "$out"; failures=1
    fi
  }

  # must_report NAME DIR LINES PATH... — checking PATH... inside DIR must fail with exactly LINES, one report a
  # line
  must_report() {
    local name="$1" dir="$2" want="$3" out
    shift 3
    if out="$(cd "$dir" && check_paths "$@" 2>&1)"; then
      printf 'self-test: %s should fail, passed with:\n%s\n' "$name" "$out"; failures=1
    elif [ "$out" != "$want" ]; then
      printf 'self-test: %s reported:\n%s\ninstead of:\n%s\n' "$name" "$out" "$want"; failures=1
    fi
  }

  # want_report PATH:LINE FORM — adds the report of FORM at PATH:LINE to want, one report a line
  want_report() { want+="${want:+$'\n'}$1: «$2» $own"; }

  # want_hits PATH LINE:FORM... — sets want to the report of each FORM at PATH:LINE, one report a line
  want_hits() {
    local path="$1" hit
    shift
    want=""
    for hit in "$@"; do want_report "$path:${hit%%:*}" "${hit#*:}"; done
  }

  # The advice that ends each report.
  local own="is a wait of its own: use aps-common's Spinner, a text as its label" d want skip

  d="$(fixture good)"
  must_pass "a status line whose gerund does not open it, a plain verb, the Spinner's label in each form (label=, :label=, label:) and aps-common's copies under src/aps and vendor/aps/common/src" "$d" .

  # The fail fixtures, one file per kind of wait.
  d="$ROOT/tests/loading-fixture-fail"
  want_hits src/Waits.vue 5:Cargando… 6:Guardando… 8:"Cargando las calles…"
  must_report "a Spanish gerund wait: in a text node, a busy label and alone on its line" "$d" "$want" src/Waits.vue
  want_hits src/strings.js "4:Loading …" "5:Saving …"
  must_report "a fork's English source string" "$d" "$want" src/strings.js
  want_hits src/Busy.vue 4:NcLoadingIcon
  must_report "a bare NcLoadingIcon" "$d" "$want" src/Busy.vue
  want_hits templates/main.php 5:icon-loading
  must_report "core's icon-loading class outside the shared piece" "$d" "$want" templates/main.php

  d="$(fixture forms)"
  printf '%s\n' '<p>Exportando...</p>' "'subiendo…'" '"Leyendo el archivo…"' "\`Procesando \${n} filas…\`" \
    $'\tConsultando…' $'Saving...\r' '<span class="icon-loading-small"></span>' "'Cargando datos'" \
    "'Cargando… espera'" "'Datos. Guardando…'" '<Spinner label="Cargando…" />' "'Cargando…'" "'GUARDANDO…'" \
    "'Importando… '" > "$d/src/forms.txt"
  want_hits src/forms.txt 1:Exportando... 2:subiendo… 3:"Leyendo el archivo…" 4:"Procesando \${n} filas…" \
    5:Consultando… 6:Saving... 7:icon-loading-small 12:Cargando… 13:GUARDANDO… 14:Importando…
  must_report "each gerund ending (-ando, -iendo, -yendo, -ing) in any case, both ellipses, each opener and close, \
a CRLF line and icon-loading-small; not a gerund text with no closing ellipsis or one it does not open, nor beyond \
the label's own line" "$d" "$want" .

  d="$(fixture skipped)"
  for skip in .git node_modules lib/vendor js dist src/aps/deep; do
    mkdir -p "$d/$skip"
    printf '<NcLoadingIcon />\n' > "$d/$skip/x.vue"
  done
  printf '<NcLoadingIcon />\n' | tee "$d/app.min.js" "$d/src/app.js.map" "$d/src/main.js" > /dev/null
  mkdir -p "$d/tests/js" && printf '<NcLoadingIcon />\n' > "$d/tests/js/x.vue"
  want_hits src/main.js 1:NcLoadingIcon
  want_report tests/js/x.vue:1 NcLoadingIcon
  must_report "skipped: .git, vendor and node_modules at any depth, src/aps, js/, dist/, *.min.js and *.map; read: a file beside src/aps and a js/ below the root" "$d" "$want" .

  d="$(fixture paths)"
  mkdir -p "$d/legacy/js"
  printf "'Cargando…'\n" | tee "$d/legacy/old.js" "$d/legacy/js/built.js" > /dev/null
  printf 'PNG\0icon-loading\n' > "$d/src/logo.png"
  must_pass "only the paths are read: a file outside them is not; a binary file is not read" "$d" src/App.vue src/logo.png
  want_hits legacy/old.js 1:Cargando…
  must_report "a directory path, reported without its leading ./; js/ under it is skipped" "$d" "$want" ./legacy
  must_report "a file path" "$d" "$want" src/App.vue legacy/old.js

  d="$work/empty"; mkdir -p "$d"; : > "$d/empty.md"
  must_pass "an empty file" "$d" empty.md
  printf '\0' > "$d/blob.bin"
  must_report "no text file" "$d" "loading-check: no text file under the paths: nothing was checked" blob.bin
  must_report "a path that does not exist" "$d" "loading-check: nope does not exist" empty.md nope
  must_report "no path" "$d" "loading-check: no path given"

  [ "$failures" -eq 0 ] || die "self-test failed"
  echo "loading-check: self-test ok"
}

case "${1:-}" in
  --self-test) self_test ;;
  *) check_paths "$@" || die "a wait must use aps-common's Spinner" ;;
esac
