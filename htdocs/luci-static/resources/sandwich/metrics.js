'use strict';
'require baseclass';

// Pure counter processing, separate from DOM and RPC for regression testing.
return baseclass.extend({
	history: function(traffic, now) {
		if (!traffic || !Array.isArray(traffic.samples)) return [];
		var last = 0;
		return traffic.samples.filter(function(p) {
			if (!p || !Number.isFinite(p.time) || p.time <= last || p.time < now - 21600000 || p.time > now + 5000) return false;
			if (!['rx', 'tx'].every(function(f) { return p[f] === null || (Number.isFinite(p[f]) && p[f] >= 0); })) return false;
			last = p.time;
			return true;
		}).slice(-4321);
	},

	age: function(ms) {
		var minutes = Math.floor(ms / 60000);
		return minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm' : minutes > 0 ? minutes + 'm' : Math.floor(ms / 1000) + 's';
	},

	path: function(history, field, ceiling) {
		if (!history.length) return '';
		var first = history[0].time, span = Math.max(1, history[history.length - 1].time - first);
		var previous = null, parts = [];
		history.forEach(function(p) {
			if (p[field] === null) { previous = null; return; }
			var move = !previous || p.time - previous.time > 30000;
			parts.push((move ? 'M' : 'L') + (5 + (p.time - first) / span * 590).toFixed(1) + ',' +
				(115 - Math.max(0, Math.min(1, p[field] / ceiling)) * 105).toFixed(1));
			previous = p;
		});
		return parts.join(' ');
	},

	sample: function(previous, current) {
		if (!previous || !current || previous.key !== current.key) return null;
		var seconds = (current.time - previous.time) / 1000;
		if (seconds <= 0 || seconds > 30) return null;
		var rx = current.rx - previous.rx, tx = current.tx - previous.tx;
		if (![rx, tx].every(Number.isFinite) || rx < 0 || tx < 0) return null;
		return { rx: rx * 8 / seconds / 1e6, tx: tx * 8 / seconds / 1e6, time: current.time };
	},

	counter: function(networks, time) {
		var devices = new Map();
		(networks || []).forEach(function(net) {
			var dev = net.isUp() && net.getL3Device();
			if (dev) devices.set(dev.getName(), dev);
		});
		if (!devices.size) return null;
		var rx = 0, tx = 0;
		devices.forEach(function(dev) { rx += dev.getRXBytes(); tx += dev.getTXBytes(); });
		return { key: Array.from(devices.keys()).sort().join('|'), rx: rx, tx: tx, time: time };
	},

	points: function(history, field, ceiling) {
		if (!history.length) return '';
		var first = history[0].time, span = Math.max(1, history[history.length - 1].time - first);
		return history.map(function(point) {
			return (5 + (point.time - first) / span * 590).toFixed(1) + ',' +
				(115 - Math.max(0, Math.min(1, point[field] / ceiling)) * 105).toFixed(1);
		}).join(' ');
	}
});
