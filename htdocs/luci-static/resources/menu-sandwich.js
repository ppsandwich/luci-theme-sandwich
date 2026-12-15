'use strict';
'require baseclass';
'require ui';

// The menu tree remains owned by LuCI: installed apps and ACLs are respected.
return baseclass.extend({
	__init__: function() {
		this.setupAppearance();
		this.setupMobileMenu();
		ui.menu.load().then(this.render.bind(this)).catch(function() {
			var nav = document.getElementById('sw-navigation');
			if (nav) nav.appendChild(E('p', {}, _('Navigation unavailable. Reload the page to retry.')));
		});
	},

	setupAppearance: function() {
		var button = document.getElementById('sw-appearance');
		if (!button) return;
		var preference = 'auto', media = matchMedia('(prefers-color-scheme: dark)');
		try { preference = localStorage.getItem('luci-sandwich-appearance') || 'auto'; } catch (e) {}
		if (!['auto', 'light', 'dark'].includes(preference)) preference = 'auto';
		function apply() {
			var dark = preference === 'dark' || (preference === 'auto' && media.matches);
			document.documentElement.dataset.darkmode = String(dark);
			var names = { auto: _('Automatic'), light: _('Light'), dark: _('Dark') };
			button.title = _('Colour scheme: %s. Click to change.').format(names[preference]);
			button.setAttribute('aria-label', button.title);
			button.firstElementChild.className = 'sw-icon sw-icon-' + (dark ? 'moon' : 'sun');
		}
		button.addEventListener('click', function() {
			preference = { auto: 'light', light: 'dark', dark: 'auto' }[preference];
			try { localStorage.setItem('luci-sandwich-appearance', preference); } catch (e) {}
			apply();
		});
		media.addEventListener('change', apply);
		apply();
	},

	setupMobileMenu: function() {
		var button = document.getElementById('sw-menu-toggle'), sidebar = document.getElementById('sw-sidebar');
		if (!button || !sidebar) return;
		function close() {
			document.body.classList.remove('sw-nav-open');
			button.setAttribute('aria-expanded', 'false');
		}
		button.addEventListener('click', function() {
			var open = document.body.classList.toggle('sw-nav-open');
			button.setAttribute('aria-expanded', String(open));
		});
		document.addEventListener('keydown', function(ev) {
			if (ev.key === 'Escape' && document.body.classList.contains('sw-nav-open')) { close(); button.focus(); }
		});
		document.addEventListener('click', function(ev) {
			if (!sidebar.contains(ev.target) && !button.contains(ev.target)) close();
		});
	},

	iconFor: function(name, parent, title) {
		// Match route IDs, not translated labels. A page can share its ID with
		// a category (network/network, system/system), so context matters.
		var categories = { status: 'activity', system: 'settings', services: 'blocks',
			network: 'network', logout: 'log-out' };
		if (!parent && categories[name]) return categories[name];
		var icons = {
			overview: 'layout-dashboard', routes: 'route', routesj: 'route', routing: 'route',
			iptables: 'shield-check', nftables: 'shield-check', firewall: 'shield-check',
			logs: 'scroll-text', syslog: 'scroll-text', dmesg: 'terminal',
			processes: 'cpu', realtime: 'chart-no-axes-combined', channel_analysis: 'radio-tower',
			system: 'server', admin: 'key-round', administration: 'key-round',
			software: 'package', opkg: 'package', package_manager: 'package',
			startup: 'power', crontab: 'calendar-clock', scheduled_tasks: 'calendar-clock',
			attendedsysupgrade: 'cloud-download', auc: 'cloud-download',
			leds: 'lightbulb', flash: 'archive', reboot: 'rotate-cw', mounts: 'hard-drive',
			footstrap: 'paintbrush', footstrap_config: 'paintbrush',
			argon: 'palette', argon_config: 'palette', sandwich: 'palette',
			ddns: 'globe', dynamic_dns: 'globe', adblock: 'shield-ban', adblock_fast: 'shield-ban',
			network: 'ethernet-port', interfaces: 'ethernet-port', switch: 'git-branch',
			wireless: 'wifi', dhcp: 'list-ordered', dns: 'book-open', diagnostics: 'stethoscope',
			sqm: 'gauge', qos: 'gauge', logout: 'log-out'
		};
		var key = String(name || '').toLowerCase().replace(/^luci-app-/, '').replace(/-/g, '_');
		if (icons[key]) return icons[key];
		// Theme configuration packages sometimes use vendor-specific route IDs.
		var label = String(title || '').toLowerCase();
		if (label.includes('footstrap')) return 'paintbrush';
		if (label.includes('argon')) return 'palette';
		return 'puzzle';
	},

	render: function(tree) {
		var nav = document.getElementById('sw-navigation');
		if (!nav) return;
		var self = this, path = L.env.dispatchpath || [], modes = ui.menu.getChildren(tree);
		var activeMode = modes.find(function(mode) { return mode.name === (L.env.requestpath[0] || 'admin'); }) || modes[0];
		if (!activeMode) return;
		ui.menu.getChildren(activeMode).forEach(function(group) {
			var children = ui.menu.getChildren(group), groupPath = [activeMode.name, group.name];
			var section = E('div', { 'class': 'sw-nav-group' });
			if (children.length) {
				var defaults = document.documentElement.dataset.navExpanded;
				var expanded = defaults === undefined || defaults.split(/\s+/).includes(group.name) || path[1] === group.name;
				var details = E('details', expanded ? { 'open': '' } : {}, [E('summary', {}, [
					E('i', { 'class': 'sw-icon sw-icon-' + self.iconFor(group.name, null, group.title), 'aria-hidden': 'true' }), group.name === 'system' ? _('Settings') : _(group.title)
				])]);
				var ul = E('ul');
				children.forEach(function(child) {
					var active = path[1] === group.name && path[2] === child.name;
					var attrs = { 'href': L.url.apply(L, groupPath.concat(child.name)), 'class': active ? 'sw-current' : '' };
					if (active) attrs['aria-current'] = 'page';
					ul.appendChild(E('li', {}, E('a', attrs, [
						E('i', { 'class': 'sw-icon sw-icon-' + self.iconFor(child.name, group.name, child.title), 'aria-hidden': 'true' }), _(child.title)
					])));
				});
				details.appendChild(ul); section.appendChild(details);
			} else {
				section.appendChild(E('a', { 'href': L.url.apply(L, groupPath) }, [
					E('i', { 'class': 'sw-icon sw-icon-' + self.iconFor(group.name, null, group.title), 'aria-hidden': 'true' }), group.name === 'system' ? _('Settings') : _(group.title)
				]));
			}
			nav.appendChild(section);
		});
		var modeMenu = document.getElementById('modemenu');
		if (modeMenu && modes.length > 1) {
			modes.forEach(function(mode) { modeMenu.appendChild(E('li', {}, E('a', { href: L.url(mode.name) }, _(mode.title)))); });
			modeMenu.style.display = '';
		}
		var node = tree, url = [];
		for (var i = 0; i < 3 && node; i++) { node = (node.children || {})[path[i]]; url.push(path[i]); }
		if (node) this.renderTabs(node, url, 3);
	},

	renderTabs: function(node, url, depth) {
		var tabs = document.getElementById('tabmenu'), children = ui.menu.getChildren(node), self = this;
		if (!tabs || !children.length) return;
		var list = E('ul', { 'class': 'tabs' }), activeNode;
		children.forEach(function(child) {
			var active = L.env.dispatchpath[depth] === child.name;
			var attrs = { href: L.url.apply(L, url.concat(child.name)) };
			if (active) { attrs['aria-current'] = 'page'; activeNode = child; }
			list.appendChild(E('li', { 'class': active ? 'active' : '' }, E('a', attrs, _(child.title))));
		});
		tabs.appendChild(list); tabs.style.display = '';
		if (activeNode) self.renderTabs(activeNode, url.concat(activeNode.name), depth + 1);
	}
});
