#!/usr/bin/env bash
# Install or update html-auto-webviewer in an Obsidian vault.
#
# Usage:
#   install.sh <vault-path> [version]
#   curl -fsSL https://raw.githubusercontent.com/kblflivingston/obsidian-html-auto-webviewer/main/install.sh \
#     | bash -s -- /path/to/vault
#
# Version defaults to 'latest'. Pass a tag like 'v0.1.0' to pin.

set -euo pipefail

REPO="kblflivingston/obsidian-html-auto-webviewer"
PLUGIN_ID="html-auto-webviewer"
ASSETS=(manifest.json main.js styles.css)

VAULT="${1:-}"
VERSION="${2:-latest}"

if [[ -z "$VAULT" ]]; then
  echo "Usage: $0 <vault-path> [version]" >&2
  echo "  e.g.  $0 ~/Vaults/my-vault" >&2
  echo "        $0 ~/Vaults/my-vault v0.1.0" >&2
  exit 2
fi

# Expand ~ and resolve to absolute path.
VAULT="${VAULT/#\~/$HOME}"
if [[ ! -d "$VAULT/.obsidian" ]]; then
  echo "Error: '$VAULT' does not look like an Obsidian vault (no .obsidian/ subdir)." >&2
  exit 2
fi

PLUGIN_DIR="$VAULT/.obsidian/plugins/$PLUGIN_ID"
mkdir -p "$PLUGIN_DIR"

if [[ "$VERSION" == "latest" ]]; then
  BASE="https://github.com/$REPO/releases/latest/download"
else
  BASE="https://github.com/$REPO/releases/download/$VERSION"
fi

echo "Installing $PLUGIN_ID ($VERSION) into $PLUGIN_DIR"
for f in "${ASSETS[@]}"; do
  echo "  → $f"
  curl -fsSL --retry 3 -o "$PLUGIN_DIR/$f" "$BASE/$f"
done

# Enable the plugin in community-plugins.json (idempotent).
CP="$VAULT/.obsidian/community-plugins.json"
if [[ ! -f "$CP" ]]; then
  echo '[]' > "$CP"
fi

python3 - "$CP" "$PLUGIN_ID" <<'PY'
import json, sys
path, plugin_id = sys.argv[1], sys.argv[2]
try:
    arr = json.load(open(path))
    if not isinstance(arr, list):
        raise ValueError("community-plugins.json is not an array")
except Exception as exc:
    sys.exit(f"refusing to modify {path}: {exc}")
if plugin_id not in arr:
    arr.append(plugin_id)
    with open(path, "w") as f:
        json.dump(arr, f, indent=2)
    print(f"  → enabled {plugin_id} in community-plugins.json")
else:
    print(f"  → {plugin_id} already enabled")
PY

echo "Done. Reload Obsidian (Cmd-R) — or quit and relaunch — to activate."
