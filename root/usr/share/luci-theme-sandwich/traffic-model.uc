// SPDX-License-Identifier: GPL-3.0-only
// Pure history processing. Time is wall clock milliseconds; uptime is monotonic seconds.
export function update(state, current, now, uptime) {
	let previous = state.previous;
	let samples = type(state.samples) == 'array' ? state.samples : [];
	// Reboots and clock corrections must not produce spikes or future history.
	let drift = previous ? (now - previous.time) / 1000.0 - (uptime - previous.uptime) : 0;
	if (previous && (uptime < previous.uptime || drift > 30 || drift < -30)) {
		samples = [];
		previous = null;
	}
	let point = { time: now, rx: null, tx: null };
	if (previous && current && previous.key == current.key) {
		let elapsed = uptime - previous.uptime;
		let rx = current.rx - previous.rx, tx = current.tx - previous.tx;
		if (elapsed > 0 && elapsed <= 30 && rx >= 0 && tx >= 0) {
			point.rx = rx * 8.0 / elapsed / 1000000;
			point.tx = tx * 8.0 / elapsed / 1000000;
		}
	}
	samples = filter(samples, (p) => p.time > now - 21600000 && p.time < now);
	push(samples, point);
	if (length(samples) > 4321) samples = slice(samples, -4321);
	return {
		samples: samples, updated_at: now,
		previous: current ? { key: current.key, rx: current.rx, tx: current.tx, time: now, uptime: uptime } : null
	};
};

export function devices(interfaces) {
	let found = {};
	for (let net in interfaces) {
		if (!net.up || !net.l3_device) continue;
		for (let route in (net.route || [])) {
			if (route.mask == 0 && (route.target == '0.0.0.0' || route.target == '::') &&
			    (!route.table || route.table == 254)) found[net.l3_device] = true;
		}
	}
	return sort(keys(found));
};
