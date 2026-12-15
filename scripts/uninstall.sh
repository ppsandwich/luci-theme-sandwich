#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-only
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run as root on the OpenWrt router.' >&2; exit 1; }
if command -v apk >/dev/null && apk info -e luci-theme-sandwich >/dev/null 2>&1; then
    echo 'This theme is managed by APK. Select another theme, then run apk del luci-theme-sandwich.' >&2
    exit 1
fi
/etc/init.d/sandwich-speedtest stop
/etc/init.d/sandwich-speedtest disable
rm -f /etc/init.d/sandwich-speedtest /tmp/sandwich-speedtest.json /tmp/sandwich-speedtest.new /var/run/sandwich-speedtest.lock
/etc/init.d/sandwich-traffic stop
/etc/init.d/sandwich-traffic disable
rm -f /etc/init.d/sandwich-traffic /tmp/sandwich-traffic.json /tmp/sandwich-traffic.json.new
current=$(uci -q get luci.main.mediaurlbase || true)
if [ "$current" = /luci-static/sandwich ]; then
    previous=$(cat /etc/luci-theme-sandwich.previous-theme 2>/dev/null || true)
    case "$previous" in
        /luci-static/*) ;;
        *) previous=/luci-static/bootstrap ;;
    esac
    # Accept a single theme directory name only, and ensure it is usable.
    name=${previous#/luci-static/}
    case "$name" in ''|*/*|*..*|sandwich) name=bootstrap ;; esac
    if [ ! -f "/usr/share/ucode/luci/template/themes/$name/header.ut" ]; then
        name=bootstrap
    fi
    [ -f "/usr/share/ucode/luci/template/themes/$name/header.ut" ] || {
        echo 'No fallback theme found. Install/select another theme before uninstalling.' >&2; exit 1;
    }
    uci set "luci.main.mediaurlbase=/luci-static/$name"
fi
uci -q delete luci.themes.Unbranded || true
uci commit luci
rm -rf /www/luci-static/sandwich /usr/share/ucode/luci/template/themes/sandwich \
    /www/luci-static/resources/sandwich /www/luci-static/resources/view/sandwich
rm -f /www/luci-static/resources/menu-sandwich.js \
	/usr/share/rpcd/acl.d/luci-theme-sandwich-deco.json \
    /usr/share/rpcd/acl.d/luci-theme-sandwich-status.json \
    /usr/share/rpcd/acl.d/luci-theme-sandwich-config.json \
    /usr/share/luci/menu.d/luci-theme-sandwich.json \
    /usr/share/rpcd/ucode/sandwich.uc \
    /www/luci-static/resources/view/status/include/05_sandwich.js \
    /etc/luci-theme-sandwich.previous-theme /etc/uci-defaults/30_luci-theme-sandwich
rm -f /tmp/luci-indexcache.*
rm -rf /tmp/luci-modulecache
/etc/init.d/rpcd restart
rm -rf /usr/share/luci-theme-sandwich
printf '%s\n' 'Theme removed. Refresh LuCI.'
