# LuCI theme

An unbranded, responsive theme for OpenWrt 25.12.x, designed for 25.12.6. A quiet green accent, clear hierarchy and local Lucide icons follow the approved mockup. Light, dark and automatic appearance are available from the toolbar.

The repository/package identifier is `luci-theme-sandwich`; it is not displayed as branding. The theme selector calls it **Unbranded**.

## What is implemented

- Responsive sidebar built from LuCI's real menu tree, including installed applications and permission-filtered entries.
- Form, table, modal, login, validation, tab, progress-bar and notification styling.
- A live overview with upstream routing state, router identity, bridged Ethernet links, associated Wi-Fi MAC count, uptime, measured WAN rates and a rolling traffic graph.
- An optional Deco mesh panel with AP status, backhaul details and expandable client lists, consuming the separate monitoring package's cached `deco.status` RPC.
- Every existing status module remains in place: system, memory, storage, ports, network, DHCP, DSL and wireless, plus package-provided modules. No core LuCI view is replaced. The native Show/Hide controls still work.
- Local icons and system fonts; no CDN, analytics or external font requests.
- Keyboard focus states, a skip link, labelled navigation controls and reduced-motion support.

The topology reports **links**, not guessed wired client counts. It does not discover downstream switches or perform an internet reachability probe. WAN traffic aggregates distinct active upstream L3 devices; dual-stack use of the same device is counted once. It is device traffic, not a speed test. Initial samples, counter resets and gaps longer than 30 seconds show an unavailable rate rather than a false measurement. History exists only while the overview is open, for up to 60 samples.

Unavailable RPC data is labelled as unavailable. Optional statistics follow the router's hardware, installed services and access permissions. Standard LuCI details and actions remain in their native sections. CPU percentage from the mockup is not fabricated; the System section retains the actual 1/5/15-minute load averages. The prototype's static sample data is not shipped.

The upstream node in the main topology shows live protocol, addresses, gateway, DNS servers, lease expiry, connection duration, device and MAC address. IPv4 and IPv6 entries are separate; unknown values display as a dash.

The router node shows unique clients reported by Deco and local Wi-Fi, the IPv4 LAN network/subnet, individual Ethernet port status and cumulative WAN download/upload counters. Roaming and dual-stack duplicates are removed. Missing or stale client sources are labelled; these are reported clients, not a DHCP-lease estimate. Traffic totals reset with the underlying interface counters.

## Deco monitoring integration

Version 0.1.3 places Deco access points and their reported clients in the main network topology diagram. Client branches are initially collapsed, can be expanded and retain that choice across polling. Lines represent reported associations, not confirmed physical ports or mesh paths. The detailed Deco panel remains available below.

The dashboard consumes the version 1 `deco.status` contract. It shows reported APs, model/firmware, IP addresses, backhaul bands and signal where available, plus client names, addresses, connection bands and rates. Router radio associations remain separate from Deco clients. Expand **Client details** under an AP to inspect its list.

**The backend package is not included or implemented in this repository.** Copy [the package handover](docs/deco-package-handover.md) into the new package repository. It contains the live-test findings, protocol references, package architecture, exact RPC contract, security requirements and acceptance checks. The live workstation probe confirmed local reads from the XE75 Pro, X55 and X50 Pro; it did not validate an OpenWrt collector.

Without the package, configuration or read permission, the panel shows an unavailable/setup state. Failed or old snapshots are labelled as cached/partial and their rates are hidden; missing client lists are not counted as zero. A theme-owned ACL group, `luci-theme-sandwich-deco`, grants only `deco.status` reads. Restricted LuCI accounts need that read group assigned; the theme does not grant credential, configuration or write access. All browser requests stay within LuCI. No Deco address, credentials or sample client data are bundled in production assets.

## Install the release bundle

Build/download `dist/luci-theme-sandwich-0.1.3.tar.gz`. This is an architecture-independent **manual install archive**, not an APK. It requires an existing OpenWrt 25.12.x installation with LuCI and its Status module.

Copy the archive to the router, substituting its address if needed:

```sh
scp -O dist/luci-theme-sandwich-0.1.3.tar.gz root@192.168.1.1:/tmp/
ssh root@192.168.1.1
```

Then, on the router:

```sh
cd /tmp
tar -xzf luci-theme-sandwich-0.1.3.tar.gz
sh luci-theme-sandwich-0.1.3/install.sh
```

The installer adds only theme-owned files, registers and selects the theme, saves the previous selection and restarts rpcd to register executable status plugins reliably. Keep the existing theme installed. Refresh LuCI; use a hard refresh if cached styles remain. No network, Wi-Fi or firewall settings are changed.

To switch without removing it, use **System → System → Language and Style → Design**. To restore the previous theme and remove the manual installation:

```sh
sh /usr/share/luci-theme-sandwich/uninstall.sh
```

If the web interface cannot load, restore a known installed theme over SSH:

```sh
uci set luci.main.mediaurlbase=/luci-static/bootstrap
uci commit luci
/etc/init.d/rpcd restart
```

That recovery command assumes Bootstrap is still installed. The uninstall script checks for a usable fallback before deleting the active theme. Re-running the manual installer updates its files without overwriting the saved previous selection. Reinstall the theme after a firmware upgrade; manual installation does not register files with APK or sysupgrade.

## Build an APK with the OpenWrt SDK

The repository also contains a conventional LuCI package Makefile. In a prepared OpenWrt 25.12.6 SDK with the matching LuCI feed:

```sh
./scripts/feeds update luci
./scripts/feeds install luci-base luci-mod-status luci-theme-bootstrap
# Copy this repository into package/luci-theme-sandwich, then:
make defconfig
make package/luci-theme-sandwich/compile V=s
```

Find the architecture-independent `.apk` under `bin/packages/`. Install your locally built package on the router with `apk add --allow-untrusted /tmp/<package-file>.apk`, then select **Unbranded** in LuCI. APK installation registers the theme without changing the active selection. Bootstrap is retained as a recovery dependency. Removing the APK restores Bootstrap if this theme is still selected.

The manual installer refuses to overwrite an APK-managed installation. Remove a manual installation before switching to an APK installation. An SDK/APK build has not been run in this workspace; the provided release artifact uses the tested manual packaging path.

## Development and validation

```sh
npm ci
npm test
npm run build
```

Node dependencies are development-only and are not installed on the router. Python 3 builds the deterministic archive and its SHA-256 checksum. `npm test` covers traffic calculation, reset handling, dual-stack deduplication, missing data, recovery, escaped router values, menu preservation, appearance controls, mobile-menu behaviour and asset integrity.

To check ucode templates with an installed `ucode` compiler:

```sh
for template in ucode/template/themes/sandwich/*.ut; do
    ucode -T -c,dynlink=luci.core -o /tmp/theme-check.uc "$template" || exit 1
done
```

The templates have been compiled locally, and the release installer has been exercised in staging mode. Native LuCI 25.12 source was used for the compatibility layer; the exact reference is in `root/usr/share/luci-theme-sandwich/NOTICE`.

**Live-router validation remains required.** The theme has not been deployed or browser-tested on the OpenWrt router in this workspace. In particular, verify login, overview polling, Wi-Fi association data, permission-limited sessions, Save & Apply and rollback, installed applications, and narrow-screen layouts on your actual firmware. Automated DOM tests do not replace a real LuCI browser/device check.

The approved interactive design reference is `design/mockups.html`. Production assets are under `htdocs/`, templates under `ucode/`, and registration/licensing files under `root/`.

## Licences

Original code uses the repository's GPL-3.0 licence. The LuCI compatibility layer retains Apache-2.0 notices. Lucide and Feather-derived icon notices are included in `root/usr/share/luci-theme-sandwich/LICENSE-Lucide`. No theme name or logo is rendered in the application chrome.
