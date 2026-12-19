#!/usr/bin/env bash
# Prints the extension's contributed surface from package.json, one tab-separated line each, sorted:
#   command<TAB>id                         view<TAB>container<TAB>id          views-container<TAB>location<TAB>id
#   setting<TAB>key                        menu<TAB>menu-id<TAB>command       auth-provider<TAB>id
#   language<TAB>id                        grammar<TAB>scopeName              views-welcome<TAB>view
# Committed as scripts/surface-inventory.txt and guarded on pull requests by the release-actions
# no-silent-removal action: a removed line needs a feat! commit or a Removes: line.
# Usage: scripts/surface-inventory.sh [PACKAGE_JSON]
set -euo pipefail

manifest="${1:-$(cd "$(dirname "$0")/.." && pwd)/package.json}"
jq -r '
  (.contributes // {}) as $c
  | ( ($c.commands // [])[] | "command\t\(.command)" ),
    ( ($c.views // {}) | to_entries[] | .key as $container | .value[] | "view\t\($container)\t\(.id)" ),
    ( ($c.viewsContainers // {}) | to_entries[] | .key as $where | .value[] | "views-container\t\($where)\t\(.id)" ),
    ( ($c.configuration // {}) | (if type == "array" then .[] else . end) | (.properties // {}) | keys[] | "setting\t\(.)" ),
    ( ($c.menus // {}) | to_entries[] | .key as $menu | .value[] | "menu\t\($menu)\t\(.command // .submenu)" ),
    ( ($c.authentication // [])[] | "auth-provider\t\(.id)" ),
    ( ($c.languages // [])[] | "language\t\(.id)" ),
    ( ($c.grammars // [])[] | "grammar\t\(.scopeName)" ),
    ( ($c.viewsWelcome // [])[] | "views-welcome\t\(.view)" )
' "${manifest}" | LC_ALL=C sort -u
