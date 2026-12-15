// SPDX-License-Identifier: GPL-3.0-only
'use strict';
import { readfile, writefile, rename } from 'fs';
import { connect } from 'ubus';
import * as uloop from 'uloop';
import { update, devices } from './traffic-model.uc';

const path = '/tmp/sandwich-traffic.json';
let state = {};
try { state = json(readfile(path)) || {}; } catch (e) {}

function collect() {
	let current = null, bus;
	try {
		bus = connect();
		let dump = bus.call('network.interface', 'dump', {});
		if (type(dump.interface) != 'array') die('Interface status unavailable');
		let names = devices(dump.interface);
		if (length(names)) {
			current = { key: join('|', names), rx: 0, tx: 0 };
			for (let name in names) {
				if (!match(name, /^[a-zA-Z0-9_.:@-]+$/)) die('Invalid device name');
				for (let field in ['rx', 'tx']) {
					let value = readfile('/sys/class/net/' + name + '/statistics/' + field + '_bytes');
					if (!value || !match(value, /^[0-9]+\n?$/)) die('Counter unavailable');
					current[field] += +value;
				}
			}
		}
	} catch (e) { current = null; }
	if (bus) bus.disconnect();
	const uptime = +split(readfile('/proc/uptime'), ' ')[0];
	state = update(state, current, time() * 1000, uptime);
	// Atomic replacement on tmpfs: readers see a complete snapshot, no flash writes.
	if (writefile(path + '.new', sprintf('%J', state)) != null)
		rename(path + '.new', path);
}
uloop.init();
collect();
let tick;
tick = uloop.timer(5000, function() { collect(); tick.set(5000); });
uloop.run();
