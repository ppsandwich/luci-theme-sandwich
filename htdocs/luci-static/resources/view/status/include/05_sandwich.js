'use strict';
'require baseclass';
'require network';
'require rpc';
'require sandwich.metrics as metrics';
'require sandwich.deco as deco';

var board = rpc.declare({ object: 'system', method: 'board', expect: { '': {} } });
var services = rpc.declare({ object: 'luci.sandwich', method: 'status', expect: { '': {} }, reject: true });
var info = rpc.declare({ object: 'system', method: 'info', expect: { '': {} } });
function enabled() { return document.documentElement.dataset.theme === 'sandwich'; }
function safe(promise) { return promise.catch(function() { return null; }); }
function icon(name) { return E('i', { 'class': 'sw-icon sw-icon-' + name, 'aria-hidden': 'true' }); }
function node(name, title, detail, extra) {
	return E('div', { 'class': 'sw-node ' + (extra || '') }, [icon(name), E('strong', {}, title), E('small', {}, detail)]);
}
function speedResults(data) {
	var now = Date.now();
	return data && Array.isArray(data.results) ? data.results.filter(function(p) {
		return p && p.status === 'ok' && Number.isFinite(p.time) && p.time >= now - 86400000 && p.time <= now + 5000 &&
			[p.rx, p.tx].every(function(v) { return Number.isFinite(v) && v >= 0; });
	}).sort(function(a, b) { return a.time - b.time; }) : [];
}
function latestSpeed(result) {
	return _('Latest: %s down · %s up Mbit/s').format(result.rx.toFixed(1), result.tx.toFixed(1));
}
function upstream(v4, v6, state, disconnected, latest) {
	var entries = [], seen = new Set();
	[v4, v6].forEach(function(networks, family) {
		(networks || []).forEach(function(net) {
			var key = family + ':' + net.getName();
			if (net.isUp() && !seen.has(key)) { entries.push({ net: net, ipv6: family === 1 }); seen.add(key); }
		});
	});
	var box = node('globe', _('Internet'), entries.length ? (latest ? latestSpeed(latest) : _('Latest: unavailable')) : state, 'sw-node-upstream' + (disconnected ? ' sw-internet-down' : ''));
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
	var unique = new Set(), known = Array.isArray(stations) && (!stations.length || stations.some(Array.isArray));
	function add(address) {
		if (typeof address !== 'string' || !/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(address)) { return; }
		unique.add(address.replace(/-/g, ':').toUpperCase());
	}
	(stations || []).forEach(function(list) {
		if (!Array.isArray(list)) { return; }
		list.forEach(function(client) { if (client) add(client.mac); });
	});
	if (snapshot && snapshot.schema_version === 1 && ['ok', 'partial', 'error'].includes(snapshot.state) && Array.isArray(snapshot.nodes)) {
		known = known || (snapshot.state === 'ok' && !snapshot.nodes.length) || snapshot.nodes.some(function(ap) { return ap && Array.isArray(ap.clients); });
		snapshot.nodes.forEach(function(ap) {
			if (!ap || !Array.isArray(ap.clients)) { return; }
			ap.clients.forEach(function(client) { if (client) add(client.mac); });
		});
	}
	return !known ? _('Unavailable') : String(unique.size);
}
function routerDetails(hardware, networks, wans, devices, snapshot, stations, counters) {
	var box = node('router', hardware.hostname || _('Router'), hardware.model || _('Model unavailable'), 'sw-node-router');
	var facts = E('dl', { 'class': 'sw-router-facts' });
	function field(label, content) { facts.appendChild(E('div', {}, [E('dt', {}, label + ':'), E('dd', {}, content)])); }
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
			(mbps > 0 ? _('%d Mbit/s').format(mbps) : _('Link up')))]));
	});
	field(_('Port status'), ports.length ? portList : _('Unavailable'));
	field(_('Downloaded'), bytes(counters && counters.rx));
	field(_('Uploaded'), bytes(counters && counters.tx));
	box.appendChild(facts);
	return box;
}
function ethernetCard(records, devices, hints, state, snapshot) {
	var decoClients = new Set(), wiredDecos = new Set();
	function normalMAC(value) { return typeof value === 'string' && /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(value) ? value.replace(/-/g, ':').toUpperCase() : null; }
	function fresh(timestamp, limit) {
		var now = Date.now() / 1000;
		return Number.isFinite(timestamp) && timestamp > 0 && timestamp <= now + 60 && now - timestamp <= limit;
	}
	if (snapshot && snapshot.schema_version === 1 && ['ok', 'partial', 'error'].includes(snapshot.state) && Array.isArray(snapshot.nodes)) {
		snapshot.nodes.forEach(function(ap) {
			if (!ap) return;
			var apMAC = normalMAC(ap.mac);
			var wired = ap.online === true && snapshot.state === 'ok' &&
				fresh(snapshot.updated_at, snapshot.stale_after || 180) &&
				fresh(snapshot.nodes_updated_at, snapshot.topology_stale_after || 900) &&
				Array.isArray(ap.backhaul) && ap.backhaul.includes('wired');
			if (apMAC) {
				if (ap.role === 'main' || wired) wiredDecos.add(apMAC);
				else decoClients.add(apMAC);
			}
			if (!Array.isArray(ap.clients)) return;
			ap.clients.forEach(function(client) {
				if (client && typeof client.mac === 'string' && /^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(client.mac))
					decoClients.add(client.mac.replace(/-/g, ':').toUpperCase());
			});
		});
	}
	var ports = new Set((devices || []).filter(function(dev) {
		return ['ethernet', 'switch'].includes(dev.getType()) && dev.isBridgePort();
	}).map(function(dev) { return dev.getName(); }));
	var clients = new Map(), known = Array.isArray(records) && Array.isArray(devices);
	(records || []).forEach(function(record) {
		if (!record || !ports.has(record.port) || typeof record.mac !== 'string' || !/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(record.mac)) return;
		var mac = record.mac.toUpperCase();
		if (decoClients.has(mac) && !wiredDecos.has(mac)) return;
		if (!clients.has(mac)) clients.set(mac, { mac: mac, ports: new Set() });
		clients.get(mac).ports.add(record.port);
	});
	var attrs = { 'class': 'sw-mesh-ap sw-ethernet-clients' };
	if (state.open) attrs.open = '';
	var box = E('details', attrs, [E('summary', {}, [icon('ethernet-port'),
		E('span', { 'class': 'sw-mesh-identity' }, [E('strong', {}, _('Bridged Ethernet'))]),
		E('span', { 'class': 'sw-mesh-count' }, !known ? _('Clients unknown') : clients.size === 1 ? _('1 client') : _('%d clients').format(clients.size))
	])]);
	box.addEventListener('toggle', function() { if (box.isConnected) state.open = box.open; });
	if (!known) box.appendChild(E('p', { 'class': 'sw-network-note' }, _('Client list unavailable.')));
	else if (!clients.size) box.appendChild(E('p', { 'class': 'sw-network-note' }, _('No clients learned on Ethernet ports.')));
	else {
		var list = E('ul', { 'class': 'sw-mesh-clients', tabindex: '0', 'aria-label': _('Bridged Ethernet clients') });
		Array.from(clients.values()).map(function(client) {
			client.name = hints ? hints.getHostnameByMACAddr(client.mac) : null;
			client.ip = hints ? hints.getIPAddrByMACAddr(client.mac) || hints.getIP6AddrByMACAddr(client.mac) : null;
			return client;
		}).sort(function(a, b) { return (a.name || a.mac).localeCompare(b.name || b.mac); }).forEach(function(client) {
			list.appendChild(E('li', {}, [E('strong', {}, client.name || client.mac),
				E('small', {}, [client.ip, client.name ? client.mac : null, Array.from(client.ports).join(', ')].filter(Boolean).join(' · '))]));
		});
		box.appendChild(list);
	}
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
			})), safe(services()), safe(network.getHostHints())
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
		var traffic = data[9] && data[9].traffic;
		this.history = metrics.history(traffic || { samples: this.history }, Date.now());
		if (traffic) {
			var latest = this.history[this.history.length - 1];
			rate = latest && Date.now() - latest.time <= 30000 && latest.rx !== null ? latest : null;
		}

		this.decoTopologyState = this.decoTopologyState || {};
		var mesh = deco.renderTopology(data[6], this.decoTopologyState);
		var candidates = wans.concat((data[7] || []).filter(function(net) { return /^wan[0-9]*6?$/.test(net.getName()); }));
		var cableDown = candidates.length > 0 && candidates.every(function(net) {
			var dev = typeof net.getL2Device === 'function' ? net.getL2Device() : null;
			if (!dev && typeof net.getDevice === 'function') dev = net.getDevice();
			if (!dev) dev = net.getL3Device();
			return dev && dev.getType() === 'ethernet' && dev.getCarrier() === false;
		});
		var state = !wanKnown ? _('Unavailable') : active.length ? _('Connected') : cableDown ? _('Cable disconnected') : _('Not connected');
		var optional = data[9] || {}, hosts = optional.ddns && Array.isArray(optional.ddns.hostnames) ?
			Array.from(new Set(optional.ddns.hostnames.filter(function(host) { return typeof host === 'string' && host.length; }))) : [];
		var internet = E('div', { 'class': 'sw-internet-column' }, [upstream(data[2], data[3], state, wanKnown && !active.length, speedResults(optional.speedtest).slice(-1)[0])]);
		if (hosts.length) internet.appendChild(E('section', { 'class': 'sw-service-card sw-ddns' }, [
			E('strong', {}, _('Dynamic DNS')), E('ul', {}, hosts.map(function(host) { return E('li', {}, host); }))
		]));
		var adblock = optional.adblock, adblockCard = null;
		if (adblock && adblock.enabled === true) {
			var labels = { enabled: _('Active'), paused: _('Paused'), disabled: _('Stopped'), processing: _('Updating'), error: _('Error') };
			var status = labels[adblock.status] || _('Status unavailable');
			var count = String(adblock.blocked_domains == null ? '' : adblock.blocked_domains).replace(/\s/g, '');
			adblockCard = E('section', { 'class': 'sw-service-card sw-adblock' }, [E('strong', {}, _('Adblock')), E('span', {}, status)]);
			if (/^\d+$/.test(count)) adblockCard.appendChild(E('small', {}, _('%s domains blocked').format(Number(count).toLocaleString())));
		}
		this.ethernetState = this.ethernetState || {};
		var rv = E('div', { 'class': 'sw-overview' }, [
			E('div', { 'class': 'sw-topology sw-topology-with-mesh', 'role': 'group', 'aria-label': _('Network topology') }, [
				internet,
				E('div', { 'class': 'sw-topology-line', 'aria-hidden': 'true' }),
				routerDetails(hardware, data[7], wans, data[4], data[6], data[5], current),
				E('div', { 'class': 'sw-topology-line', 'aria-hidden': 'true' }),
				E('div', { 'class': 'sw-branches' }, [
					adblockCard,
					ethernetCard(optional.ethernet, data[4], data[10], this.ethernetState, data[6]),
					Array.isArray(data[8]) && data[8].every(function(up) { return up === false; }) ? null :
						node('wifi', _('Router Wi-Fi clients'), stationsKnown ? _('%d associated MAC addresses').format(macs.size) : _('Unavailable')),
					mesh
				].filter(function(branch) { return branch !== null; }))
			]),
			E('dl', { 'class': 'sw-stats' }, [
				this.stat(_('Download'), speed(rate && rate.rx), _('Mbit/s'), 'arrow-down'),
				this.stat(_('Upload'), speed(rate && rate.tx), _('Mbit/s'), 'arrow-up'),
				this.stat(_('Uptime'), Number.isFinite(system.uptime) ? '%t'.format(system.uptime) : '—', '', null)
			]),
			E('div', { 'class': 'sw-charts' }, [this.chart(), this.speedtestChart(data[9] && data[9].speedtest)])
		]);
		// Measure header centres after layout; expanded client lists are not endpoints.
		if (this.connectorObserver) this.connectorObserver.disconnect();
		var branches = rv.querySelector('.sw-branches');
		var anchors = Array.from(branches.querySelectorAll(':scope > .sw-node, .sw-mesh-ap > summary'));
		if (typeof ResizeObserver !== 'undefined') {
			this.connectorObserver = new ResizeObserver(function() {
				if (!branches.isConnected || !anchors.length) return;
				var bounds = branches.getBoundingClientRect();
				// DOM rectangles include UI zoom; connector CSS uses unscaled layout pixels.
				var scale = branches.offsetHeight ? bounds.height / branches.offsetHeight : 1;
				var origin = bounds.top;
				var centres = anchors.map(function(anchor) {
					var rect = anchor.getBoundingClientRect();
					return (rect.top + rect.height / 2 - origin) / scale;
				});
				var first = Math.min.apply(Math, centres), last = Math.max.apply(Math, centres);
				branches.style.setProperty('--sw-connector-top', first + 'px');
				branches.style.setProperty('--sw-connector-height', (last - first) + 'px');
				// Service cards and expanded lists must not move the junction off the spine.
				branches.previousElementSibling.style.top = ((first + last - bounds.height / scale) / 2) + 'px';
			});
			this.connectorObserver.observe(branches);
			anchors.forEach(function(anchor) { this.connectorObserver.observe(anchor); }, this);
			Array.from(branches.querySelectorAll('.sw-service-card, details')).forEach(function(card) {
				this.connectorObserver.observe(card);
			}, this);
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

	speedtestChart: function(data) {
		var now = Date.now(), start = now - 86400000;
		var rows = data && Array.isArray(data.results) ? data.results.filter(function(p) {
			return p && Number.isFinite(p.time) && p.time >= start && p.time <= now + 5000;
		}).sort(function(a, b) { return a.time - b.time; }) : [];
		var valid = rows.filter(function(p) { return p.status === 'ok' && [p.rx, p.tx].every(function(v) { return Number.isFinite(v) && v >= 0; }); });
		var caption = E('figcaption', {}, [E('strong', {}, _('Speed tests')), E('span', {}, _('Solid: download · Dashed: upload'))]);
		var figure = E('figure', { 'class': 'sw-chart sw-speedtest-chart' }, [caption]);
		var statuses = { running: _('Testing…'), busy: _('Skipped: network busy or traffic unavailable'), error: _('Last test failed'), interrupted: _('Last test interrupted'), unavailable: _('WAN unavailable') };
		if (data && statuses[data.status]) figure.appendChild(E('p', { 'class': 'sw-muted' }, statuses[data.status]));
		if (!valid.length) {
			figure.appendChild(E('p', { 'class': 'sw-muted' }, _('Waiting for the first idle-network speed test…')));
			return figure;
		}
		var ceiling = Math.max(1, ...valid.map(function(p) { return Math.max(p.rx, p.tx); }));
		var chart = svgElement('svg', { viewBox: '0 0 600 125', preserveAspectRatio: 'none', role: 'img', 'aria-label': _('Download and upload speed tests over the last 24 hours') });
		[10, 62, 115].forEach(function(y) { chart.appendChild(svgElement('path', { d: 'M5 ' + y + 'H595', stroke: 'var(--sw-line)', fill: 'none' })); });
		function x(p) { return 5 + (p.time - start) / 86400000 * 590; }
		function y(p, field) { return 115 - p[field] / ceiling * 105; }
		['rx', 'tx'].forEach(function(field) {
			var previous = null, parts = [];
			rows.forEach(function(p) {
				if (!valid.includes(p)) return;
				parts.push((!previous ? 'M' : 'L') + x(p).toFixed(1) + ',' + y(p, field).toFixed(1));
				previous = p;
			});
			var color = field === 'rx' ? 'var(--sw-accent)' : 'var(--sw-muted)';
			chart.appendChild(svgElement('path', { d: parts.join(' '), fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-dasharray': field === 'tx' ? '5 4' : 'none', 'vector-effect': 'non-scaling-stroke' }));
			valid.forEach(function(p) {
				var dot = svgElement('circle', { cx: x(p), cy: y(p, field), r: 2.5, fill: color });
				var title = svgElement('title', {});
				title.textContent = new Date(p.time).toLocaleString() + ' · ' + (field === 'rx' ? _('Download') : _('Upload')) + ': ' + p[field].toFixed(2) + ' Mbit/s';
				dot.appendChild(title); chart.appendChild(dot);
			});
		});
		figure.appendChild(chart);
		figure.appendChild(E('div', { 'class': 'sw-chart-axis' }, [E('span', {}, _('24 hours ago')), E('span', {}, _('Scale: 0–%s Mbit/s').format(ceiling.toFixed(1))), E('span', {}, _('Now'))]));

		return figure;
	},

	chart: function() {
		var history = this.history || [], ceiling = Math.max(1, ...history.map(function(p) { return Math.max(p.rx || 0, p.tx || 0); }));
		var figure = E('figure', { 'class': 'sw-chart' }, [E('figcaption', {}, [
			E('strong', {}, _('WAN traffic')), E('span', {}, _('Solid: download · Dashed: upload'))])]);
		if (!history.some(function(p) { return p.rx !== null; })) {
			figure.appendChild(E('p', { 'class': 'sw-muted' }, _('Waiting for WAN traffic history…')));
			return figure;
		}
		var chart = svgElement('svg', { viewBox: '0 0 600 125', preserveAspectRatio: 'none', role: 'img', 'aria-label': _('Recent download and upload rates; current values are shown above.') });
		[10, 62, 115].forEach(function(y) { chart.appendChild(svgElement('path', { d: 'M5 ' + y + 'H595', stroke: 'var(--sw-line)', fill: 'none' })); });
		['rx', 'tx'].forEach(function(field) {
			chart.appendChild(svgElement('path', { d: metrics.path(history, field, ceiling), fill: 'none', stroke: field === 'rx' ? 'var(--sw-accent)' : 'var(--sw-muted)', 'stroke-width': 2, 'stroke-dasharray': field === 'tx' ? '5 4' : 'none', 'vector-effect': 'non-scaling-stroke' }));
		});
		figure.appendChild(chart);
		figure.appendChild(E('div', { 'class': 'sw-chart-axis' }, [
			E('span', {}, _('%s ago').format(metrics.age(history[history.length - 1].time - history[0].time))),
			E('span', {}, _('Scale: 0–%s Mbit/s').format(ceiling.toFixed(1))), E('span', {}, Date.now() - history[history.length - 1].time <= 30000 ? _('Now') : _('Last sample'))
		]));
		return figure;
	}
});
