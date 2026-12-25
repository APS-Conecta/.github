#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The shared voice check (spec APS-Conecta/.github#30, «Voice check»): a text a person reads speaks in «tú».
# It reads every file under the paths it is given, the paths that hold text a person reads, and reports
# file:line for
#
#   a formal imperative, one of IMPERATIVES below (recursos-humanos' «usted» rule, the USTED list of
#   tests/unit/StringsTest.php at 604b40c, and the forms APS-Conecta/farmacia#136, APS-Conecta/estadistica#161,
#   APS-Conecta/totem#180 and APS-Conecta/territorio#299 list), opening a sentence: at the start of a line or after
#   . ! ? ¿ ¡ « " ' > or ` and any white space, line breaks included, or inside one, in any case: after , ; : or —,
#   opening a literal that continues one ending in a comma (side by side, or joined by + or .), or after y, e or o
#   unless a que or cuando at most 200 characters before it, with none of , ; : . ! ? ¿ ¡ between, makes it a
#   subjunctive; never as a code name, followed by : or =; nor, in lower case and without a pronoun, in one of
#   two shapes that hold a subjunctive too (APS-Conecta/.github#49): after «en cuanto … se», a verb in -e or -a
#   and o («en cuanto se reinicie o recargue»), with at most 200 characters and none of , ; : . ! ? ¿ ¡ between
#   «en cuanto» and se, and after y, e or o in the items, in lower case, of a list that «que el» and one word
#   introduce («implica que el script:»), up to the first sentence end or, in the verb's own item, the first , ;
#   or :. An imperative in either shape is missed («pulse» in «Avise en cuanto se corte o pulse Cancelar»). Near
#   them an imperative reads the same, so these stay reported: «mientras se abre o recargue», «en cuanto se corte
#   y recargue» and a list after «que debe seguir:» or «que la instale:»;
#   one of ENGLISH_FORMS (forms that are English words too, «update, retire and restore») opening a sentence;
#   one of IMPERATIVES, NOUN_FORMS (forms that are nouns too, «el cierre») or ENGLISH_FORMS with an attached
#   pronoun, anywhere, in any case, accents aside: a «tú» imperative ends -a (-ar verbs) or -e (-er/-ir) before
#   the pronoun, the «usted» form the other vowel («Ciérrelo», «Escríbalo»; in «tú» «Ciérralo», «Escríbelo»);
#   the word «usted», in any case.
#
# «Escriba Virtual», the «IA» section of that name (ia's CONTEXT.md), is a name, not an imperative, also where a
# line break and a comment's *, # or / sit between its two words. «usted» between « and » names the register
# and is not read as one; ustedes, the plural «tú» shares in es-CL, is another word.
# A code comment under a text path is read like any other line.
# It skips vendored folders (node_modules, vendor and Vendor) and .git, and a binary file (one that holds a NUL
# byte); it reads nothing outside the paths. It fails when no path is given, a path does not exist or the paths
# hold no text file, so a wrong path can't pass on nothing.
#
#   voice-check.sh PATH...      check each PATH, a file or a directory; paths are reported as given, without a leading ./
#   voice-check.sh --self-test  fixture trees that must pass and must fail
set -euo pipefail

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$SELF_DIR/.."

IMPERATIVES="Escriba Elija Revise Ingrese Seleccione Intente Recargue Avise Vuelva Agregue Cambie Descargue Suba
Guarde Confirme Pida Haga Pulse Presione Espere Verifique Asegúrese Indique Contacte Introduzca Inténtelo
Declare Quite Reclasifique Restaure Corrija Ponga Deje Cargue Dirija Acerque Toque Mire Escuche Finalice Marque
Actualice Compruebe Convierta"
NOUN_FORMS="Cierre"
ENGLISH_FORMS="Complete Retire"

die() { echo "voice-check: $*" >&2; exit 1; }

# check_paths PATH... — the rule, over the files under PATH... Prints file:line for every «usted» form and
# returns 1; returns 1 too, with a line on stderr, when no path is given, a path does not exist or it read no
# text file.
check_paths() {
  local files=() path
  [ "$#" -gt 0 ] || { echo "voice-check: no path given" >&2; return 1; }
  for path in "$@"; do
    [ -e "$path" ] || { echo "voice-check: $path does not exist" >&2; return 1; }
  done
  mapfile -d '' files < <(find "$@" -type d \( -name .git -o -name node_modules -o -name vendor -o -name Vendor \) \
    -prune -o -type f -print0 | sort -z)

  # Each file is read whole, so a sentence opener and its verb may sit on two lines; a report names the verb's
  # line.
  IMPERATIVES="$IMPERATIVES" NOUN_FORMS="$NOUN_FORMS" ENGLISH_FORMS="$ENGLISH_FORMS" perl -e '
    use strict; use warnings; use utf8;
    binmode STDOUT, ":encoding(UTF-8)"; binmode STDERR, ":encoding(UTF-8)";
    utf8::decode(my $list = $ENV{IMPERATIVES});
    utf8::decode(my $nouns = $ENV{NOUN_FORMS});
    utf8::decode(my $english = $ENV{ENGLISH_FORMS});
    my $verbs = join "|", split " ", $list;
    my $openers = join "|", split " ", "$list $english";
    my %acute = (a => "á", e => "é", i => "í", o => "ó", u => "ú");
    my %vowel = map { ($_, "[$_$acute{$_}]", $acute{$_}, "[$_$acute{$_}]") } keys %acute;
    my $stems = join "|", map { lc($_) =~ s{(.)}{$vowel{$1} // $1}ger } split " ", "$list $nouns $english";
    my $name = qr{(?<=Escriba)[\s*#/]+Virtual\b};
    my ($ends, $parts, $quotes) = (q{.!?¿¡}, q{,;:}, q{"\x27`});
    my $inside = qr{(?:[$parts—]|(?<!\b(?:[Qq]ue|[Cc]uando)\b[^$parts$ends]{0,200})\b[yeo])\s+|,\s*[$quotes]\s*[+.]?\s*[$quotes]\s*};
    my $clause = qr{\b[Ee]n\s+cuanto\b[^$parts$ends]{0,200}\bse\s+\w+[ea]\s+o\s+\z};
    my $item = qr{\s*[-*]\s+\p{Ll}};
    my $items = qr{\b[Qq]ue\s+el\s+\w+:\s*\n(?:$item[^$ends\n]*\n)*$item[^$parts$ends\n]*\b[yeo]\s+\z};
    my $attached = qr{\b(?i:$stems)(?:me|nos|se|les?|los?|las?)+\b};
    my $usted = qr{(?:^|[$ends«$quotes>])\s*\K(?:$openers)\b(?!$name)|$inside\K(?<inner>(?i:$verbs))\b(?!$name|\s*[:=])|$attached|(?i:(?<!«)\busted\b|\busted\b(?!»))}m;
    my ($read, $found) = (0, 0);
    for my $file (@ARGV) {
      open my $in, "<:raw", $file or die "voice-check: cannot read $file: $!\n";
      my $text = do { local $/; <$in> };
      next if $text =~ /\0/;
      $read++;
      utf8::decode($text);
      (my $shown = $file) =~ s{^\./}{};
      utf8::decode($shown);
      while ($text =~ /$usted/g) {
        my ($form, $before, $inner) = ($&, substr($text, 0, $-[0]), $+{inner} // "");
        next if $inner =~ /^[a-z]+$/ && $before =~ /$clause|$items/;
        printf "%s:%d: «%s» speaks as «usted», write it in «tú»\n", $shown, 1 + ($before =~ tr/\n//), $form;
        $found = 1;
      }
    }
    print STDERR "voice-check: no text file under the paths: nothing was checked\n" unless $read;
    exit($found || !$read ? 1 : 0);
  ' -- "${files[@]}"
}

self_test() {
  local failures=0
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT

  # fixture NAME — a copy of tests/voice-fixture, a tree in «tú» that passes the rule
  fixture() {
    cp -r "$ROOT/tests/voice-fixture" "$work/$1"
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
  want_report() { want+="${want:+$'\n'}$1: «$2» $tu"; }

  # want_hits PATH LINE:FORM... — sets want to the report of each FORM at PATH:LINE, one report a line
  want_hits() {
    local path="$1" hit
    shift
    want=""
    for hit in "$@"; do want_report "$path:${hit%:*}" "${hit#*:}"; done
  }

  # The advice that ends each report.
  local tu="speaks as «usted», write it in «tú»" d want verb line

  d="$(fixture good)"
  must_pass "texts in «tú», with a pronoun and inside a sentence too, «Escriba Virtual» on one line or two and inside a sentence, «usted» named between « and », ustedes, a plural imperative, a verb inside a word or after que, a verb que or cuando coordinates, the two shapes of APS-Conecta/.github#49, a code name before : or =, «Cierre» as a noun, the «tú» forms of the forms APS-Conecta/totem#180 and APS-Conecta/territorio#299 rewrote, English «complete» and «retire» inside a sentence and retire() after a comma" "$d" .

  # The independent source: the USTED list of recursos-humanos' tests/unit/StringsTest.php at 604b40c, as written there.
  d="$(fixture each-imperative)"
  want="" line=0
  for verb in Escriba Elija Revise Ingrese Seleccione Intente Recargue Avise Vuelva Agregue Cambie Descargue Suba \
    Guarde Confirme Pida Haga Pulse Presione Espere Verifique Asegúrese Indique Contacte Introduzca Inténtelo; do
    line=$((line + 1))
    printf '%s esto.\n' "$verb" >> "$d/src/each.txt"
    want_report "src/each.txt:$line" "$verb"
  done
  must_report "each imperative of recursos-humanos' USTED list, opening a line" "$d" "$want" .

  d="$(fixture openers)"
  printf 'Hola. Escriba aquí. Listo!Elija\n¿Revise? ¡Ingrese! «Seleccione» "Intente" \047Recargue\047\n<p>Avise</p> \140Vuelva\140\n\t\tAgregue la fila.\nFin.\r\n  Cambie\n<b>\n\tDescargue</b>\nBien.\302\240Pida otra.\n' > "$d/src/Openers.vue"
  must_report "after each sentence opener, any white space (a no-break space, a line break, CRLF) and at the start of a line" "$d" \
    "$(printf '%s\n' \
      "src/Openers.vue:1: «Escriba» $tu" \
      "src/Openers.vue:1: «Elija» $tu" \
      "src/Openers.vue:2: «Revise» $tu" \
      "src/Openers.vue:2: «Ingrese» $tu" \
      "src/Openers.vue:2: «Seleccione» $tu" \
      "src/Openers.vue:2: «Intente» $tu" \
      "src/Openers.vue:2: «Recargue» $tu" \
      "src/Openers.vue:3: «Avise» $tu" \
      "src/Openers.vue:3: «Vuelva» $tu" \
      "src/Openers.vue:4: «Agregue» $tu" \
      "src/Openers.vue:6: «Cambie» $tu" \
      "src/Openers.vue:8: «Descargue» $tu" \
      "src/Openers.vue:9: «Pida» $tu")" .

  d="$(fixture comment)"
  cp "$ROOT/tests/voice-fixture-fail/src/locate.js" "$d/src/locate.js"
  must_report "an English code comment under a text path is read: it names the register and quotes a «usted» sentence" "$d" \
    "$(printf '%s\n' "src/locate.js:5: «USTED» $tu" "src/locate.js:6: «Haga» $tu")" .

  d="$(fixture not-openers)"
  printf 'Pide que escriba el informe; la tecla Pulse no abre, ni (Revise ni *Guarde.\n' > "$d/src/mid.txt"
  must_pass "a verb after a word other than y, e or o, or after ( or *" "$d" .

  # The «usted» forms the «tú» lanes listed (APS-Conecta/farmacia#136, APS-Conecta/estadistica#161), then the other
  # pronouns, each beside its «tú» form: -e against -a before the pronoun for -ar verbs, -a against -e for -er/-ir.
  d="$(fixture pronoun)"
  want="" line=0
  local pair usted informal
  for pair in Ciérrelo:Ciérralo Declárela:Declárala Reclasifíquelos:Reclasifícalos Quítelo:Quítalo Restáurelo:Restáuralo \
    Corríjala:Corrígela Póngale:Ponle Escríbalo:Escríbelo Elíjala:Elígela Pídale:Pídele Avísenos:Avísanos \
    Confírmeme:Confírmame Guárdelas:Guárdalas Pídales:Pídeles Escríbaselo:Escríbeselo Retírelo:Retíralo \
    Complételo:Complétalo; do
    line=$((line + 1)) usted="${pair%:*}" informal="${pair#*:}"
    printf '%s hoy. Si sobra, luego %s. %s hoy; luego %s.\n' "$usted" "${usted,}" "$informal" "${informal,}" >> "$d/src/pronoun.txt"
    want_report "src/pronoun.txt:$line" "$usted"; want_report "src/pronoun.txt:$line" "${usted,}"
  done
  must_report "a «usted» form with an attached pronoun, opening a sentence and inside one; its «tú» form is not" "$d" "$want" .

  d="$(fixture inside)"
  printf 'Si falla, avise; pulse «Guardar»: escriba su nombre y agregue una fila, o Revise e intente.\nQuite la fila y deje la otra: corrija el dato, declare la categoría; reclasifique, restaure o ponga una.\nPide que funcione, y cargue otra.\nque %s y avise\nque %s y avise\n' \
    "$(printf '%0198d' 0)" "$(printf '%0199d' 0)" > "$d/src/inside.txt"
  want_hits src/inside.txt 1:avise 1:pulse 1:escriba 1:agregue 1:Revise 1:intente 2:Quite 2:deje 2:corrija 2:declare \
    2:reclasifique 2:restaure 2:ponga 3:cargue 5:avise
  must_report "inside a sentence in any case: after , ; : y e o, and after y once a comma or 200 characters part it from que" "$d" "$want" .

  # The two shapes of APS-Conecta/.github#49 pass as tests/voice-fixture/docs/guia.md holds them. One change to either
  # leaves an imperative, or a verb that can be one.
  d="$(fixture near-bound)"
  printf '%s\n' 'Espere mientras se abre o recargue.' 'Avise en cuanto se corte y recargue.' 'Guarde en cuanto pueda o avise.' \
    'Fue en cuanto se cerró o recargue.' 'En cuanto se reinicie, se pare o recargue.' 'Fue en cuanto se pare o recárguelo.' \
    'Fue en cuanto se pare o asegúrese.' 'Fue en cuanto se pare o Recargue.' \
    "En cuanto $(printf '%0198d' 0) se pare o recargue." "En cuanto $(printf '%0199d' 0) se pare o recargue." > "$d/src/clause.txt"
  want_hits src/clause.txt 1:Espere 1:recargue 2:Avise 2:recargue 3:Guarde 3:avise 4:recargue 5:recargue 6:recárguelo \
    7:asegúrese 8:Recargue 10:recargue
  must_report "after o, unless se and a verb in -e or -a stand before it, at most 200 characters after en cuanto; with a pronoun or a capital, always" "$d" "$want" .

  # list INTRO ITEM... — a sentence that ends in a colon, a blank line and its list
  list() { printf '%s\n\n' "$1"; shift; printf -- '- %s\n' "$@"; }
  d="$(fixture near-list)"
  list 'Los pasos que debe seguir:' 'abra el menú y pulse Guardar' > "$d/src/steps.txt"
  list 'Para que la instale:' 'abra el menú y pulse Guardar' > "$d/src/pronoun.txt"
  list 'Implica que el script:' 'Abra el menú y pulse Guardar' > "$d/src/capital.txt"
  list 'Implica que el script:' 'indexe todo. Luego abra y pulse Guardar' > "$d/src/sentence.txt"
  list 'Implica que el script:' 'indexe todo.' 'abra el menú y pulse Guardar' > "$d/src/ended.txt"
  list 'Implica que el script:' 'indexe todo, abra y pulse Guardar' > "$d/src/comma.txt"
  list 'Implica que el script:' $'indexe todo\n\nAbra el menú y pulse Guardar' > "$d/src/after.txt"
  want=""
  for line in after:5 capital:3 comma:3 ended:4 pronoun:3 sentence:3 steps:3; do want_report "src/${line/:/.txt:}" pulse; done
  must_report "after y in a list item, unless que el and one word end the line before the list, up to the first sentence end" "$d" "$want" .

  # continued A B C D E — a sentence split over two literals, the first ending in a comma and the next opening
  # with A to E: side by side; a template literal, then + and a quoted literal after the line break; PHP's . after
  # the line break; JS's + before it; a next literal that opens with a space. The independent source: the five
  # Provisionador refusals APS-Conecta/gestion-aio#257 rewrote (gestion-aio e90fd0a,
  # aps/provisionador/steps/apps.py:65-66), the template literal of gestion-aio 9ce8528
  # (aps/provisionador/www/app.js:216-217) and PHP's . of territorio 9871ba0 (lib/Service/TaxonomyService.php:553-554).
  continued() {
    printf 'X = (\n    "Presiona «Reintentar»; si vuelve a ocurrir, "\n    "%s a APS Conecta."\n)\n' "$1"
    printf 'note = \140Si el marcador no está sobre el establecimiento, \140\n\t+ \047%s clic en el lugar correcto.\047\n' "$2"
    printf 'text = \047Para verlos, \047\n\t. \047%s visible solo esa capa.\047\n' "$3"
    printf 'NOTE = \047Si no carga, \047 +\n\t\047%s la página.\047\n' "$4"
    printf 'Y = "Si falla,"\n" %s a soporte."\n' "$5"
  }
  d="$(fixture continued)"
  continued contacte haga deje recargue avise > "$d/src/continued.txt"
  want_hits src/continued.txt 3:contacte 6:haga 8:deje 10:recargue 12:avise
  must_report "opening a literal continued from one that ends in a comma: side by side, or joined by + or . before or after the line break" "$d" "$want" .
  d="$(fixture continued-tu)"
  continued contacta haz deja recarga avisa > "$d/src/continued.txt"
  must_pass "the «tú» forms in the same shape" "$d" .

  # The independent source: the lines APS-Conecta/totem#180 (totem 4e71de4) and APS-Conecta/territorio#299
  # (territorio c4f0958) rewrote to «tú» because the check did not read them; the last line holds the bare forms of
  # the verbs the source wrote with a pronoun.
  d="$(fixture more-forms)"
  printf '%s\n' "'Farmacia, preferente 12. Diríjase a ventanilla 2.'" \
    "{{ ticket.printed === false ? 'Acérquese a SOME.' : 'Retire su ticket impreso.' }}" \
    $'\t\t\t\t\tToque aquí para activar el sonido' "'Mire la pantalla y escuche el aviso.'" \
    'Todavía no hay {{ plural }}. Complete el formulario para crear {{ first }}.' \
    'Finalice la atención del turno actual o marque “No se presentó” antes de llamar otro.' \
    "throw new Refused('El turno ya cambió. Actualice la pantalla.');" \
    '<strong>Posibles duplicados — compruebe antes de importar</strong>' \
    ". 'Si es un .shp, conviértalo primero con ogr2ogr.'," 'Dirija la consulta, acerque la silla y convierta el archivo.' \
    > "$d/src/forms.txt"
  want_hits src/forms.txt 1:Diríjase 2:Acérquese 2:Retire 3:Toque 4:Mire 4:escuche 5:Complete 6:Finalice 6:marque \
    7:Actualice 8:compruebe 9:conviértalo 10:Dirija 10:acerque 10:convierta
  must_report "the forms APS-Conecta/totem#180 and APS-Conecta/territorio#299 rewrote: bare, with a pronoun, and after —; the bare forms of Diríjase, Acérquese and conviértalo" "$d" "$want" .

  d="$(fixture usted)"
  printf 'Gracias a usted.\nUsted puede entrar; USTED también.\n«Usted puede» es una cita, «usted» el registro, usted» y «usted otras.\n' > "$d/docs/usted.md"
  must_report "the word «usted» in any case, unless it stands alone between « and »" "$d" \
    "$(printf '%s\n' \
      "docs/usted.md:1: «usted» $tu" \
      "docs/usted.md:2: «Usted» $tu" \
      "docs/usted.md:2: «USTED» $tu" \
      "docs/usted.md:3: «Usted» $tu" \
      "docs/usted.md:3: «usted» $tu" \
      "docs/usted.md:3: «usted» $tu")" .

  d="$(fixture name)"
  printf '«Escriba Virtual» graba. «Escriba su nombre».\n# «Escriba\n# Virtual»\n// «Escriba\n// Virtual»\n«Escriba\n\nsu nombre»\n' > "$d/src/name.txt"
  must_report "«Escriba Virtual» is a name, across a line break and a comment's # or //; Escriba before any other word is not" "$d" \
    "$(printf '%s\n' \
      "src/name.txt:1: «Escriba» $tu" \
      "src/name.txt:6: «Escriba» $tu")" .

  d="$(fixture binary)"
  printf 'PNG\0usted\n' > "$d/src/logo.png"
  printf 'Usted\n' > "$d/src/beside.txt"
  must_report "a binary file is not read; the text beside it is" "$d" "src/beside.txt:1: «Usted» $tu" .

  d="$(fixture skipped)"
  local skip
  for skip in .git node_modules vendor lib/Vendor; do
    mkdir -p "$d/$skip/deep"
    printf 'Escriba usted.\n' > "$d/$skip/deep/x.md"
  done
  printf 'Escriba usted.\n' > "$d/lib/own.md"
  must_report "vendored folders and .git are not read; a file beside lib/Vendor is" "$d" \
    "$(printf '%s\n' "lib/own.md:1: «Escriba» $tu" "lib/own.md:1: «usted» $tu")" .

  d="$(fixture paths)"
  mkdir -p "$d/legacy"; printf 'Elija una.\n' > "$d/legacy/old.md"
  must_pass "only the paths are read: a file outside them is not" "$d" src docs appinfo/info.xml
  must_report "a directory path, reported without its leading ./" "$d" "legacy/old.md:1: «Elija» $tu" ./legacy
  must_report "a file path" "$d" "legacy/old.md:1: «Elija» $tu" src legacy/old.md

  d="$work/empty"; mkdir -p "$d"; : > "$d/empty.md"
  must_pass "an empty file" "$d" empty.md
  printf '\0' > "$d/blob.bin"
  must_report "no text file" "$d" "voice-check: no text file under the paths: nothing was checked" blob.bin
  must_report "a path that does not exist" "$d" "voice-check: nope does not exist" empty.md nope
  must_report "no path" "$d" "voice-check: no path given"

  [ "$failures" -eq 0 ] || die "self-test failed"
  echo "voice-check: self-test ok"
}

case "${1:-}" in
  --self-test) self_test ;;
  *) check_paths "$@" || die "a text a person reads must speak in «tú»" ;;
esac
