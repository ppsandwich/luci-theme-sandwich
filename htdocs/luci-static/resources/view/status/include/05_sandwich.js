'use strict';
'require baseclass';
'require network';
'require rpc';
'require sandwich.metrics as metrics';
'require sandwich.deco as deco';

var board = rpc.declare({ object: 'system', method: 'board', expect: { '': {} } });
var info = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
function enabled() { return document.documentElement.dataset.theme === 'sandwich'; }
function safe(promise) { return promise.catch(function() { return null; }); }
function icon(name) { return E('i', { 'class': 'sw-icon sw-icon-' + name, 'aria-hidden': 'true' }); }
function node(name, title, detail, extra) {
	return E('div', { 'class': 'sw-node ' + (extra || '') }, [icon(name), E('strong', {}, title), E('small', {}, detail)]);
}
function upstream(v4, v6, state) {
	var entries = [], seen = new Set();
	[v4, v6].forEach(function(networks, family) {
		(networks || []).forEach(function(net) {
			var key = family + ':' + net.getName();
			if (net.isUp() && !seen.has(key)) { entries.push({ net: net, ipv6: family === 1 }); seen.add(key); }
		});
	});
	var box = node('globe', _('Upstream'), entries.length ? Array.from(new Set(entries.map(function(entry) { return entry.net.getName(); }))).join(', ') : state, 'sw-node-upstream');
	function value(object, method) { return object && typeof object[method] === 'function' ? object[method]() : null; }
	function duration(seconds) { return Number.isFinite(seconds) && seconds >= 0 ? '%t'.format(seconds) : '—'; }
	entries.forEach(function(entry) {
		var net = entry.net, dev = value(net, 'getL3Device'), facts = E('dl', { 'class': 'sw-upstream-facts' });
		function field(label, content) {
			facts.appendChild(E('div', {}, [E('dt', {}, label + ':'), E('dd', {}, typeof content === 'string' && content ? content : '—')]));
		}
		function rows(label, values) {
			if (!Array.isArray(values) || !values.length) field(label, null);
			else values.forEach(function(item) { field(label, item); });
		}
		field(_('Protocol'), value(net, 'getI18n'));
		rows(_('Address'), value(net, entry.ipv6 ? 'getIP6Addrs' : 'getIPAddrs'));
		field(_('Gateway'), value(net, entry.ipv6 ? 'getGateway6Addr' : 'getGatewayAddr'));
		rows(_('DNS'), value(net, entry.ipv6 ? 'getDNS6Addrs' : 'getDNSAddrs'));
		if (entry.ipv6) {
			var prefixes = value(net, 'getIP6Prefixes');
			if (Array.isArray(prefixes) && prefixes.length) rows(_('Prefix delegated'), prefixes);
		}
		field(_('Expires'), duration(value(net, 'getExpiry')));
		field(_('Connected'), duration(value(net, 'getUptime')));
		field(_('Device'), value(dev, 'getI18n') || value(dev, 'getName'));
		field(_('MAC address'), value(dev, 'getMAC'));
		box.appendChild(E('section', { 'class': 'sw-upstream-interface' }, [
			E('h3', {}, (entry.ipv6 ? _('IPv6') : _('IPv4')) + ' · ' + net.getName()), facts
		]));
	});
	return box;
}
function bytes(value) {
	if (!Number.isFinite(value) || value < 0) return '—';
	var units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'], index = 0;
	while (value >= 1024 && index < units.length - 1) { value /= 1024; index++; }
	return value.toFixed(index ? 2 : 0) + ' ' + units[index];
}
function subnet(address) {
	if (typeof address !== 'string') return null;
	var parts = address.split('/'), octets = parts[0].split('.').map(Number), prefix = Number(parts[1]);
	if (parts.length !== 2 || octets.length !== 4 || octets.some(function(n) { return !Number.isInteger(n) || n < 0 || n > 255; }) || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
	var ip = octets.reduce(function(n, octet) { return (n << 8) | octet; }, 0);
	var base = (ip & (prefix ? 0xffffffff << (32 - prefix) : 0)) >>> 0;
	return [base >>> 24, (base >>> 16) & 255, (base >>> 8) & 255, base & 255].join('.') + '/' + prefix;
}
function reportedClients(snapshot, stations) {
	var unique = new Set(), partial = !Array.isArray(stations), historical = false, known = Array.isArray(stations) && (!stations.length || stations.some(Array.isArray));
	function add(address) {
		if (typeof address !== 'string' || !/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(address)) { partial = true; return; }
		unique.add(address.replace(/-/g, ':').toUpperCase());
	}
	(stations || []).forEach(function(list) {
		if (!Array.isArray(list)) { partial = true; return; }
		list.forEach(function(client) { if (client) add(client.mac); else partial = true; });
	});
	if (snapshot && snapshot.schema_version === 1 && ['ok', 'partial', 'error'].includes(snapshot.state) && Array.isArray(snapshot.nodes)) {
		known = known || (snapshot.state === 'ok' && !snapshot.nodes.length) || snapshot.nodes.some(function(ap) { return ap && Array.isArray(ap.clients); });
		var now = Date.now() / 1000;
		function expired(t, limit) { return !Number.isFinite(t) || t <= 0 || t > now + 60 || now - t > limit; }
		historical = snapshot.state !== 'ok' || expired(snapshot.updated_at, snapshot.stale_after || 180) || expired(snapshot.nodes_updated_at, snapshot.topology_stale_after || 900);
		partial = partial || snapshot.state !== 'ok';
		snapshot.nodes.forEach(function(ap) {
			if (!ap || !Array.isArray(ap.clients)) { partial = true; return; }
			historical = historical || ap.online !== true || expired(ap.clients_updated_at, snapshot.stale_after || 180);
			ap.clients.forEach(function(client) { if (client) add(client.mac); else partial = true; });
		});
	} else if (!snapshot || !['disabled', 'unconfigured'].includes(snapshot.state)) partial = true;
	return !known ? _('Unavailable') : String(unique.size) + ' · ' + (historical ? _('Last reported') : _('Reported')) + (partial ? ' · ' + _('Partial data') : '');
}
function routerDetails(hardware, networks, wans, devices, snapshot, stations, counters) {
	var box = node('router', hardware.hostname || _('Router'), hardware.model || _('Model unavailable'), 'sw-node-router');
	var facts = E('dl', { 'class': 'sw-router-facts' });
	function field(label, content) { facts.appendChild(E('div', {}, [E('dt', {}, label), E('dd', {}, content)])); }
	field(_('Total clients'), reportedClients(snapshot, stations));
	var wanNames = new Set(wans.map(function(net) { return net.getName(); })), subnets = new Set();
	(networks || []).forEach(function(net) {
		if (!net.isUp() || wanNames.has(net.getName())) return;
		var dev = typeof net.getDevice === 'function' ? net.getDevice() : net.getL3Device();
		if (net.getName() !== 'lan' && (!dev || dev.getType() !== 'bridge')) return;
		(net.getIPAddrs() || []).forEach(function(address) { var value = subnet(address); if (value) subnets.add(value); });
	});
	field(_('LAN subnet'), subnets.size ? Array.from(subnets).join('\n') : '—');
	var ports = (devices || []).filter(function(dev) { return ['ethernet', 'switch'].includes(dev.getType()); });
	var portList = E('ul', { 'class': 'sw-router-ports' });
	ports.forEach(function(port) {
		var carrier = port.getCarrier(), mbps = port.getSpeed();
		portList.appendChild(E('li', {}, [E('strong', {}, port.getName()), E('span', {},
			carrier === false ? _('No link') : carrier !== true ? _('Unknown') :
			(mbps > 0 ? _('%d Mbit/s').format(mbps) : _('Link up')) + (port.getDuplex() ? ' · ' + port.getDuplex() : ''))]));
	});
	field(_('Port status'), ports.length ? portList : _('Unavailable'));
	field(_('Downloaded'), bytes(counters && counters.rx));
	field(_('Uploaded'), bytes(counters && counters.tx));
	box.appendChild(facts);
	box.appendChild(E('small', { 'class': 'sw-router-note' }, _('Clients: unique reported MACs. Traffic: WAN totals since counters reset.')));
	return box;
}
function svgElement(tag, attrs) {
	var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
	Object.keys(attrs).forEach(function(key) { el.setAttribute(key, attrs[key]); });
	return el;
}
function speed(value) { return Number.isFinite(value) ? value.toFixed(value < 10 ? 2 : 1) : '—'; }

return baseclass.extend({
	title: _('Network topology'),

	load: function() {
		if (!enabled()) return Promise.resolve(null);
		return Promise.all([
			safe(board()), safe(info()), safe(network.getWANNetworks()), safe(network.getWAN6Networks()),
			safe(network.getDevices()),
			safe(network.getWifiNetworks().then(function(nets) {
				return Promise.all(nets.filter(function(net) {
					return net && ['ap', 'ap-wds'].includes(net.getMode()) && !net.isDisabled();
				}).map(function(net) { return safe(net.getAssocList()); }));
			})),
			deco.load(), safe(network.getNetworks()),
			safe(network.getWifiDevices().then(function(radios) {
				return radios.map(function(radio) {
					if (radio.isDisabled()) return false;
					var up = radio.ubus('dev', 'up');
					return typeof up === 'boolean' ? up : null;
				});
			}))
		]);
	},

	render: function(data) {
		if (!enabled() || !data) return null;
		var hardware = data[0] || {}, system = data[1] || {}, wans = (data[2] || []).concat(data[3] || []);
		var wanKnown = data[2] !== null && data[3] !== null;
		var active = wans.filter(function(net) { return net.isUp(); });
		var ports = (data[4] || []).filter(function(dev) {
			return ['ethernet', 'switch'].includes(dev.getType()) && dev.isBridgePort();
		});
		var connected = ports.filter(function(dev) { return dev.getCarrier(); });
		var stationsKnown = data[5] !== null && data[5].every(function(list) { return Array.isArray(list); });
		var macs = new Set();
		(data[5] || []).forEach(function(list) {
			(list || []).forEach(function(station) { if (station.mac) macs.add(station.mac.toLowerCase()); });
		});
		var current = metrics.counter(active, Date.now());
		// Never chart a partial WAN set as a drop in traffic when an RPC fails.
		if (!wanKnown) current = null;
		var rate = metrics.sample(this.previous, current);
		this.previous = current;
		if (!rate) this.history = [];
		else { this.history = (this.history || []).concat(rate).slice(-60); }

		this.decoTopologyState = this.decoTopologyState || {};
		var mesh = deco.renderTopology(data[6], this.decoTopologyState);
		var state = !wanKnown ? _('Unavailable') : active.length ? _('Upstream active') : _('No default route');
		var rv = E('div', { 'class': 'sw-overview' }, [
			E('div', { 'class': 'sw-health' }, [
				E('span', { 'class': 'sw-status' + (active.length ? '' : ' sw-down') }, state)]),
			E('div', { 'class': 'sw-topology sw-topology-with-mesh', 'role': 'group', 'aria-label': _('Network topology') }, [
				upstream(data[2], data[3], state),
				E('div', { 'class': 'sw-topology-line', 'aria-hidden': 'true' }),
				routerDetails(hardware, data[7], wans, data[4], data[6], data[5], current),
				E('div', { 'class': 'sw-topology-line', 'aria-hidden': 'true' }),
				E('div', { 'class': 'sw-branches' }, [
					node('ethernet-port', _('Bridged Ethernet'), data[4] === null ? _('Unavailable') : _('%d of %d links active').format(connected.length, ports.length)),
					Array.isArray(data[8]) && data[8].every(function(up) { return up === false; }) ? null :
						node('wifi', _('Router Wi-Fi clients'), stationsKnown ? _('%d associated MAC addresses').format(macs.size) : _('Unavailable')),
					mesh
				].filter(function(branch) { return branch !== null; }))
			]),
			E('p', { 'class': 'sw-network-note' }, _('Upstream state reflects routing, not an internet reachability test. Ethernet links are router ports, not downstream device counts.')),
			E('dl', { 'class': 'sw-stats' }, [
				this.stat(_('Download'), speed(rate && rate.rx), _('Mbit/s'), 'arrow-down'),
				this.stat(_('Upload'), speed(rate && rate.tx), _('Mbit/s'), 'arrow-up'),
				this.stat(_('Uptime'), Number.isFinite(system.uptime) ? '%t'.format(system.uptime) : '—', '', null)
			]),
			this.chart()
		]);
		// Measure header centres after layout; expanded client lists are not endpoints.
		if (this.connectorObserver) this.connectorObserver.disconnect();
		var branches = rv.querySelector('.sw-branches');
		var anchors = Array.from(branches.querySelectorAll(':scope > .sw-node, .sw-mesh-ap > summary'));
		if (typeof ResizeObserver !== 'undefined') {
			this.connectorObserver = new ResizeObserver(function() {
				if (!branches.isConnected || !anchors.length) return;
				var origin = branches.getBoundingClientRect().top;
				var centres = anchors.map(function(anchor) {
					var rect = anchor.getBoundingClientRect();
					return rect.top + rect.height / 2 - origin;
				});
				var first = Math.min.apply(Math, centres), last = Math.max.apply(Math, centres);
				branches.style.setProperty('--sw-connector-top', first + 'px');
				branches.style.setProperty('--sw-connector-height', (last - first) + 'px');
			});
			this.connectorObserver.observe(branches);
			anchors.forEach(function(anchor) { this.connectorObserver.observe(anchor); }, this);
		}
		if (ports.length) {
			var self = this, attrs = { 'class': 'sw-disclosure' };
			if (this.portsOpen) attrs.open = '';
			var details = E('details', attrs, [E('summary', {}, _('Ethernet links')),
				E('ul', { 'class': 'sw-port-list' }, ports.map(function(port) {
					var carrier = port.getCarrier(), mbps = port.getSpeed();
					return E('li', {}, [E('strong', {}, port.getName()), E('small', {}, !carrier ? _('No link') :
						(mbps > 0 ? _('%d Mbit/s').format(mbps) : _('Connected')) + ' · ' + (port.getDuplex() || _('Duplex unknown')))]);
				}))
			]);
			// Persist between the standard status page's DOM replacements.
			details.addEventListener('toggle', function() { if (details.isConnected) self.portsOpen = details.open; });
			rv.appendChild(details);
		}
		this.decoState = this.decoState || {};
		rv.appendChild(deco.render(data[6], this.decoState));
		return rv;
	},

	stat: function(label, value, unit, name) {
		return E('div', { 'class': 'sw-stat' }, [E('dt', {}, name ? [icon(name), label] : label),
			E('dd', {}, [value, unit ? E('small', {}, ' ' + unit) : ''])]);
	},

	chart: function() {
		var history = this.history || [], ceiling = Math.max(1, ...history.map(function(p) { return Math.max(p.rx, p.tx); }));
		var figure = E('figure', { 'class': 'sw-chart' }, [E('figcaption', {}, [
			E('strong', {}, _('WAN traffic')), E('span', {}, _('Solid: download · Dashed: upload'))])]);
		if (history.length < 2) {
			figure.appendChild(E('p', { 'class': 'sw-muted' }, _('Collecting traffic samples… Rates use the combined active upstream interfaces.')));
			return figure;
		}
		var chart = svgElement('svg', { viewBox: '0 0 600 125', preserveAspectRatio: 'none', role: 'img', 'aria-label': _('Recent download and upload rates; current values are shown above.') });
		[10, 62, 115].forEach(function(y) { chart.appendChild(svgElement('path', { d: 'M5 ' + y + 'H595', stroke: 'var(--sw-line)', fill: 'none' })); });
		['rx', 'tx'].forEach(function(field) {
			chart.appendChild(svgElement('polyline', { points: metrics.points(history, field, ceiling), fill: 'none', stroke: field === 'rx' ? 'var(--sw-accent)' : 'var(--sw-muted)', 'stroke-width': 2, 'stroke-dasharray': field === 'tx' ? '5 4' : 'none', 'vector-effect': 'non-scaling-stroke' }));
		});
		figure.appendChild(chart);
		figure.appendChild(E('div', { 'class': 'sw-chart-axis' }, [
			E('span', {}, _('%d seconds ago').format(Math.round((history[history.length - 1].time - history[0].time) / 1000))),
			E('span', {}, _('Scale: 0–%s Mbit/s').format(ceiling.toFixed(1))), E('span', {}, _('Now'))
		]));
		return figure;
	}
});
