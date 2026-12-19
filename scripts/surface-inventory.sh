#!/usr/bin/env bash
# Prints the extension's contributed surface from package.json, one tab-separated line each, sorted:
#   command<TAB>id                         view<TAB>container<TAB>id          views-container<TAB>location<TAB>id
#   setting<TAB>key                        menu<TAB>menu-id<TAB>command|submenu   submenu<TAB>id
#   keybinding<TAB>command<TAB>key<TAB>when    auth-provider<TAB>id           language<TAB>id
#   grammar<TAB>scopeName                  views-welcome<TAB>view<TAB>sha256 prefix of the entry
#   contributes<TAB>key                    any contributes key not read above, so a new kind is never invisible
# Committed as scripts/surface-inventory.txt and guarded on pull requests by the release-actions
# no-silent-removal action: a removed line needs a feat! commit or a Removes: line.
# Exits non-zero when package.json is missing or invalid, or a menu entry names neither command nor submenu.
# Usage: scripts/surface-inventory.sh [PACKAGE_JSON]
set -euo pipefail

manifest="${1:-$(cd "$(dirname "$0")/.." && pwd)/package.json}"

die() {
  echo "surface-inventory: $*" >&2
  exit 1
}

[ -f "${manifest}" ] || die "${manifest} does not exist"
jq -e 'type == "object"' "${manifest}" >/dev/null 2>&1 || die "${manifest} is not a JSON object"

# contributions: every line except views-welcome, which needs a hash.
contributions() {
  jq -r '
    (.contributes // {}) as $c
    | ( ($c.commands // [])[] | "command\t\(.command)" ),
      ( ($c.views // {}) | to_entries[] | .key as $container | .value[] | "view\t\($container)\t\(.id)" ),
      ( ($c.viewsContainers // {}) | to_entries[] | .key as $where | .value[] | "views-container\t\($where)\t\(.id)" ),
      ( ($c.configuration // {}) | (if type == "array" then .[] else . end) | (.properties // {}) | keys[] | "setting\t\(.)" ),
      ( ($c.menus // {}) | to_entries[] | .key as $menu | .value[]
        | "menu\t\($menu)\t\(.command // .submenu // error("a \($menu) menu entry names neither a command nor a submenu"))" ),
      ( ($c.submenus // [])[] | "submenu\t\(.id)" ),
      ( ($c.keybindings // [])[] | "keybinding\t\(.command)\t\(.key)\t\(.when // "")" ),
      ( ($c.authentication // [])[] | "auth-provider\t\(.id)" ),
      ( ($c.languages // [])[] | "language\t\(.id)" ),
      ( ($c.grammars // [])[] | "grammar\t\(.scopeName)" ),
      ( ($c | keys[]
        | select(IN("commands", "views", "viewsContainers", "configuration", "menus", "submenus", "keybindings", "authentication", "languages", "grammars", "viewsWelcome") | not)
        | "contributes\t\(.)" ))
  ' "${manifest}" || die "cannot read the contributions of ${manifest}"
}

# welcome_entries: one line per viewsWelcome entry, with its view and a short hash of the whole entry,
# so removing one of several entries of a view shows.
welcome_entries() {
  local entry view hash
  while IFS= read -r entry; do
    view="$(jq -r '.view' <<<"${entry}")"
    hash="$(printf '%s' "${entry}" | sha256sum | cut -c1-12)"
    printf 'views-welcome\t%s\t%s\n' "${view}" "${hash}"
  done < <(jq -S -c '(.contributes.viewsWelcome // [])[]' "${manifest}")
}

{ contributions; welcome_entries; } | LC_ALL=C sort -u
