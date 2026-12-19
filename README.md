# Office Popup Router

Unpacked Chrome/Chromium extension that moves Microsoft Office, SharePoint, and OneDrive document tabs out of normal browser windows into chromeless popup windows.

Because Omarchy web apps share your default Chrome/Chromium profile, this catches document links clicked inside the OneDrive/Outlook/Teams web apps (when they spill into a regular Chrome window) as well as links clicked in normal Chrome tabs.

## Layout

```
extension/   the extension itself (manifest.json, background.js, icons/)
assets/      icon source (icon.svg), not shipped in the package
scripts/     build.sh: packs the CRX and generates updates.xml + policy JSON
dist/        build output (gitignored; contains absolute local paths)
keys/        signing key (gitignored; fixes the extension ID, back it up)
```

## Install

### Quick try (unpacked)

1. Open `chrome://extensions/`, enable **Developer mode**.
2. **Load unpacked** and select the `extension/` directory.

### Managed install (Omarchy-style, force-installed by policy)

```bash
scripts/build.sh
sudo cp dist/office-popup-router.json /etc/opt/chrome/policies/managed/
```

Then restart Chrome (or reload policies at `chrome://policy`). The extension shows up as "Installed by enterprise policy".

Notes:

- The policy uses `ExtensionInstallForcelist`, not `ExtensionSettings`. Omarchy's `omarchy-extensions.json` already sets `ExtensionSettings`, and Chrome keeps only one definition per policy name, so a second file defining it is silently dropped.
- `build.sh` bakes this checkout's absolute path into `updates.xml` and the policy. If you move the repo, rebuild and re-copy the policy.
- To release a new version, bump `version` in `extension/manifest.json` and rebuild. Chrome picks it up on its next update check.

## Hosting updates on GitHub (optional)

By default the policy points at `file://` paths in this checkout, and Chrome does not reliably re-check those for upgrades. To host updates on a **public** GitHub repo instead, set `"github_repo": "owner/repo"` in the same local config (or `OPR_GITHUB_REPO`; `OPR_BRANCH` overrides `main`) and run `scripts/build.sh`. It then:

- points `codebase` at the release asset `https://github.com/<repo>/releases/download/v<version>/office-popup-router.crx`
- points the policy at `https://raw.githubusercontent.com/<repo>/<branch>/updates.xml`
- writes `updates.xml` to the repo root, which is the one generated file you commit

Release in this order, so `updates.xml` never points at a CRX that does not exist yet: `gh release create v<version> dist/office-popup-router.crx`, then commit and push `updates.xml`. The policy is installed once; its URLs do not change between versions. Raw files are cached for about 5 minutes and Chrome checks for updates every few hours. The signing key stays local, and Chrome rejects a CRX not signed by it, so repo access alone cannot push code to your browser. Private repos do not work, because Chrome cannot authenticate.

## What it matches

- Dedicated web apps: `word.cloud.microsoft`, `excel.cloud.microsoft`, `powerpoint.cloud.microsoft`, `onenote.cloud.microsoft`, `loop.cloud.microsoft`, `visio.cloud.microsoft`, `whiteboard.cloud.microsoft`
- Office Online editors: `*.officeapps.live.com`
- SharePoint document & sharing URLs, **only on your own tenant** (see Configure below) (`/:w:/`, `/:x:/`, `/:p:/`, `/:o:/`, `/:v:/`, `/:b:/`, `/:u:/`, `/:t:/`, `Doc.aspx`, `WopiFrame.aspx`, `viewer.aspx`, `sourcedoc=...`)
- Personal OneDrive document views/editors (`/edit`, `/view`, `o=OneUp`, `action=edit`, `action=view`)
- Short links: `1drv.ms/w|x|p|o|v|b/...`
- `office.com/launch/word|excel|powerpoint|onenote|visio`

## Configure

SharePoint is restricted to your own tenant, because anyone can create a `*.sharepoint.com` tenant and a third-party link should not pull a tab into a popup. The tenant list is **not** part of the extension package, so the CRX and the repo can be published without it. It is read from Chrome's managed storage, which `scripts/build.sh` fills from a local file:

1. `mkdir -p ~/.config/office-popup-router && cp config.example.json ~/.config/office-popup-router/config.json`
2. Set `tenant_names` (the `contoso` in `contoso.sharepoint.com`; `contoso-my.sharepoint.com` is covered too). Override the location with `OPR_CONFIG=/path/to/config.json`.
3. Run `scripts/build.sh` and copy the generated policy to `/etc/opt/chrome/policies/managed/`. Changing only the tenant list needs no version bump: re-copy the policy and use Reload policies at `chrome://policy`.

With an empty or missing list, no SharePoint tab is popped out.

`forms.cloud.microsoft` is deliberately not matched: it serves content authored by others.

## What it ignores

- Microsoft login/auth pages (`login.microsoftonline.com`, `login.live.com`, `*.msauth.net`)
- OneDrive/SharePoint folder browsing and `download.aspx`
- Tabs already inside a popup or `--app=` window

## Customize

Edit `extension/background.js`, then reload the extension in `chrome://extensions/` (unpacked) or bump the version and rebuild (managed).
