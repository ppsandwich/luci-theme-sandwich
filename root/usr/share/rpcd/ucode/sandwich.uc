// SPDX-License-Identifier: GPL-3.0-only
'use strict';
import { cursor } from 'uci';
import { readfile } from 'fs';
import * as rtnl from 'rtnl';

// Return only display fields, never DDNS credentials or Adblock configuration.
return {
	'luci.sandwich': {
		status: {
			call: function() {
				const config = cursor();
				let hosts = [];
				config.foreach('ddns', 'service', function(service) {
					const host = service.lookup_host || service.domain;
					if (service.enabled == '1' && type(host) == 'string' && length(host))
						push(hosts, host);
				});
				const enabled = config.get('adblock', 'global', 'adb_enabled') == '1';
				let runtime = {};
				if (enabled) {
					try { runtime = json(readfile('/var/run/adblock/adblock.runtime.json')) || {}; }
					catch (e) { runtime = {}; }
				}
				let ethernet = null;
				try {
					const learned = rtnl.request(rtnl.const.RTM_GETNEIGH, rtnl.const.NLM_F_DUMP, { family: 7 });
					if (type(learned) == 'array') {
						ethernet = [];
						for (let entry in learned) {
							if (entry.master && entry.lladdr && entry.dev && !(entry.state & 192) &&
							    match(entry.lladdr, /^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$/i))
								push(ethernet, { mac: entry.lladdr, port: entry.dev, bridge: entry.master });
						}
					}
				} catch (e) { ethernet = null; }
				let traffic = null;
				try {
					const stored = json(readfile('/tmp/sandwich-traffic.json'));
					if (type(stored.samples) == 'array')
						traffic = { samples: stored.samples, updated_at: stored.updated_at };
				} catch (e) {}
				let speedtest = null;
				try {
					const stored = json(readfile('/tmp/sandwich-speedtest.json'));
					if (type(stored.results) == 'array')
						speedtest = { results: stored.results, status: stored.status, server: stored.server, next_due: stored.next_due };
				} catch (e) {}
				return {
					speedtest: speedtest,
					traffic: traffic,
					ethernet: ethernet,
					ddns: { hostnames: hosts },
					adblock: {
						enabled: enabled,
						status: type(runtime.adblock_status) == 'string' ? runtime.adblock_status : null,
						blocked_domains: type(runtime.blocked_domains) == 'string' || type(runtime.blocked_domains) == 'int' ? runtime.blocked_domains : null
					}
				};
			}
		}
	}
};
