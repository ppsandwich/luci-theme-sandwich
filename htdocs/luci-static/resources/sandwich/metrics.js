'use strict';
'require baseclass';

// Pure counter processing, separate from DOM and RPC for regression testing.
return baseclass.extend({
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
