// Run with ucode on OpenWrt; no network or filesystem mutations.
import { update, devices } from '/usr/share/luci-theme-sandwich/traffic-model.uc';
function check(ok, message) { if (!ok) die(message + '\n'); }
let n = 100000000;
let c = { key: 'eth0', rx: 100, tx: 200 };
let s = update({}, c, n, 100);
check(s.samples[0].rx == null, 'first sample is a gap');
s = update(s, { key: 'eth0', rx: 6250100, tx: 3125200 }, n + 5000, 105);
check(s.samples[1].rx == 10 && s.samples[1].tx == 5, 'elapsed-time bit rates');
let reset = update(s, c, n + 10000, 110);
check(reset.samples[2].rx == null && length(reset.samples) == 3, 'counter reset preserves history with gap');
check(update(s, { key: 'eth1', rx: 99999999, tx: 99999999 }, n + 10000, 110).samples[2].rx == null, 'interface change gap');
check(update(s, null, n + 10000, 110).samples[2].rx == null, 'outage gap');
check(update(s, c, n + 40000, 140).samples[2].rx == null, 'delayed sampling gap');
check(length(update(s, c, n + 10000, 1).samples) == 1, 'reboot clears history');
check(length(update(s, c, n - 100000, 110).samples) == 1, 'clock jump clears history');
let rows = [];
for (let i = 0; i < 4399; i++) push(rows, { time: n + i * 5000, rx: 1, tx: 1 });
let many = update({ samples: rows }, { key: 'a', rx: 440000, tx: 220000 }, n + 4399 * 5000, 21995);
check(length(many.samples) == 4320, 'six hour retention');
check(many.samples[0].time > many.updated_at - 21600000, 'old samples removed');
let nets = [
 { up: true, l3_device: 'eth0', route: [{ target: '0.0.0.0', mask: 0 }] },
 { up: true, l3_device: 'eth0', route: [{ target: '::', mask: 0 }] },
 { up: false, l3_device: 'eth1', route: [{ target: '0.0.0.0', mask: 0 }] },
 { up: true, l3_device: 'br-lan', route: [{ target: '192.168.0.0', mask: 24 }] }
];
check(length(devices(nets)) == 1 && devices(nets)[0] == 'eth0', 'dual stack dedup and LAN exclusion');
print('PASS: WAN rates, gaps, reboot, clock correction, six-hour retention, interface selection\n');
