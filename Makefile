include $(TOPDIR)/rules.mk

PKG_NAME:=luci-theme-sandwich
PKG_VERSION:=0.1.3
PKG_RELEASE:=1
PKG_LICENSE:=GPL-3.0-only Apache-2.0 ISC MIT

LUCI_TITLE:=Clean, unbranded LuCI theme
LUCI_DEPENDS:=+luci-base +luci-mod-status +luci-theme-bootstrap +rpcd-mod-ucode +ucode-mod-uci +ucode-mod-fs +ucode-mod-rtnl +ucode-mod-ubus +ucode-mod-uloop +python3-light +python3-urllib +python3-logging +python3-openssl
LUCI_PKGARCH:=all

# Keep Bootstrap installed as a recovery theme. Do not switch on upgrades.
define Package/luci-theme-sandwich/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	if [ ! -f /usr/share/ucode/luci/template/themes/sandwich/header.ut ]; then
		if [ "$$(uci -q get luci.main.mediaurlbase)" = /luci-static/sandwich ]; then
			uci set luci.main.mediaurlbase=/luci-static/bootstrap
		fi
		uci -q delete luci.themes.Unbranded
		uci commit luci
	fi
}
exit 0
endef

# Works from package/luci-theme-sandwich or feeds/luci/themes/luci-theme-sandwich.
include $(TOPDIR)/feeds/luci/luci.mk

# call BuildPackage - OpenWrt buildroot signature
