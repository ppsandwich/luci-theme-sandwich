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
function svgElement(tag, attrs) {
	var el = document.createElementNS('http://www.w3.org/2000/svg', tag);
	Object.keys(attrs).forEach(function(key) { el.setAttribute(key, attrs[key]); });
	return el;
}
function speed(value) { return Number.isFinite(value) ? value.toFixed(value < 10 ? 2 : 1) : '—'; }

return baseclass.extend({
	title: _('At a glance'),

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
			deco.load()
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

		var state = !wanKnown ? _('Unavailable') : active.length ? _('Upstream active') : _('No default route');
		var heading = !wanKnown ? _('Network status unavailable') : active.length ? _('Your network, at a glance.') : _('Check your upstream connection.');
		var rv = E('div', { 'class': 'sw-overview' }, [
			E('h2', {}, heading),
			E('p', {}, _('Live router status. Full system and network details follow below.')),
			E('div', { 'class': 'sw-health' }, [E('strong', {}, _('Network topology')),
				E('span', { 'class': 'sw-status' + (active.length ? '' : ' sw-down') }, state)]),
			E('div', { 'class': 'sw-topology', 'role': 'group', 'aria-label': _('Network topology') }, [
				node('globe', _('Upstream'), active.length ? Array.from(new Set(active.map(function(net) { return net.getName(); }))).join(', ') : state),
				E('div', { 'class': 'sw-topology-line', 'aria-hidden': 'true' }),
				node('router', hardware.hostname || _('Router'), hardware.model || _('Model unavailable'), 'sw-node-router'),
				E('div', { 'class': 'sw-topology-line', 'aria-hidden': 'true' }),
				E('div', { 'class': 'sw-branches' }, [
					node('ethernet-port', _('Bridged Ethernet'), data[4] === null ? _('Unavailable') : _('%d of %d links active').format(connected.length, ports.length)),
					node('wifi', _('Router Wi-Fi clients'), stationsKnown ? _('%d associated MAC addresses').format(macs.size) : _('Unavailable'))
				])
			]),
			E('p', { 'class': 'sw-network-note' }, _('Upstream state reflects routing, not an internet reachability test. Ethernet links are router ports, not downstream device counts.')),
			E('dl', { 'class': 'sw-stats' }, [
				this.stat(_('Download'), speed(rate && rate.rx), _('Mbit/s'), 'arrow-down'),
				this.stat(_('Upload'), speed(rate && rate.tx), _('Mbit/s'), 'arrow-up'),
				this.stat(_('Uptime'), Number.isFinite(system.uptime) ? '%t'.format(system.uptime) : '—', '', null)
			]),
			this.chart()
		]);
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
