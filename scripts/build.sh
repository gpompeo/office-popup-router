#!/usr/bin/env bash
# Pack extension/ into a signed CRX and generate the update manifest and the
# Chrome policy file with absolute paths for this checkout.
#
# Output (dist/): office-popup-router.crx, updates.xml, office-popup-router.json
# Signing key:    keys/office-popup-router.pem (created on first run, never commit it;
#                 it fixes the extension ID, so back it up).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NAME=office-popup-router
KEY="$ROOT/keys/$NAME.pem"
DIST="$ROOT/dist"
CHROME="${CHROME:-/opt/google/chrome/chrome}"
VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT/extension/manifest.json")"

mkdir -p "$DIST" "$ROOT/keys"
if [[ ! -f "$ROOT/extension/config.js" ]]; then
  echo "warning: extension/config.js missing; SharePoint tabs will NOT pop out." >&2
  echo "         copy extension/config.example.js to extension/config.js and set TENANT_NAMES." >&2
fi
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp -a "$ROOT/extension" "$STAGE/$NAME"

# A throwaway profile keeps this working while your normal Chrome is running.
PACK_ARGS=(--user-data-dir="$STAGE/profile" --headless=new --no-first-run --disable-gpu
           --pack-extension="$STAGE/$NAME")
[[ -f "$KEY" ]] && PACK_ARGS+=(--pack-extension-key="$KEY")
"$CHROME" "${PACK_ARGS[@]}" >/dev/null 2>&1 || true

[[ -f "$STAGE/$NAME.crx" ]] || { echo "pack failed: no CRX produced" >&2; exit 1; }
[[ -f "$KEY" ]] || { cp "$STAGE/$NAME.pem" "$KEY"; chmod 600 "$KEY"; echo "created new key: $KEY"; }
cp "$STAGE/$NAME.crx" "$DIST/$NAME.crx"

# Extension ID = first 16 bytes of SHA-256(public key DER), mapped to a-p.
ID="$(openssl pkey -in "$KEY" -pubout -outform DER | sha256sum | head -c 32 | tr '0-9a-f' 'a-p')"

cat > "$DIST/updates.xml" <<EOF
<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='$ID'>
    <updatecheck codebase='file://$DIST/$NAME.crx' version='$VERSION' />
  </app>
</gupdate>
EOF

# ExtensionInstallForcelist, not ExtensionSettings: Omarchy's omarchy-extensions.json
# already sets ExtensionSettings and Chrome keeps only one definition per policy.
cat > "$DIST/$NAME.json" <<EOF
{
  "ExtensionInstallForcelist": [
    "$ID;file://$DIST/updates.xml"
  ]
}
EOF

echo "id:      $ID"
echo "version: $VERSION"
echo "built:   $DIST"
echo
echo "Install the policy (once, or after moving the repo):"
echo "  sudo cp $DIST/$NAME.json /etc/opt/chrome/policies/managed/$NAME.json"
