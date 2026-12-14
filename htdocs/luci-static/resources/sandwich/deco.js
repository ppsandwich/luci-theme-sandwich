'use strict';
'require baseclass';
'require rpc';

// Contract and package implementation brief: docs/deco-package-handover.md.
// This call reads a local cache. It must never trigger a Deco login or poll.
var status = rpc.declare({ object: 'deco', method: 'status', expect: { '': {} }, reject: true });
function text(value, fallback) { return typeof value === 'string' && value ? value : fallback; }
function number(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0; }
function mac(value) { return typeof value === 'string' ? value.replace(/-/g, ':').toUpperCase() : ''; }
function old(timestamp, limit, now) {
	return !number(timestamp) || timestamp === 0 || timestamp > now + 60 || now - timestamp > limit;
}
function rate(value, stale) { return !stale && number(value) ? (value * 8 / 1000000).toFixed(2) + ' Mbit/s' : '—'; }
function band(value) {
	var labels = { wired: _('Ethernet'), '2.4GHz': _('2.4 GHz'), '5GHz': _('5 GHz'), '6GHz': _('6 GHz') };
	return Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : _('Unknown');
}
function field(label, value) { return E('div', {}, [E('dt', {}, label), E('dd', {}, value)]); }
function clientsFor(node) {
	if (!Array.isArray(node.clients)) return null;
	var unique = new Map();
	for (var client of node.clients) {
		if (!client || !/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac(client.mac))) return null;
		unique.set(mac(client.mac), client);
	}
	return Array.from(unique.values());
}

return baseclass.extend({
	load: function() { return status().catch(function() { return null; }); },

	renderTopology: function(data, state) {
		state = state || {};
		var branch = E('section', { 'class': 'sw-mesh-topology', 'aria-label': _('Deco mesh associations') });
		var valid = data && data.schema_version === 1 && ['ok', 'partial', 'error'].includes(data.state) &&
			Array.isArray(data.nodes) && data.nodes.every(function(n) { return n && /^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac(n.mac)); });
		if (!valid || !data.nodes.length) {
			var label = data && data.state === 'disabled' ? _('Monitoring disabled') :
				data && data.state === 'unconfigured' ? _('Monitoring not configured') : _('Mesh data unavailable');
			branch.appendChild(E('p', { 'class': 'sw-network-note' }, label));
			return branch;
		}
		var now = Date.now() / 1000;
		var stale = data.state !== 'ok' || old(data.updated_at, number(data.stale_after) ? data.stale_after : 180, now) ||
			old(data.nodes_updated_at, number(data.topology_stale_after) ? data.topology_stale_after : 900, now);
		var list = E('ul', { 'class': 'sw-mesh-aps' });
		data.nodes.forEach(function(ap) {
			var clients = clientsFor(ap), key = mac(ap.mac);
			var clientStale = stale || ap.online !== true || old(ap.clients_updated_at, number(data.stale_after) ? data.stale_after : 180, now);
			var online = ap.online === true ? (stale ? _('Last reported online') : _('Online')) :
				ap.online === false ? (stale ? _('Last reported offline') : _('Offline')) : _('Status unknown');
			var attrs = { 'class': 'sw-mesh-ap' };
			// Clients start collapsed; explicit expansions survive overview polling.
			if (state[key] === true) attrs.open = '';
			var details = E('details', attrs, [E('summary', {}, [
				E('i', { 'class': 'sw-icon sw-icon-wifi', 'aria-hidden': 'true' }),
				E('span', { 'class': 'sw-mesh-identity' }, [E('strong', {}, text(ap.name, text(ap.model, _('Access point')))),
					E('small', {}, text(ap.model, _('Model unknown')) + (ap.role === 'main' ? ' · ' + _('Main Deco') : '') + ' · ' + online)]),
				E('span', { 'class': 'sw-mesh-count' }, clients === null ? _('Clients unknown') : _('%d clients').format(clients.length))
			])]);
			details.addEventListener('toggle', function() { if (details.isConnected) state[key] = details.open; });
			if (clients === null) details.appendChild(E('p', { 'class': 'sw-network-note' }, _('Client associations unavailable.')));
			else if (!clients.length) details.appendChild(E('p', { 'class': 'sw-network-note' }, clientStale ? _('No clients in the last report.') : _('No clients reported.')));
			else {
				if (clientStale) details.appendChild(E('p', { 'class': 'sw-network-note' }, _('Client associations last reported')));
				var clientList = E('ul', { 'class': 'sw-mesh-clients', tabindex: '0', 'aria-label': _('Clients reported by %s').format(text(ap.name, ap.mac)) });
				clients.forEach(function(client) {
					clientList.appendChild(E('li', {}, [E('strong', {}, text(client.name, _('Unnamed device'))),
						E('small', {}, band(client.connection) + ' · ' + text(client.ip, mac(client.mac)))]));
				});
				details.appendChild(clientList);
			}
			list.appendChild(E('li', {}, details));
		});
		branch.appendChild(list);
		return branch;
	},

	render: function(data, state) {
		state = state || {};
		var panel = E('section', { 'class': 'sw-deco', 'aria-label': _('Deco mesh') });
		var header = E('div', { 'class': 'sw-health' }, [E('h3', {}, _('Deco mesh'))]);
		panel.appendChild(header);
		function message(label, detail) {
			header.appendChild(E('span', { 'class': 'sw-status sw-down' }, label));
			panel.appendChild(E('p', { 'class': 'sw-network-note' }, detail));
			return panel;
		}
		if (!data || !Object.keys(data).length)
			return message(_('Unavailable'), _('Deco monitoring is not available. Install and configure the Deco package, or check your access permissions.'));
		if (data.schema_version !== 1)
			return message(_('Update required'), _('The Deco package and dashboard use different data formats. Update them to compatible versions.'));
		if (data.state === 'unconfigured' || data.state === 'disabled')
			return message(data.state === 'disabled' ? _('Disabled') : _('Not configured'), _('Enable and configure Deco monitoring on the router to show access points and clients.'));
		if (!['ok', 'partial', 'error'].includes(data.state) || !Array.isArray(data.nodes) ||
			data.nodes.some(function(n) { return !n || !/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac(n.mac)); }))
			return message(_('Unavailable'), _('The Deco package returned an invalid status snapshot.'));

		var now = Date.now() / 1000;
		var stale = data.state !== 'ok' || old(data.updated_at, number(data.stale_after) ? data.stale_after : 180, now) ||
			old(data.nodes_updated_at, number(data.topology_stale_after) ? data.topology_stale_after : 900, now);
		header.appendChild(E('span', { 'class': 'sw-status' + (stale ? ' sw-down' : '') },
			data.state === 'partial' ? _('Partial data') : stale ? _('Cached data') : _('Reporting')));
		var updated = number(data.updated_at) && data.updated_at > 0 ? new Date(data.updated_at * 1000).toLocaleString() : _('Never');
		panel.appendChild(E('p', { 'class': 'sw-network-note' }, _('Last client update: %s').format(updated) +
			(stale ? ' · ' + _('Updates are incomplete or delayed. Status is last reported; traffic rates are hidden.') : '')));
		if (!data.nodes.length) {
			panel.appendChild(E('p', {}, data.state === 'ok' ? _('No Deco access points reported.') : _('No Deco snapshot available yet. Check the monitoring service.')));
			return panel;
		}
		var lists = data.nodes.map(clientsFor), unique = new Set();
		lists.forEach(function(list) { (list || []).forEach(function(c) { unique.add(mac(c.mac)); }); });
		panel.appendChild(E('p', { 'class': 'sw-network-note' },
			_('%d access points reported').format(data.nodes.length) + ' · ' +
			(lists.every(function(list) { return list === null; }) ? _('Client counts unavailable') : _('%d unique clients in available lists').format(unique.size)) +
			(lists.some(function(list) { return list === null; }) ? ' · ' + _('Some client lists are unavailable.') : '')));
		var grid = E('div', { 'class': 'sw-deco-nodes' });
		data.nodes.forEach(function(node, index) {
			var clients = lists[index], nodeStale = stale || node.online !== true || old(node.clients_updated_at, number(data.stale_after) ? data.stale_after : 180, now);
			var online = node.online === true ? _('Online') : node.online === false ? _('Offline') : _('Unknown');
			if (stale) online = node.online === true ? _('Last reported online') : node.online === false ? _('Last reported offline') : _('Unknown');
			var article = E('article', { 'class': 'sw-deco-node' }, [
				E('div', { 'class': 'sw-deco-heading' }, [E('h4', {}, text(node.name, text(node.model, _('Access point')))),
					E('span', { 'class': 'sw-status' + (stale || node.online !== true ? ' sw-down' : '') }, online)]),
				E('p', { 'class': 'sw-deco-model' }, text(node.model, _('Model unknown')) + (node.role === 'main' ? ' · ' + _('Main Deco') : '')),
				E('dl', { 'class': 'sw-deco-facts' }, [
					field(_('IP address'), text(node.ip, '—')),
					field(_('Clients'), clients === null ? _('Unavailable') : String(clients.length) + (nodeStale ? ' · ' + _('Last reported') : '')),
					field(_('Backhaul'), node.role === 'main' ? _('Main Deco') : Array.isArray(node.backhaul) && node.backhaul.length ? node.backhaul.map(band).join(' + ') : _('Unknown')),
					field(_('Firmware'), text(node.firmware, '—'))
				])
			]);
			var signals = node.backhaul_signal_dbm;
			if (signals && typeof signals === 'object') {
				var values = ['2.4GHz', '5GHz', '6GHz'].filter(function(b) { return Number.isFinite(signals[b]) && signals[b] <= 0 && signals[b] >= -150; })
					.map(function(b) { return band(b) + ': ' + signals[b] + ' dBm'; });
				if (values.length) article.appendChild(E('p', { 'class': 'sw-network-note' }, _('Backhaul signal') + ' · ' + values.join(' · ')));
			}
			if (clients !== null) {
				var attrs = { 'class': 'sw-disclosure' }, key = mac(node.mac);
				if (state[key]) attrs.open = '';
				var details = E('details', attrs, [E('summary', {}, _('Client details'))]);
				details.addEventListener('toggle', function() { if (details.isConnected) state[key] = details.open; });
				if (!clients.length) details.appendChild(E('p', {}, _('No clients in this snapshot.')));
				else {
					var body = E('tbody');
					clients.forEach(function(client) {
						body.appendChild(E('tr', {}, [
							E('th', { scope: 'row' }, [E('span', {}, text(client.name, _('Unnamed device'))), E('small', {}, mac(client.mac))]),
							E('td', {}, text(client.ip, '—')), E('td', {}, band(client.connection)),
							E('td', {}, rate(client.rx_bytes_per_second, nodeStale)), E('td', {}, rate(client.tx_bytes_per_second, nodeStale))
						]));
					});
					details.appendChild(E('div', { 'class': 'sw-deco-table-scroll', tabindex: '0', role: 'region', 'aria-label': _('Clients for %s').format(text(node.name, node.mac)) }, [
						E('table', { 'class': 'sw-deco-clients' }, [E('caption', {}, _('Reported client rates · Download / upload')),
							E('thead', {}, E('tr', {}, [_('Device'), _('IP address'), _('Connection'), _('Download'), _('Upload')].map(function(label) { return E('th', { scope: 'col' }, label); }))), body])
					]));
				}
				article.appendChild(details);
			}
			grid.appendChild(article);
		});
		panel.appendChild(grid);
		panel.appendChild(E('p', { 'class': 'sw-network-note' }, _('Deco-reported clients can include wired devices on the shared LAN. Backhaul signal describes the link between access points, not client Wi-Fi signal.')));
		return panel;
	}
});
