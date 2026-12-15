#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu
bundle=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
prefix=
if [ "${1:-}" = '--root' ] && [ "$#" = 2 ]; then
    prefix=$(CDPATH= cd -- "$2" && pwd)
    [ "$prefix" != / ] || { echo 'Use without --root for a live install.' >&2; exit 1; }
elif [ "$#" != 0 ]; then
    echo 'Usage: sh install.sh [--root EXISTING_STAGING_DIRECTORY]' >&2; exit 1
fi
[ -d "$bundle/payload" ] || { echo 'Run this installer from the extracted release bundle.' >&2; exit 1; }
if [ -z "$prefix" ]; then
    [ "$(id -u)" = 0 ] || { echo 'Run as root on the OpenWrt router.' >&2; exit 1; }
    [ -f /etc/openwrt_release ] && [ -d /usr/share/ucode/luci ] && [ -f /www/luci-static/resources/view/status/index.js ] || {
        echo 'This installer requires OpenWrt with ucode-based LuCI installed.' >&2; exit 1;
    }
    command -v uci >/dev/null
    python3 -c "import concurrent.futures, fcntl, http.client, ssl" || {
        echo "Install python3-light, python3-urllib, python3-logging and python3-openssl before installing this theme." >&2; exit 1;
    }
    case "$(. /etc/openwrt_release; printf '%s' "$DISTRIB_RELEASE")" in
        25.12.*) ;;
        *) echo 'This release targets OpenWrt 25.12.x.' >&2; exit 1 ;;
    esac
    if command -v apk >/dev/null && apk info -e luci-theme-sandwich >/dev/null 2>&1; then
        echo 'An APK installation exists. Upgrade it with apk instead of this installer.' >&2; exit 1
    fi
    previous=$(uci -q get luci.main.mediaurlbase || true)
    if [ "$previous" != /luci-static/sandwich ] && [ ! -f /etc/luci-theme-sandwich.previous-theme ]; then
        printf '%s\n' "$previous" > /etc/luci-theme-sandwich.previous-theme
        chmod 600 /etc/luci-theme-sandwich.previous-theme
    fi
fi
# All paths in the payload belong to this theme; no core LuCI files are replaced.
cp -R "$bundle/payload/." "${prefix:-/}/"
if [ -n "$prefix" ]; then
    echo "Theme staged in $prefix; no services or UCI configuration changed."
    exit 0
fi
sh /etc/uci-defaults/30_luci-theme-sandwich
rm -f /etc/uci-defaults/30_luci-theme-sandwich
uci set luci.main.mediaurlbase=/luci-static/sandwich
uci commit luci
rm -f /tmp/luci-indexcache.*
rm -rf /tmp/luci-modulecache
/etc/init.d/rpcd restart
printf '%s\n' 'Theme installed and selected. Refresh LuCI (hard refresh if necessary).' \
    'To roll back: sh /usr/share/luci-theme-sandwich/uninstall.sh'
