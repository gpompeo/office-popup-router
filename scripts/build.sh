#!/usr/bin/env bash
# Pack extension/ into a signed CRX and generate the update manifest and the
# Chrome policy file with absolute paths for this checkout.
#
# Output (dist/): office-popup-router.crx, updates.xml, office-popup-router.json
#
# Hosting: by default updates.xml and the CRX are referenced by file:// path.
# Set github_repo ("owner/repo", public) in the local config, or OPR_GITHUB_REPO,
# to reference GitHub instead: the CRX as a release asset, updates.xml via
# raw.githubusercontent.com (branch OPR_BRANCH, default main). In that mode
# updates.xml is also written to the repo root, because that is what gets
# committed and served.
#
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
# Tenant names live outside the repo and outside the CRX; they only end up in
# the generated policy file (dist/ and /etc), never in a published artifact.
CONFIG="${OPR_CONFIG:-${XDG_CONFIG_HOME:-$HOME/.config}/$NAME/config.json}"
if [[ ! -f "$CONFIG" ]]; then
  echo "warning: $CONFIG missing; SharePoint tabs will NOT pop out." >&2
  echo "         copy config.example.json there and set tenant_names." >&2
  TENANTS_JSON='[]'
  CFG_REPO=""
else
  TENANTS_JSON="$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1])).get("tenant_names", [])))' "$CONFIG")"
  CFG_REPO="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("github_repo", ""))' "$CONFIG")"
fi
GITHUB_REPO="${OPR_GITHUB_REPO:-$CFG_REPO}"
BRANCH="${OPR_BRANCH:-main}"
if [[ -n "$GITHUB_REPO" && ! "$GITHUB_REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
  echo "error: github_repo must look like owner/repo, got: $GITHUB_REPO" >&2; exit 1
fi
if [[ -n "$GITHUB_REPO" ]]; then
  CODEBASE="https://github.com/$GITHUB_REPO/releases/download/v$VERSION/$NAME.crx"
  UPDATE_URL="https://raw.githubusercontent.com/$GITHUB_REPO/$BRANCH/updates.xml"
else
  CODEBASE="file://$DIST/$NAME.crx"
  UPDATE_URL="file://$DIST/updates.xml"
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp -a "$ROOT/extension" "$STAGE/$NAME"

# Chrome uses the policy's update URL only for the FIRST install. Later updates
# follow update_url in the extension's own manifest (default: the Chrome Web
# Store, which does not know this ID, so upgrades silently never happen). Inject
# it into the packaged copy only; the source manifest stays loadable unpacked.
if [[ -n "$GITHUB_REPO" ]]; then
  python3 - "$STAGE/$NAME/manifest.json" "$UPDATE_URL" <<'PY'
import json, sys
path, url = sys.argv[1], sys.argv[2]
m = json.load(open(path))
m["update_url"] = url
json.dump(m, open(path, "w"), indent=2)
PY
fi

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
    <updatecheck codebase='$CODEBASE' version='$VERSION' />
  </app>
</gupdate>
EOF

# ExtensionInstallForcelist, not ExtensionSettings: Omarchy's omarchy-extensions.json
# already sets ExtensionSettings and Chrome keeps only one definition per policy.
# 3rdparty.extensions.<id> feeds chrome.storage.managed (schema.json in the CRX).
python3 - "$ID" "$UPDATE_URL" "$TENANTS_JSON" > "$DIST/$NAME.json" <<'PY'
import json, sys
ext_id, update_url, tenants = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
print(json.dumps({
    "ExtensionInstallForcelist": [f"{ext_id};{update_url}"],
    "3rdparty": {"extensions": {ext_id: {"TenantNames": tenants}}},
}, indent=2))
PY

echo "id:      $ID"
echo "version: $VERSION"
echo "built:   $DIST"
echo
if [[ -n "$GITHUB_REPO" ]]; then
  cp "$DIST/updates.xml" "$ROOT/updates.xml"
  echo "GitHub release flow (the CRX must exist before updates.xml points at it):"
  echo "  1. gh release create v$VERSION $DIST/$NAME.crx --repo $GITHUB_REPO --title v$VERSION"
  echo "  2. git add updates.xml && git commit && git push   # branch: $BRANCH"
  echo
  echo "Install the policy (once; URLs are stable, so new versions and repo moves need no re-copy,"
  echo "only a changed tenant list does):"
else
  echo "Install the policy (once, or after moving the repo):"
fi
echo "  sudo cp $DIST/$NAME.json /etc/opt/chrome/policies/managed/$NAME.json"
