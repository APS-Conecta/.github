#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 APS Conecta
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The shared style check (APS-Conecta/gestion-aio#158): an own app's styles keep to Nextcloud's
# variables and components, so the theme reaches every screen. It reads every stylesheet the app
# ships (.css, .scss and Vue <style> blocks) and every Vue <template>, whose style and SVG paint
# attributes (style, fill, stroke, stop-color, flood-color, lighting-color, color; bound or not) it
# reads as style, and reports file:line for
#
#   a literal colour (a hex or a colour function) outside a var() fallback;
#   a CSS colour name (white, black, red and the rest of CSS's named colours) outside a var() fallback;
#   a font family: a font-family value, or the font shorthand's family, that is not only var() calls
#   or a CSS-wide keyword (inherit, initial, unset, revert, revert-layer);
#   a font size in px (font-size, or the size in the font shorthand);
#   a plain <button> in a template (use NcButton).
#
# transparent, currentColor and none are not colour names, and a selector, a class or a template's
# text is never read for one.
# It skips vendored folders (node_modules, vendor and Vendor, such as a Nextcloud app's lib/Vendor), built,
# test and translation folders, and it never reads scripts or data: that is where a colour that is data
# lives, such as a unidad's or a map category's. Comments are not read. It fails when it finds no .css,
# .scss or .vue file, so a wrong path can't pass on nothing.
#
#   style-check.sh [DIR]        check DIR's tree (default: .); paths are reported as given
#   style-check.sh --self-test  fixture trees that must pass and must fail
set -euo pipefail

SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$SELF_DIR/.."

# CSS's 148 named colours (CSS Color Module Level 4); transparent and currentColor are not among them.
COLOUR_NAMES="aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet
brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan
darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred
darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue
dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray
green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen
lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink
lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen
linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue
mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy
oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip
peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown
seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal
thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"

die() { echo "style-check: $*" >&2; exit 1; }

# check_tree DIR — the contract, over one tree. Prints file:line for every offender and returns 1.
check_tree() {
  local dir="$1" files=()
  [ -d "$dir" ] || { echo "style-check: $dir is not a directory" >&2; return 1; }
  mapfile -d '' files < <(find "$dir" -mindepth 1 -type d \( -name node_modules -o -name vendor -o -name Vendor \
      -o -name dist -o -name build -o -name js \
      -o -name tests -o -name test -o -name __tests__ -o -name e2e \
      -o -name l10n -o -name translationfiles \) -prune \
    -o -type f \( -name '*.css' -o -name '*.scss' -o -name '*.vue' \) -print0 | sort -z)
  if [ "${#files[@]}" -eq 0 ]; then
    echo "style-check: no .css, .scss or .vue file under $dir: nothing was checked" >&2
    return 1
  fi

  # A .css or .scss file is all style. A .vue file is read in its top-level <template> and <style>
  # blocks, whose tags sit at the start of a line (a one-line block closes on its own line); its
  # <script> is not read. A template's attribute value that does not close on its line is read on
  # each line it spans.
  awk -v names="$COLOUR_NAMES" -v q="'" '
    BEGIN {
      split(names, list)
      for (n in list) NAMED[list[n]]
      # What separates the names in a line: a property, the words of a value, an attribute
      NON_NAME = "[^a-z0-9_-]+"
      # A declaration: a property, quoted in a style binding, then its value up to ;, { or } or the end
      DECLARATION = "[a-z0-9_-]+[\"" q "]?[[:space:]]*:[^;{}]*"
      # A style or SVG paint attribute, bound or not, in either quote; a value that does not close
      # runs to the end of the line
      ATTRIBUTE = "(^|[[:space:]])(v-bind:|:)?(style|fill|stroke|stop-color|flood-color|lighting-color|color)=(\"[^\"]*\"?|" q "[^" q "]*" q "?)"
    }
    # uncomment(s, opener, closer, line) — s without its comments: opener to closer, which
    # in_comment carries across lines, and, given the line regex, a comment to the end of the line.
    # Whichever opens first wins.
    function uncomment(s, opener, closer, line,   out, i) {
      out = ""
      while (s != "") {
        if (in_comment) {
          if (!(i = index(s, closer))) return out
          s = substr(s, i + length(closer)); in_comment = 0
        } else {
          i = index(s, opener)
          if (line != "" && match(s, line) && (!i || RSTART < i)) return out substr(s, 1, RSTART - 1)
          if (!i) return out s
          out = out substr(s, 1, i - 1) " "; s = substr(s, i + length(opener)); in_comment = 1
        }
      }
      return out
    }
    # unvar(s) — s without its var() calls, so a fallback colour or size is never read. A call that
    # does not close before a declaration ends (at ;, { or }) or s ends is kept, so its fallback is read.
    function unvar(s,   out, i, j, depth, c) {
      out = ""
      while ((i = index(s, "var("))) {
        depth = 1
        for (j = i + 4; j <= length(s) && depth > 0; j++) {
          c = substr(s, j, 1)
          if (c == "(") depth++
          else if (c == ")") depth--
          else if (c == ";" || c == "{" || c == "}") break
        }
        if (depth) { out = out substr(s, 1, i + 3); s = substr(s, i + 4) }
        else { out = out substr(s, 1, i - 1) " "; s = substr(s, j) }
      }
      return out s
    }
    function report(what) { printf "%s:%d: %s\n", file, FNR, what; bad = 1 }
    function colour(what) { report(what ", use a Nextcloud variable") }
    # font_family(property, value) — the font family a font or font-family value writes, or "" when the
    # value, its var() calls gone, is empty or a CSS-wide keyword. The font shorthand names its family
    # last, so a shorthand that ends in a size, its family a var() call, writes none.
    function font_family(property, value) {
      gsub(/![[:space:]]*important/, "", value)
      gsub(/^[[:space:],]+|[[:space:],]+$/, "", value)
      gsub(/[[:space:]]+/, " ", value)
      if (value ~ /^(inherit|initial|unset|revert|revert-layer)?$/) return ""
      if (property == "font" && value ~ /(^|[ ,])[0-9.][^ ,]*$/) return ""
      return value
    }
    # check_css(s) — one line of style, its comments gone
    function check_css(s,   rest, n, d, value, words, k, family) {
      s = tolower(unvar(s))
      for (rest = s; match(rest, /#[0-9a-f]+/); rest = substr(rest, RSTART + RLENGTH)) {
        n = RLENGTH - 1
        if ((n == 3 || n == 4 || n == 6 || n == 8) && substr(rest, RSTART + RLENGTH, 1) !~ /[a-z0-9_-]/)
          colour("literal colour " substr(rest, RSTART, RLENGTH))
      }
      for (rest = s; match(rest, /(^|[^a-z0-9_-])(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/); rest = substr(rest, RSTART + RLENGTH)) {
        n = substr(rest, RSTART, RLENGTH); sub(/^[^a-z]/, "", n)
        colour("literal colour " n ")")
      }
      for (rest = s; match(rest, /font-size[[:space:]]*:[[:space:]]*[0-9.]+px/); rest = substr(rest, RSTART + RLENGTH)) {
        n = substr(rest, RSTART, RLENGTH); sub(/^font-size[[:space:]]*:[[:space:]]*/, "", n)
        report("font size " n ", use rem or a --font-size-* variable")
      }
      for (rest = s; match(rest, /(^|[^a-z0-9_-])font[[:space:]]*:([^;}]*[[:space:]])?[0-9.]+px/); rest = substr(rest, RSTART + RLENGTH)) {
        n = substr(rest, RSTART, RLENGTH); sub(/^.*[[:space:]:]/, "", n)
        report("font size " n ", use rem or a --font-size-* variable")
      }
      # A colour name or a font family is read in the value of a declaration; one that runs into { is
      # a selector, such as .red:hover {
      for (rest = s; match(rest, DECLARATION);) {
        d = substr(rest, RSTART, RLENGTH); rest = substr(rest, RSTART + RLENGTH)
        if (substr(rest, 1, 1) == "{") continue
        n = split(d, words, NON_NAME); value = substr(d, index(d, ":") + 1)
        # The camelCase key of a style binding, fontFamily, is read as font-family
        if (words[1] ~ /^font(-?family)?$/ && (family = font_family(words[1], value)) != "")
          report("font family (" family "), use inherit or var(--font-face)")
        for (k = 2; k <= n; k++) if (words[k] in NAMED) colour("colour name " words[k])
      }
    }
    function check_style(s) { check_css(uncomment(s, "/*", "*/", "(^|[[:space:]])//")) }
    # check_value(name, bound, value) — the value of a style or paint attribute, read as a declaration of
    # that attribute. A bound value is a JavaScript expression: it is read without its quotes, each
    # comma outside quotes ending a declaration, so each entry of an object is its own.
    function check_value(name, bound, value,   out, i, c, quote) {
      if (bound) {
        out = ""; quote = ""
        for (i = 1; i <= length(value); i++) {
          c = substr(value, i, 1)
          if (quote != "") { if (c == quote) { quote = ""; continue } }
          else if (c == "\"" || c == q) { quote = c; continue }
          else if (c == ",") c = ";"
          out = out c
        }
        value = out
      }
      check_css(name == "style" ? value : name ": " value)
    }
    # check_template(s) — one template line: a plain <button>, and the value of each style or paint
    # attribute. A value that does not close on its line carries onto the next lines (open_quote), each
    # read on its own line.
    function check_template(s,   rest, a, i, n, words, c, bound) {
      s = uncomment(s, "<!--", "-->")
      for (rest = s; match(rest, /<button([[:space:]>\/]|$)/); rest = substr(rest, RSTART + RLENGTH))
        report("plain <button>, use NcButton")
      rest = tolower(s)
      if (open_quote != "") {
        i = index(rest, open_quote)
        check_value(open_name, open_bound, i ? substr(rest, 1, i - 1) : rest)
        if (!i) return
        rest = substr(rest, i + 1); open_quote = ""
      }
      while (match(rest, ATTRIBUTE)) {
        a = substr(rest, RSTART, RLENGTH); rest = substr(rest, RSTART + RLENGTH)
        i = index(a, "="); n = split(substr(a, 1, i - 1), words, NON_NAME)
        bound = index(substr(a, 1, i - 1), ":") > 0
        c = substr(a, i + 1, 1); a = substr(a, i + 2)
        if (a != "" && substr(a, length(a)) == c) a = substr(a, 1, length(a) - 1)
        else { open_quote = c; open_name = words[n]; open_bound = bound }
        check_value(words[n], bound, a)
      }
    }
    FNR == 1 {
      file = FILENAME; sub(/^\.\//, "", file)
      vue = file ~ /\.vue$/; section = vue ? "" : "style"; in_comment = 0; open_quote = ""
    }
    vue && section == "" && /^<template([[:space:]>]|$)/ { section = "template"; in_comment = 0; open_quote = "" }
    vue && section == "" && /^<style([[:space:]>]|$)/ { section = "style"; in_comment = 0 }
    section == "style" { check_style($0) }
    section == "template" { check_template($0) }
    vue && (/^<\/(template|style)>/ || /^<(template|style)([[:space:]>]).*<\/(template|style)>[[:space:]]*$/) { section = ""; in_comment = 0; open_quote = "" }
    END { exit bad }
  ' "${files[@]}"
}

self_test() {
  local failures=0
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT

  # fixture NAME — a copy of tests/style-fixture, a tree that passes the whole contract
  fixture() {
    cp -r "$ROOT/tests/style-fixture" "$work/$1"
    echo "$work/$1"
  }

  # must_pass NAME DIR [PATH] — checking PATH (default: .) inside DIR must pass
  must_pass() {
    local out
    if ! out="$(cd "$2" && check_tree "${3:-.}" 2>&1)"; then
      echo "self-test: $1 should pass, failed:"; echo "$out"; failures=1
    fi
  }

  # fails NAME DIR [PATH] — checking PATH (default: .) inside DIR must fail; its report goes to the
  # caller's out. Returns 1 when the check passed.
  fails() {
    out="$(cd "$2" && check_tree "${3:-.}" 2>&1)" || return 0
    echo "self-test: $1 should fail, passed"; failures=1; return 1
  }

  # must_fail NAME DIR REPORT [PATH] — checking PATH (default: .) inside DIR must fail with a line
  # starting with REPORT
  must_fail() {
    local out
    fails "$1" "$2" "${4:-}" || return 0
    if ! awk -v r="$3" 'index($0, r) == 1 { found = 1 } END { exit !found }' <<<"$out"; then
      echo "self-test: $1 failed without reporting '$3':"; echo "$out"; failures=1
    fi
  }

  # must_report NAME DIR LINE... — checking DIR must fail with exactly these report lines
  must_report() {
    local out want
    want="$(printf '%s\n' "${@:3}")"
    fails "$1" "$2" || return 0
    if [ "$out" != "$want" ]; then
      printf 'self-test: %s reported:\n%s\ninstead of:\n%s\n' "$1" "$out" "$want"; failures=1
    fi
  }

  local d
  d="$(fixture good)"
  must_pass "a var() fallback colour, NcButton, rem and --font-size-* sizes, a colour in a script, currentColor, transparent, font-family: var() and CSS-wide keywords" "$d"

  d="$(fixture hex-in-style)"
  printf '<template>\n\t<div />\n</template>\n\n<style scoped>\n.a {\n\tcolor: #fff;\n}\n</style>\n' > "$d/src/Hex.vue"
  must_fail "a hex in a <style>" "$d" "src/Hex.vue:7: "

  d="$(fixture rgb-in-scss)"
  printf '.a {\n\tbackground: rgb(0 0 0 / 50%%);\n}\n' > "$d/src/shade.scss"
  must_fail "rgb() in a .scss" "$d" "src/shade.scss:2: "

  d="$(fixture px-font-size)"
  printf '.a {\n\tpadding: 0.5rem;\n\tfont-size: 12px;\n}\n' > "$d/src/small.css"
  must_fail "font-size: 12px" "$d" "src/small.css:3: "

  d="$(fixture font-shorthand)"
  printf '.a { font: 12px/1.5 sans-serif; }\n.b { font: 600 14px var(--f); }\n.c { font:12px sans-serif; }\n' > "$d/src/type.css"
  must_fail "font: 12px/1.5" "$d" "src/type.css:1: "
  must_fail "font: 600 14px" "$d" "src/type.css:2: "
  must_fail "font:12px" "$d" "src/type.css:3: "

  d="$(fixture font-line-height)"
  printf '.a { font: 1rem/20px var(--font-face); }\n:root { --font: 12px; }\n' > "$d/src/type.css"
  must_pass "a px line-height in the font shorthand, a --font property" "$d"

  d="$(fixture line-comment-first)"
  printf '// note /* x\n.a { color: #fff; }\n' > "$d/src/note.scss"
  must_fail "a // comment that holds /* ends with its line" "$d" "src/note.scss:2: "

  d="$(fixture one-line-template)"
  printf '<template><div /></template>\n\n<style scoped>\n.a {\n\tcolor: #fff;\n}\n</style>\n' > "$d/src/Short.vue"
  must_fail "a <style> after a one-line <template>" "$d" "src/Short.vue:5: "

  d="$(fixture plain-button)"
  printf '<template>\n\t<div>\n\t\t<button @click="go">Ir</button>\n\t</div>\n</template>\n' > "$d/src/Plain.vue"
  must_fail "a plain <button>" "$d" "src/Plain.vue:3: "

  # The advice that ends each report.
  local var=", use a Nextcloud variable" face=", use inherit or var(--font-face)"

  d="$(fixture names)"
  printf '.a {\n\tcolor: white;\n\tfont-family: \047Nunito Sans\047, sans-serif;\n}\n' > "$d/src/Names.css"
  printf '<template>\n\t<p style="color: Navy; font-family: Fraunces">Hola</p>\n</template>\n\n<style scoped>\n.a {\n\tbackground: black;\n\tfont-family: Fraunces, serif;\n}\n</style>\n' > "$d/src/Names.vue"
  must_report "a colour name and a font family in a stylesheet, a <style> and a style attribute" "$d" \
    "src/Names.css:2: colour name white$var" \
    "src/Names.css:3: font family ('nunito sans', sans-serif)$face" \
    "src/Names.vue:2: colour name navy$var" \
    "src/Names.vue:2: font family (fraunces)$face" \
    "src/Names.vue:7: colour name black$var" \
    "src/Names.vue:8: font family (fraunces, serif)$face"

  # The stylesheet and template cases of aps-common's ESLint theme rule (eslint/theme.test.mjs at 57e86f4).
  d="$(fixture paint)"
  printf '<template>\n\t<svg><rect fill="rgba(0, 0, 0, .5)" /></svg>\n</template>\n\n<style scoped>\nsvg {\n\tfont-family: Fraunces, serif;\n\tcolor: hsl(10 20%% 30%%);\n}\n</style>\n' > "$d/src/Paint.vue"
  must_report "rgba() in a paint attribute, hsl() and a font family in a <style>" "$d" \
    "src/Paint.vue:2: literal colour rgba()$var" \
    "src/Paint.vue:7: font family (fraunces, serif)$face" \
    "src/Paint.vue:8: literal colour hsl()$var"

  d="$(fixture selector)"
  printf '<template>\n\t<p class="red" style="color: Navy">La red de salud</p>\n</template>\n\n<style scoped>\n.red:hover {\n\twhite-space: nowrap;\n\tborder: 1px solid white;\n\tfont: 600 1rem Fraunces;\n\tcolor: var(--color-main-text);\n}\n</style>\n' > "$d/src/Red.vue"
  must_report "a colour name and a font shorthand, never a selector, a class or a word in the text" "$d" \
    "src/Red.vue:2: colour name navy$var" \
    "src/Red.vue:8: colour name white$var" \
    "src/Red.vue:9: font family (600 1rem fraunces)$face"

  d="$(fixture bound)"
  printf '<template>\n\t<p :style="{ color: \047red\047, background: \047white\047 }">Hola</p>\n\t<p v-bind:style="{ \047border-color\047: \047navy\047 }">Chao</p>\n\t<p :style="{ background: colour }">Dato</p>\n\t<p style=\047background: white; color: navy\047>Fin</p>\n\t<p :style="{ fontFamily: \047Fraunces\047 }">Uno</p>\n\t<p :style="{ color: c, \047font-family\047: \047Fraunces, serif\047 }">Dos</p>\n\t<p :style="{ \047font-family\047: \047var(--font-face)\047, font: \047inherit\047 }">Tres</p>\n\t<p\n\t\t:style="{\n\t\t\tcolor: \047white\047,\n\t\t}" fill="navy">Cuatro</p>\n</template>\n' > "$d/src/Bound.vue"
  must_report "a style binding in either spelling, never its data, and a single-quoted style attribute" "$d" \
    "src/Bound.vue:2: colour name red$var" \
    "src/Bound.vue:2: colour name white$var" \
    "src/Bound.vue:3: colour name navy$var" \
    "src/Bound.vue:5: colour name white$var" \
    "src/Bound.vue:5: colour name navy$var" \
    "src/Bound.vue:6: font family (fraunces)$face" \
    "src/Bound.vue:7: font family (fraunces, serif)$face" \
    "src/Bound.vue:11: colour name white$var" \
    "src/Bound.vue:12: colour name navy$var"

  d="$(fixture icon)"
  printf '<template>\n\t<svg><rect fill="red" stroke="white" /><path fill="none" stroke="currentColor" />\n\t\t<stop stop-color="Gold" /><feFlood flood-color="black" /><text :fill="\047navy\047">1</text></svg>\n\t<svg><feDiffuseLighting lighting-color="Snow" /><text color="maroon">2</text></svg>\n</template>\n' > "$d/src/Icon.vue"
  must_report "a colour name in a paint attribute, never currentColor or none" "$d" \
    "src/Icon.vue:2: colour name red$var" \
    "src/Icon.vue:2: colour name white$var" \
    "src/Icon.vue:3: colour name gold$var" \
    "src/Icon.vue:3: colour name black$var" \
    "src/Icon.vue:3: colour name navy$var" \
    "src/Icon.vue:4: colour name snow$var" \
    "src/Icon.vue:4: colour name maroon$var"

  d="$(fixture geometry)"
  printf '<template>\n\t<svg class="a" viewBox="0 0 24 24"><path d="M19 3H5C3.9 3 3 3.9 3 5V19L12,2A10,10 0 0,0 2,12Z" fill="currentColor" stroke-dasharray="4 2" /></svg>\n</template>\n\n<style scoped>\n.a path {\n\tfill: none;\n\tstroke: var(--color-primary-element);\n\tborder: 1px solid transparent;\n}\n</style>\n' > "$d/src/Geometry.vue"
  must_pass "SVG geometry, none, transparent and a theme variable" "$d"

  d="$(fixture comments)"
  printf '<template>\n\t<!-- was #fff (#85), <p style="color: red"> -->\n\t<p class="a">Hola</p>\n</template>\n\n<style scoped>\n/* was background: white; (#123) */\n.a {\n\tfont: inherit; /* not hsl(0 0%% 0%%) */\n}\n</style>\n' > "$d/src/Notes.vue"
  must_pass "no comment is read, in a <template> or a <style>" "$d"

  d="$(fixture fallback)"
  printf '<template>\n\t<p class="a" style="color: var(--color-main-text, #222)">Hola</p>\n\t<p style="color: var(--color-main-text, #fff">Chao :)</p>\n</template>\n\n<style scoped>\n.a {\n\tbackground: var(--color-main-background, white);\n\tborder: 1px solid var(--color-border, rgb(218 220 224));\n\toutline: var(--focus-width, 2px) solid #0b6bcb;\n\tcolor: var(--color-primary-element-text, var(--color-primary-element, rgb(0 0 0)));\n\tbox-shadow: 0 0 0 1px var(--color-border, #dadce0;\n}\n.b { color: var(--color-main-text, navy }\n</style>\n' > "$d/src/Fallback.vue"
  must_report "a var() fallback passes; a colour beside one, or in a call that never closes, fails" "$d" \
    "src/Fallback.vue:3: literal colour #fff$var" \
    "src/Fallback.vue:10: literal colour #0b6bcb$var" \
    "src/Fallback.vue:12: literal colour #dadce0$var" \
    "src/Fallback.vue:14: colour name navy$var"

  d="$(fixture hex-digits)"
  printf '<style>\n.a { color: #12; }\n.b { color: #123; }\n.c { color: #12345678; }\n.d { color: #123456789; }\n</style>\n' > "$d/src/Hexes.vue"
  must_report "a hex of 3 to 8 digits is a colour" "$d" \
    "src/Hexes.vue:3: literal colour #123$var" \
    "src/Hexes.vue:4: literal colour #12345678$var"

  d="$(fixture empty-vue)"
  : > "$d/src/Empty.vue"
  must_pass "an empty .vue file" "$d"

  d="$(fixture one-line-blocks)"
  printf '<template><p class="a" style="color:red">Hola</p></template>\n<script>export const INK = \047#13202b\047</script>\n<style>.a{background:#fff;border:1px solid navy}</style>\n' > "$d/src/OneLine.vue"
  must_report "one-line blocks" "$d" \
    "src/OneLine.vue:1: colour name red$var" \
    "src/OneLine.vue:3: literal colour #fff$var" \
    "src/OneLine.vue:3: colour name navy$var"

  d="$(fixture shorthand)"
  printf '.a {\n\tborder: 1px solid #ccc;\n\tbackground: url(a.png) no-repeat navy;\n\tbox-shadow: 0 0 0 1px rgba(0, 0, 0, .1);\n}\n' > "$d/src/shorthand.scss"
  must_report "a colour in a shorthand property" "$d" \
    "src/shorthand.scss:2: literal colour #ccc$var" \
    "src/shorthand.scss:3: colour name navy$var" \
    "src/shorthand.scss:4: literal colour rgba()$var"

  d="$(fixture opener-in-comment)"
  printf '<template>\n\t<!-- <script> -->\n\t<p style="color: #fff">Hola</p>\n</template>\n\n<script>\n// <style>.a { color: #000 }</style>\nexport default {}\n</script>\n' > "$d/src/Opener.vue"
  must_report "a block opener in a comment" "$d" \
    "src/Opener.vue:3: literal colour #fff$var"

  d="$work/empty"; mkdir -p "$d/src"; printf 'export const A = 1\n' > "$d/src/main.js"
  must_fail "an empty tree" "$d" "style-check: no .css, .scss or .vue file under ."

  d="$(fixture skipped)"
  local skip
  for skip in node_modules vendor lib/Vendor dist build js tests test __tests__ e2e l10n translationfiles; do
    mkdir -p "$d/$skip/deep"
    printf '.a { color: #fff; font-size: 12px; }\n' > "$d/$skip/deep/x.css"
  done
  printf '.a { color: #fff; }\n' > "$d/lib/own.css"
  must_report "vendored, built, test and translation folders are not read; a file beside lib/Vendor is" "$d" \
    "lib/own.css:1: literal colour #fff$var"

  d="$(fixture path)"
  mkdir -p "$d/legacy"; printf '.a { color: #fff; }\n' > "$d/legacy/old.css"
  must_pass "a path checks only that part of the tree" "$d" src
  must_fail "the whole tree still holds the offender" "$d" "legacy/old.css:1: "

  [ "$failures" -eq 0 ] || die "self-test failed"
  echo "style-check: self-test ok"
}

case "${1:-}" in
  --self-test) self_test ;;
  *) check_tree "${1:-.}" || die "styles fail the contract: use Nextcloud's variables and components" ;;
esac
