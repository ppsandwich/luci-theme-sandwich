const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const postcss = require('postcss');
const root = path.resolve(__dirname, '..');
const resources = path.join(root, 'htdocs/luci-static/resources');
String.prototype.format = function(...args) {
  let i = 0;
  return this.replace(/%[sdt]/g, token => token === '%t' ? `${args[i++]} seconds` : String(args[i++]));
};
function load(file, scope = {}) {
  const globals = { baseclass: { extend: object => object }, _: value => value, ...scope };
  return Function(...Object.keys(globals), fs.readFileSync(path.join(resources, file), 'utf8'))(...Object.values(globals));
}
const metrics = load('sandwich/metrics.js');
function dom(html = '') {
  const document = new JSDOM('<html data-theme="sandwich"><body>' + html + '</body></html>', { url: 'http://router.test/' }).window.document;
  function E(tag, attrs = {}, children = []) {
    if (Array.isArray(tag)) { const f = document.createDocumentFragment(); tag.forEach(n => f.append(n)); return f; }
    if (attrs.class === 'sw-branches') assert.ok(children.every(child => child != null), 'LuCI branch children must not contain null placeholders');
    const el = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => typeof v === 'function' ? el.addEventListener(k, v) : el.setAttribute(k, v));
    for (const child of Array.isArray(children) ? children : [children]) if (child != null) el.append(child);
    return el;
  }
  return { document, E };
}
function device(name, rx = 100, tx = 50) {
  return { getName: () => name, getRXBytes: () => rx, getTXBytes: () => tx,
    getType: () => 'ethernet', isBridgePort: () => true, getCarrier: () => true,
    getSpeed: () => 1000, getDuplex: () => 'full' };
}
function wan(dev, up = true) { return { isUp: () => up, getL3Device: () => dev, getName: () => 'wan' }; }
function overview(scope = {}) {
  const d = dom();
  const rpc = { declare: () => () => Promise.resolve({}) };
  const deco = load('sandwich/deco.js', { ...d, rpc });
  const include = load('view/status/include/05_sandwich.js', { ...d, metrics, deco, rpc, ...scope, network: { getNetworks: () => Promise.resolve([]), getWifiDevices: () => Promise.resolve([]), getHostHints: () => Promise.resolve(null), ...scope.network } });
  return { ...d, include };
}

test('counter rates use elapsed time and decimal megabits', () => {
  const p = { key: 'eth0', rx: 100, tx: 50, time: 1000 };
  assert.deepEqual(metrics.sample(p, { key: 'eth0', rx: 1250100, tx: 625050, time: 2000 }), { rx: 10, tx: 5, time: 2000 });
});
test('first samples, counter resets, device changes and stale intervals are gaps', () => {
  const p = { key: 'a', rx: 100, tx: 50, time: 1000 };
  for (const c of [null, { ...p, rx: 99, time: 2000 }, { ...p, tx: 49, time: 2000 }, { ...p, key: 'b', time: 2000 }, { ...p, time: 32000 }, { ...p, time: 1000 }, { ...p, rx: NaN, time: 2000 }]) assert.equal(metrics.sample(p, c), null);
  assert.equal(metrics.sample(null, p), null);
});
test('dual-stack WAN devices are counted once; distinct WANs aggregate', () => {
  const dev = device('eth0', 100, 50);
  assert.deepEqual(metrics.counter([wan(dev), wan(dev), wan(device('eth1', 200, 80)), wan(device('down'), false)], 10), { key: 'eth0|eth1', rx: 300, tx: 130, time: 10 });
  assert.equal(metrics.counter([], 10), null);
});
test('chart coordinates use actual sample timestamps and bounded scale', () => {
  assert.equal(metrics.points([{ time: 0, rx: 0 }, { time: 250, rx: 5 }, { time: 1000, rx: 10 }], 'rx', 10), '5.0,115.0 152.5,62.5 595.0,10.0');
});
test('overview is completely inert when another theme is active', async () => {
  const { include, document } = overview();
  document.documentElement.dataset.theme = 'bootstrap';
  assert.equal(await include.load(), null);
  assert.equal(include.render([]), null);
});
test('missing RPC data renders unavailable rather than invented values', () => {
  const { include } = overview();
  const result = include.render([null, null, null, null, null, null]);
  assert.match(result.textContent, /Unavailable/);
  assert.match(result.textContent, /InternetUnavailable/);
  assert.equal(result.querySelectorAll('.sw-stat dd')[0].textContent, '— Mbit/s');
});
test('topology escapes hostnames and counts unique wireless MACs', () => {
  const { include } = overview();
  const attack = '<img src=x onerror=alert(1)>';
  const result = include.render([{ hostname: attack }, { uptime: 100 }, [wan(device('wan'))], [], [device('lan1')], [[{ mac: 'AA:BB' }], [{ mac: 'aa:bb' }]]]);
  assert.equal(result.querySelectorAll('img').length, 0);
  assert.ok(result.textContent.includes(attack));
  assert.match(result.textContent, /1 associated MAC addresses/);
  assert.match(result.textContent, /Clients unknown/);
  assert.doesNotMatch(result.textContent, /Connected and ready|Internet online/);
});
test('disconnected WAN and partial station failure are explicit', () => {
  const { include } = overview();
  const result = include.render([{}, {}, [], [], [], [null]]);
  assert.match(result.textContent, /Not connected/);
  assert.match(result.textContent, /Wi-Fi clientsUnavailable/);
});
test('load failures are isolated and next poll recovers', async () => {
  let fail = true;
  const { include } = overview({ network: {
    getWANNetworks: () => fail ? Promise.reject(Error('denied')) : Promise.resolve([]),
    getWAN6Networks: () => Promise.resolve([]), getDevices: () => Promise.resolve([]),
    getWifiNetworks: () => Promise.resolve([])
  } });
  const data = await include.load(); assert.equal(data[2], null); assert.deepEqual(data[4], []);
  fail = false; assert.deepEqual((await include.load())[2], []);
});
test('upstream partial failure cannot create a false zero traffic sample', () => {
  const { include } = overview();
  include.previous = metrics.counter([wan(device('wan'))], Date.now() - 5000);
  include.render([{}, {}, [wan(device('wan', 300, 100))], null, [], []]);
  assert.equal(include.previous, null);
  assert.deepEqual(include.history, []);
});
test('station collection excludes client-mode radios and disabled APs', async () => {
  let calls = 0;
  const ap = mode => ({ getMode: () => mode, isDisabled: () => false, getAssocList: () => { calls++; return Promise.resolve([]); } });
  const { include } = overview({ network: {
    getWANNetworks: () => Promise.resolve([]), getWAN6Networks: () => Promise.resolve([]), getDevices: () => Promise.resolve([]),
    getWifiNetworks: () => Promise.resolve([ap('ap'), ap('sta'), { ...ap('ap'), isDisabled: () => true }])
  } });
  await include.load(); assert.equal(calls, 1);
});
test('navigation preserves installed apps, nested tabs and active state', () => {
  const d = dom('<nav id="sw-navigation"></nav><div id="tabmenu"></div><ul id="modemenu"></ul>');
  const getChildren = node => Object.entries(node.children || {}).map(([name, value]) => ({ name, ...value }));
  const menu = load('menu-sandwich.js', { ...d, ui: { menu: { getChildren } }, L: { env: { dispatchpath: ['admin', 'services', 'example', 'advanced'], requestpath: ['admin'] }, url: (...parts) => '/cgi-bin/luci/' + parts.join('/') } });
  menu.render({ children: { admin: { title: 'Administration', children: {
    status: { title: 'Status', children: { overview: { title: 'Overview' } } },
    services: { title: 'Services', children: { example: { title: 'Third-party app', children: { advanced: { title: 'Advanced' } } } } },
    logout: { title: 'Log out' }
  } } } });
  const active = d.document.querySelector('#sw-navigation [aria-current="page"]');
  assert.equal(active.textContent, 'Third-party app');
  assert.equal(active.getAttribute('href'), '/cgi-bin/luci/admin/services/example');
  assert.equal(d.document.querySelector('#tabmenu [aria-current="page"]').textContent, 'Advanced');
  assert.ok(d.document.querySelector('a[href="/cgi-bin/luci/admin/logout"]'));
});
test('appearance works when storage is blocked and follows system only in auto', () => {
  const d = dom('<button id="sw-appearance"><i></i></button>');
  let change;
  const media = { matches: true, addEventListener: (_, fn) => { change = fn; } };
  const menu = load('menu-sandwich.js', { ...d, ui: {}, localStorage: { getItem() { throw Error(); }, setItem() { throw Error(); } }, matchMedia: () => media });
  menu.setupAppearance();
  assert.equal(d.document.documentElement.dataset.darkmode, 'true');
  d.document.getElementById('sw-appearance').click();
  assert.equal(d.document.documentElement.dataset.darkmode, 'false');
  change(); assert.equal(d.document.documentElement.dataset.darkmode, 'false');
});
test('mobile menu supports Escape and outside dismissal', () => {
  const d = dom('<aside id="sw-sidebar"></aside><button id="sw-menu-toggle"></button><main></main>');
  const menu = load('menu-sandwich.js', { ...d, ui: {} }); menu.setupMobileMenu();
  const b = d.document.getElementById('sw-menu-toggle'); b.click();
  assert.equal(b.getAttribute('aria-expanded'), 'true');
  d.document.dispatchEvent(new d.document.defaultView.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(b.getAttribute('aria-expanded'), 'false');
  b.click(); d.document.querySelector('main').click();
  assert.equal(b.getAttribute('aria-expanded'), 'false');
});
test('CSS parses, every icon resolves locally, and production has no brand/logo', () => {
  for (const file of ['base.css', 'theme.css']) postcss.parse(fs.readFileSync(path.join(root, 'htdocs/luci-static/sandwich', file), 'utf8'));
  const css = fs.readFileSync(path.join(root, 'htdocs/luci-static/sandwich/theme.css'), 'utf8');
  for (const [, name] of css.matchAll(/url\("icons\/([^\"]+)"\)/g)) assert.ok(fs.existsSync(path.join(root, 'htdocs/luci-static/sandwich/icons', name)));
  const header = fs.readFileSync(path.join(root, 'ucode/template/themes/sandwich/header.ut'), 'utf8');
  assert.doesNotMatch(header, /class="brand"|logo\.svg|logo_48/);
  assert.match(header, /id="indicators"/); assert.match(header, /id="tabmenu"/);
  assert.match(header, /No password set/); assert.match(header, /initramfs/);
});
test('native status implementations are not overridden', () => {
  assert.deepEqual(fs.readdirSync(path.join(resources, 'view/status/include')), ['05_sandwich.js']);
  assert.equal(fs.existsSync(path.join(resources, 'view/status/index.js')), false);
});
test('visible navigation pages have distinct, bundled icons including LuCI route aliases', () => {
  const menu = load('menu-sandwich.js', { ui: {} });
  const pages = [
    ['overview','status','layout-dashboard'], ['routes','status','route'],
    ['nftables','status','shield-check'], ['logs','status','scroll-text'],
    ['processes','status','cpu'], ['realtime','status','chart-no-axes-combined'],
    ['system','system','server'], ['admin','system','key-round'],
    ['footstrap','system','paintbrush'], ['software','system','package'],
    ['startup','system','power'], ['crontab','system','calendar-clock'],
    ['attendedsysupgrade','system','cloud-download'], ['leds','system','lightbulb'],
    ['flash','system','archive'], ['argon-config','system','palette'],
    ['reboot','system','rotate-cw'], ['ddns','services','globe'],
    ['adblock','services','shield-ban'], ['network','network','ethernet-port'],
    ['dhcp','network','list-ordered'], ['dns','network','book-open'],
    ['diagnostics','network','stethoscope'], ['sqm','network','gauge']
  ];
  const css = fs.readFileSync(path.join(root, 'htdocs/luci-static/sandwich/theme.css'), 'utf8');
  for (const [name, parent, expected] of pages) {
    const actual = menu.iconFor(name, parent);
    assert.equal(actual, expected, `${parent}/${name}`);
    assert.ok(css.includes(`.sw-icon-${actual} {`));
    assert.ok(fs.existsSync(path.join(root, 'htdocs/luci-static/sandwich/icons', actual + '.svg')));
  }
  assert.equal(new Set(pages.map(p => p[2])).size, pages.length);
  assert.equal(menu.iconFor('iptables', 'status'), 'shield-check');
  assert.equal(menu.iconFor('routesj', 'status'), 'route');
  assert.equal(menu.iconFor('system'), 'settings');
  assert.equal(menu.iconFor('network'), 'network');
  assert.equal(menu.iconFor('vendor-config', 'system', 'Argon Config'), 'palette');
  assert.equal(menu.iconFor('unknown-extension', 'services'), 'puzzle');
});

function decoPanel(rpc = { declare: () => () => Promise.resolve({}) }) {
  const d = dom();
  return { ...d, deco: load('sandwich/deco.js', { ...d, rpc }) };
}
function decoSnapshot() {
  const now = Math.floor(Date.now() / 1000);
  return { schema_version: 1, state: 'ok', updated_at: now, nodes_updated_at: now,
    stale_after: 180, topology_stale_after: 900, nodes: [{
      mac: '02:00:00:00:00:01', name: 'Example office', model: 'XE75Pro', role: 'main',
      online: true, ip: '192.0.2.10', firmware: 'example', backhaul: [],
      clients_updated_at: now, clients: [{ mac: '02:00:00:00:01:01', name: 'Example laptop',
        ip: '192.0.2.20', connection: '5GHz', rx_bytes_per_second: 1250000, tx_bytes_per_second: 0 }]
    }] };
}
test('Deco RPC reads only the optional local status method and recovers after denial', async () => {
  let fail = true, declaration;
  const { deco } = decoPanel({ declare: opts => { declaration = opts; return () => fail ? Promise.reject(Error('denied')) : Promise.resolve(decoSnapshot()); } });
  assert.deepEqual(declaration, { object: 'deco', method: 'status', expect: { '': {} }, reject: true });
  assert.equal(await deco.load(), null);
  fail = false;
  assert.equal((await deco.load()).schema_version, 1);
});
test('Deco missing, disabled, unconfigured, malformed and incompatible states are explicit', () => {
  const { deco } = decoPanel();
  for (const value of [null, {}]) assert.match(deco.render(value).textContent, /Install and configure/);
  assert.match(deco.render({ schema_version: 2 }).textContent, /Update required/);
  for (const state of ['disabled', 'unconfigured']) assert.match(deco.render({ schema_version: 1, state }).textContent, /Enable and configure/);
  for (const nodes of [null, {}, [null], [{ mac: '__proto__' }]])
    assert.match(deco.render({ ...decoSnapshot(), nodes }).textContent, /invalid status snapshot/);
});
test('Deco renders actual fields and rates, including zero, without interpreting names as HTML', () => {
  const { deco } = decoPanel(), data = decoSnapshot(), attack = '<img src=x onerror=alert(1)>';
  data.nodes[0].name = attack; data.nodes[0].clients[0].name = attack;
  data.nodes[0].role = 'satellite'; data.nodes[0].backhaul = ['5GHz'];
  data.nodes[0].backhaul_signal_dbm = { '5GHz': -54, '2.4GHz': null };
  const panel = deco.render(data);
  assert.equal(panel.querySelectorAll('img').length, 0);
  assert.ok(panel.textContent.includes(attack));
  assert.match(panel.textContent, /Reporting/);
  assert.match(panel.textContent, /10\.00 Mbit\/s/);
  assert.match(panel.textContent, /0\.00 Mbit\/s/);
  assert.match(panel.textContent, /5 GHz: -54 dBm/);
  assert.equal(panel.querySelectorAll('tbody tr').length, 1);
});
test('Deco does not turn absent clients or rates into zero and deduplicates roaming clients', () => {
  const { deco } = decoPanel(), data = decoSnapshot();
  data.nodes[0].clients[0].rx_bytes_per_second = null;
  data.nodes.push({ ...data.nodes[0], mac: '02:00:00:00:00:02', clients: [...data.nodes[0].clients] });
  data.nodes.push({ ...data.nodes[0], mac: '02:00:00:00:00:03', clients: null });
  let panel = deco.render(data);
  assert.match(panel.textContent, /1 unique clients/);
  assert.match(panel.textContent, /Some client lists are unavailable/);
  assert.equal(panel.querySelector('tbody tr').lastChild.previousSibling.textContent, '—');
  data.nodes.forEach(n => { n.clients = null; });
  assert.match(deco.render(data).textContent, /Client counts unavailable/);
  data.nodes[0].clients = [];
  assert.match(deco.render(data).textContent, /No clients in this snapshot/);
});
test('Deco stale, partial, error and invalid timestamps suppress rates and retain the delayed-update notice', () => {
  const { deco } = decoPanel();
  for (const patch of [{ state: 'partial' }, { state: 'error' }, { updated_at: null },
    { updated_at: Date.now() / 1000 - 181 }, { nodes_updated_at: Date.now() / 1000 - 901 },
    { updated_at: Date.now() / 1000 + 120 }]) {
    const panel = deco.render({ ...decoSnapshot(), ...patch });
    assert.match(panel.textContent, /Online/);
    assert.doesNotMatch(panel.textContent, /10\.00 Mbit\/s/);
    assert.match(panel.textContent, /rates are hidden/);
  }
  const data = decoSnapshot(); data.nodes[0].clients_updated_at = null;
  assert.doesNotMatch(deco.render(data).textContent, /10\.00 Mbit\/s/);
});
test('Deco unknown fields and invalid client lists stay unavailable', () => {
  const { deco } = decoPanel(), data = decoSnapshot();
  data.nodes[0].online = null; data.nodes[0].clients[0].connection = '__proto__';
  data.nodes[0].clients[0].rx_bytes_per_second = '1250000';
  data.nodes[0].clients[0].tx_bytes_per_second = -1;
  const panel = deco.render(data);
  assert.match(panel.textContent, /Unknown/);
  assert.doesNotMatch(panel.textContent, /\[object Object\]|Mbit\/s/);
  data.nodes[0].clients = [null];
  assert.match(deco.render(data).textContent, /Client counts unavailable/);
});
test('Deco disclosure state survives overview DOM replacement', async () => {
  const { document, deco } = decoPanel(), data = decoSnapshot(), state = {};
  const panel = deco.render(data, state); document.body.append(panel);
  const details = panel.querySelector('details'); details.open = true;
  details.dispatchEvent(new document.defaultView.Event('toggle'));
  assert.equal(deco.render(data, state).querySelector('details').open, true);
});
test('Deco failure does not break native overview loading or rendering', async () => {
  const { include } = overview({ deco: { load: () => Promise.resolve(null), renderTopology: () => dom().E('p', {}, 'Mesh unavailable'), render: () => dom().E('p', {}, 'Deco unavailable') }, network: {
    getWANNetworks: () => Promise.resolve([]), getWAN6Networks: () => Promise.resolve([]),
    getDevices: () => Promise.resolve([]), getWifiNetworks: () => Promise.resolve([])
  } });
  const result = include.render(await include.load());
  assert.match(result.textContent, /Deco unavailable/);
  assert.match(result.textContent, /Not connected/);
});
test('Deco dashboard ACL allows only cached status reads', () => {
  const acl = JSON.parse(fs.readFileSync(path.join(root, 'root/usr/share/rpcd/acl.d/luci-theme-sandwich-deco.json')));
  assert.deepEqual(acl['luci-theme-sandwich-deco'].read, { ubus: { deco: ['status'] } });
  assert.equal(acl['luci-theme-sandwich-deco'].write, undefined);
});

test('main topology includes Deco APs and clients using the existing snapshot', () => {
  const { include } = overview();
  const snapshot = decoSnapshot();
  const result = include.render([{}, {}, [], [], [], [[]], snapshot]);
  const topology = result.querySelector('.sw-topology');
  assert.equal(topology.querySelectorAll('.sw-mesh-topology .sw-mesh-ap').length, 1);
  assert.equal(topology.querySelectorAll('.sw-mesh-clients li').length, 1);
  assert.match(topology.textContent, /Example office/);
  assert.match(topology.textContent, /Example laptop/);
  assert.match(topology.textContent, /5 GHz/);
  assert.equal(topology.querySelector('details').open, false);
  assert.doesNotMatch(topology.textContent, /Lines show reported associations/);
  assert.match(topology.textContent, /0 associated MAC addresses/);
});
test('mesh topology escapes names, retains roaming reports and labels stale associations', () => {
  const { deco } = decoPanel(), data = decoSnapshot(), attack = '<img src=x onerror=alert(1)>';
  data.nodes[0].name = attack;
  data.nodes[0].clients[0].name = attack;
  data.nodes.push({ ...data.nodes[0], mac: '02:00:00:00:00:02', online: false });
  data.state = 'partial';
  const result = deco.renderTopology(data);
  assert.equal(result.querySelectorAll('img').length, 0);
  assert.equal(result.querySelectorAll('.sw-mesh-clients li').length, 2);
  assert.match(result.textContent, /Online/);
  assert.match(result.textContent, /Offline/);
  assert.doesNotMatch(result.textContent, /last reported/i);
  assert.doesNotMatch(result.textContent, /Mbit\/s/);
});
test('mesh topology distinguishes unknown, empty and unavailable data', () => {
  const { deco } = decoPanel(), data = decoSnapshot();
  data.nodes[0].clients = null;
  assert.match(deco.renderTopology(data).textContent, /Clients unknown/);
  data.nodes[0].clients = [];
  assert.match(deco.renderTopology(data).textContent, /No clients reported/);
  for (const invalid of [null, {}, {schema_version: 2}, {...data, nodes: [null]}])
    assert.match(deco.renderTopology(invalid).textContent, /Mesh data unavailable/);
  assert.match(deco.renderTopology({state:'disabled'}).textContent, /Monitoring disabled/);
});
test('mesh topology remembers expanded and collapsed lists across overview polling', () => {
  const { include, document } = overview();
  const data = [{}, {}, [], [], [], [], decoSnapshot()];
  const first = include.render(data); document.body.append(first);
  const details = first.querySelector('.sw-mesh-ap');
  assert.equal(details.open, false);
  details.open = true;
  details.dispatchEvent(new document.defaultView.Event('toggle'));
  assert.equal(include.render(data).querySelector('.sw-mesh-ap').open, true);
  details.open = false;
  details.dispatchEvent(new document.defaultView.Event('toggle'));
  assert.equal(include.render(data).querySelector('.sw-mesh-ap').open, false);
});

test('upstream topology displays live IPv4 details and all DNS servers safely', () => {
  const { include } = overview();
  const dev = { ...device('eth0'), getI18n: () => 'Ethernet Adapter: "eth0"', getMAC: () => '02:00:00:00:00:01' };
  const net = { ...wan(dev), getI18n: () => 'DHCP client', getIPAddrs: () => ['192.0.2.20/24'],
    getGatewayAddr: () => '192.0.2.1', getDNSAddrs: () => ['192.0.2.53', '192.0.2.54'], getExpiry: () => 0, getUptime: () => 123 };
  const panel = include.render([{}, {}, [net, net], [], [], []]).querySelector('.sw-node-upstream');
  assert.equal(panel.querySelectorAll('.sw-upstream-interface').length, 1);
  for (const detail of ['DHCP client', '192.0.2.20/24', '192.0.2.1', '192.0.2.53', '192.0.2.54', '0 seconds', '123 seconds', 'Ethernet Adapter: "eth0"', '02:00:00:00:00:01'])
    assert.ok(panel.textContent.includes(detail), detail);
  net.getI18n = () => '<img src=x onerror=alert(1)>';
  assert.equal(include.render([{}, {}, [net], [], [], []]).querySelectorAll('img').length, 0);
});
test('upstream topology separates IPv6 data and preserves unknown values', () => {
  const { include } = overview();
  const net = { ...wan(null), getIP6Addrs: () => ['2001:db8::2/64'], getGateway6Addr: () => 'fe80::1',
    getDNS6Addrs: () => ['2001:db8::53'], getIP6Prefixes: () => ['2001:db8:1::/56'], getExpiry: () => -1 };
  const panel = include.render([{}, {}, [], [net], [], []]).querySelector('.sw-node-upstream');
  for (const detail of ['IPv6', '2001:db8::2/64', 'fe80::1', '2001:db8::53', '2001:db8:1::/56']) assert.ok(panel.textContent.includes(detail));
  assert.match(panel.textContent, /Expires:—/);
  assert.match(panel.textContent, /Connected:—/);
  assert.match(panel.textContent, /MAC address:—/);
  assert.equal(include.render([{}, {}, null, null, [], []]).querySelectorAll('.sw-upstream-interface').length, 0);
});

test('router node deduplicates reported clients and dual-stack WAN totals, and shows LAN subnet and ports', () => {
  const { include } = overview(), snapshot = decoSnapshot();
  const wanDev = device('eth0', 1073741824, 2097152), uplink = wan(wanDev);
  const lan = { getName: () => 'lan', isUp: () => true, getDevice: () => ({getType: () => 'bridge'}), getIPAddrs: () => ['192.0.2.129/25'] };
  snapshot.nodes.push({...snapshot.nodes[0], mac:'02:00:00:00:00:02'});
  const result = include.render([{}, {}, [uplink], [uplink], [wanDev, {...device('eth1'), getCarrier: () => false}],
    [[{mac:'02-00-00-00-01-01'}, {mac:'02:00:00:00:01:02'}]], snapshot, [lan]]).querySelector('.sw-node-router');
  for (const expected of ['Total clients:2', '192.0.2.128/25', 'eth01000 Mbit/s', 'eth1No link', 'Downloaded:1.00 GiB', 'Uploaded:2.00 MiB'])
    assert.ok(result.textContent.includes(expected), expected);
});
test('router node labels stale clients and missing sources rather than inventing totals', () => {
  const { include } = overview(), snapshot = decoSnapshot();
  snapshot.state = 'partial';
  let result = include.render([{}, {}, null, null, null, null, snapshot, null]).querySelector('.sw-node-router');
  assert.match(result.textContent, /Total clients:1/);
  assert.match(result.textContent, /Downloaded:—/);
  assert.match(result.textContent, /LAN subnet:—/);
  assert.match(result.textContent, /Port status:Unavailable/);
  snapshot.nodes[0].clients = null;
  result = include.render([{}, {}, [], [], [], [null], snapshot]).querySelector('.sw-node-router');
  assert.match(result.textContent, /Total clients:Unavailable/);
});
test('router totals preserve zero counters and do not include upstream addresses as LAN subnets', () => {
  const { include } = overview(), uplink = {...wan(device('eth0', 0, 0)), getIPAddrs: () => ['192.0.2.20/24']};
  const result = include.render([{}, {}, [uplink], [], [], [], {state:'disabled'}, [uplink]]).querySelector('.sw-node-router');
  assert.match(result.textContent, /Total clients:0/);
  assert.match(result.textContent, /Downloaded:0 B/);
  assert.match(result.textContent, /Uploaded:0 B/);
  assert.match(result.textContent, /LAN subnet:—/);
});

test('router Wi-Fi branch follows radio state and preserves unknown status', async () => {
  for (const [radios, visible] of [[[], false], [[false, false], false], [[false, true], true], [[null], true], [null, true]]) {
    const { include } = overview({ network: {
      getWANNetworks: () => Promise.resolve([]), getWAN6Networks: () => Promise.resolve([]),
      getDevices: () => Promise.resolve([]), getWifiNetworks: () => Promise.resolve([]),
      getWifiDevices: () => radios === null ? Promise.reject(Error('unavailable')) : Promise.resolve(radios.map(up => ({
        isDisabled: () => false, ubus: () => up
      })))
    } });
    const result = include.render(await include.load());
    assert.equal(result.textContent.includes('Router Wi-Fi clients'), visible);
    assert.ok(result.textContent.includes('Bridged Ethernet'));
    assert.doesNotMatch(result.querySelector('.sw-branches').textContent, /null/);
  }
  const { include } = overview({ network: {
    getWANNetworks: () => Promise.resolve([]), getWAN6Networks: () => Promise.resolve([]),
    getDevices: () => Promise.resolve([]), getWifiNetworks: () => Promise.resolve([]),
    getWifiDevices: () => Promise.resolve([{ isDisabled: () => true, ubus: () => null }])
  } });
  assert.equal(include.render(await include.load()).textContent.includes('Router Wi-Fi clients'), false);
});

test('connector spine ends at header centres and updates after disclosure layout changes', () => {
  const observers = [];
  class ResizeObserver {
    constructor(callback) { this.callback = callback; this.targets = []; observers.push(this); }
    observe(target) { this.targets.push(target); }
    disconnect() { this.disconnected = true; }
  }
  const { include, document } = overview({ ResizeObserver });
  const data = [{}, {}, [], [], [], [], decoSnapshot(), [], [false]];
  const result = include.render(data);
  document.body.append(result);
  const branches = result.querySelector('.sw-branches');
  const anchors = branches.querySelectorAll(':scope > .sw-node, .sw-mesh-ap > summary');
  branches.getBoundingClientRect = () => ({ top: 100, height: 600 });
  anchors[0].getBoundingClientRect = () => ({ top: 100, height: 80 });
  anchors[1].getBoundingClientRect = () => ({ top: 200, height: 60 });
  observers[0].callback();
  assert.equal(branches.style.getPropertyValue('--sw-connector-top'), '40px');
  assert.equal(branches.style.getPropertyValue('--sw-connector-height'), '90px');
  // A larger last client list must not extend the spine below its header.
  branches.getBoundingClientRect = () => ({ top: 100, height: 900 });
  observers[0].callback();
  assert.equal(branches.style.getPropertyValue('--sw-connector-height'), '90px');
  anchors[1].getBoundingClientRect = () => ({ top: 300, height: 100 });
  observers[0].callback();
  assert.equal(branches.style.getPropertyValue('--sw-connector-height'), '210px');
  include.render(data);
  assert.equal(observers[0].disconnected, true);
});

test('Adblock stays outside the connector endpoints at every UI scale', () => {
  for (const scale of [0.75, 1, 1.1, 1.5]) {
    let observer;
    class ResizeObserver {
      constructor(callback) { this.callback = callback; this.targets = []; observer = this; }
      observe(target) { this.targets.push(target); }
      disconnect() {}
    }
    const { include, document } = overview({ ResizeObserver });
    const result = include.render([{}, {}, [], [], [], [], decoSnapshot(), [], [false],
      { adblock: { enabled: true, status: 'enabled' } }]);
    document.body.append(result);
    const branches = result.querySelector('.sw-branches');
    const anchors = branches.querySelectorAll(':scope > .sw-node, .sw-mesh-ap > summary');
    Object.defineProperty(branches, 'offsetHeight', { get: () => 400 });
    branches.getBoundingClientRect = () => ({ top: 100, height: 400 * scale });
    anchors[0].getBoundingClientRect = () => ({ top: 100 + 100 * scale, height: 80 * scale });
    anchors[1].getBoundingClientRect = () => ({ top: 100 + 220 * scale, height: 60 * scale });
    observer.callback();
    assert.ok(Math.abs(parseFloat(branches.style.getPropertyValue('--sw-connector-top')) - (140)) < 0.001);
    assert.ok(Math.abs(parseFloat(branches.style.getPropertyValue('--sw-connector-height')) - (110)) < 0.001);
    assert.ok(Math.abs(parseFloat(branches.previousElementSibling.style.top) - (-5)) < 0.001);
    assert.ok(observer.targets.includes(branches.querySelector('.sw-adblock')));
    // An Adblock height change moves all headers, but is never a line endpoint.
    anchors[0].getBoundingClientRect = () => ({ top: 100 + 180 * scale, height: 80 * scale });
    anchors[1].getBoundingClientRect = () => ({ top: 100 + 300 * scale, height: 60 * scale });
    observer.callback();
    assert.ok(Math.abs(parseFloat(branches.style.getPropertyValue('--sw-connector-top')) - (220)) < 0.001);
    assert.ok(Math.abs(parseFloat(branches.style.getPropertyValue('--sw-connector-height')) - (110)) < 0.001);
    assert.ok(Math.abs(parseFloat(branches.previousElementSibling.style.top) - (75)) < 0.001);
  }
});

test('overview omits the upstream badge and router explanatory note', () => {
  const { include } = overview();
  const result = include.render([{}, {}, [wan(device('wan'))], [], [], [], decoSnapshot(), [], [false]]);
  assert.equal(result.querySelector('.sw-overview > .sw-health'), null);
  assert.doesNotMatch(result.textContent, /Clients: unique reported MACs|last reported/i);
});

test('Internet distinguishes absent carrier, no route, active route and unknown status', () => {
  const { include } = overview();
  for (const [carrier, kind, label] of [[false, 'ethernet', 'Cable disconnected'], [true, 'ethernet', 'Not connected'], [null, 'ethernet', 'Not connected'], [false, 'wifi', 'Not connected']]) {
    const dev = { ...device('eth0'), getCarrier: () => carrier, getType: () => kind };
    const configured = { ...wan(dev, false), getDevice: () => dev };
    const result = include.render([{}, {}, [], [], [], [], null, [configured]]);
    const internet = result.querySelector('.sw-node-upstream');
    assert.match(internet.textContent, new RegExp('Internet' + label));
    assert.ok(internet.classList.contains('sw-internet-down'));
  }
  const active = include.render([{}, {}, [wan(device('eth0'))], [], [], [], null, []]);
  assert.equal(active.querySelectorAll('.sw-internet-down').length, 0);
  const unknown = include.render([{}, {}, null, null, [], [], null, []]);
  assert.equal(unknown.querySelectorAll('.sw-internet-down').length, 0);
  assert.match(unknown.querySelector('.sw-node-upstream').textContent, /Unavailable/);
});

test('optional service cards show enabled hostnames and Adblock status safely in their columns', () => {
  const { include } = overview();
  const render = optional => include.render([{}, {}, [], [], [device('lan1')], [], null, [], [false], optional]);
  for (const optional of [null, {}, { ddns: {hostnames: []}, adblock: {enabled: false} }])
    assert.equal(render(optional).querySelectorAll('.sw-service-card').length, 0);
  const attack = '<img src=x onerror=alert(1)>';
  const result = render({ ddns: {hostnames: ['router.example.net', 'router.example.net', attack]}, adblock: {enabled: true, status: 'enabled', blocked_domains: '334 270'} });
  const ddns = result.querySelector('.sw-internet-column > .sw-ddns');
  assert.equal(ddns.querySelectorAll('li').length, 2);
  assert.ok(ddns.textContent.includes(attack));
  assert.equal(result.querySelectorAll('img').length, 0);
  assert.equal(result.querySelector('.sw-branches').firstElementChild.className, 'sw-service-card sw-adblock');
  assert.match(result.querySelector('.sw-adblock').textContent, /Active334,270 domains blocked/);
  assert.equal(result.querySelector('.sw-ethernet-clients .sw-mesh-count').textContent, 'Clients unknown');
  assert.doesNotMatch(result.querySelector('.sw-node-router').textContent, /Reported|Partial data|full|half/);
  assert.match(render({adblock:{enabled:true}}).querySelector('.sw-adblock').textContent, /Status unavailable/);
  assert.match(render({adblock:{enabled:true,status:'paused',blocked_domains:0}}).querySelector('.sw-adblock').textContent, /Paused0 domains blocked/);
});

test('optional service RPC failure leaves the main overview working', async () => {
  const { include } = overview({rpc: {declare: ({object}) => () => object === 'luci.sandwich' ? Promise.reject(Error('denied')) : Promise.resolve({})}, network: {
    getWANNetworks: () => Promise.resolve([]), getWAN6Networks: () => Promise.resolve([]), getDevices: () => Promise.resolve([]), getWifiNetworks: () => Promise.resolve([])
  }});
  const data = await include.load();
  assert.equal(data[9], null);
  assert.match(include.render(data).textContent, /InternetNot connected/);
});

test('service RPC exposes only enabled hostnames and public Adblock display fields', () => {
  const source = fs.readFileSync(path.join(root, 'root/usr/share/rpcd/ucode/sandwich.uc'), 'utf8').replace(/^import .*;$/gm, '');
  const entries = [{enabled:'1',lookup_host:'router.example.net',password:'secret'}, {enabled:'0',lookup_host:'disabled.example.net'}, {enabled:'1',domain:'fallback.example.net',username:'private'}];
  const config = { foreach: (name, type, fn) => entries.forEach(fn), get: () => '1' };
  const make = runtime => Function('cursor','readfile','type','length','push','json','rtnl', source)(() => config, () => runtime,
    v => Number.isInteger(v) ? 'int' : typeof v, v => v.length, (a,v) => a.push(v), JSON.parse, {const:{},request:()=>null})['luci.sandwich'].status.call();
  const result = make('{"adblock_status":"enabled","blocked_domains":"42","private":"secret"}');
  assert.deepEqual(result, {speedtest:null,traffic:null,ethernet:null,ddns:{hostnames:['router.example.net','fallback.example.net']},adblock:{enabled:true,status:'enabled',blocked_domains:'42'}});
  assert.equal(make('invalid').adblock.status, null);
  const acl = JSON.parse(fs.readFileSync(path.join(root, 'root/usr/share/rpcd/acl.d/luci-theme-sandwich-status.json')));
  assert.deepEqual(acl['luci-theme-sandwich-status'].read, {ubus:{'luci.sandwich':['status']}});
  assert.equal(acl['luci-theme-sandwich-status'].write, undefined);
});

test('Ethernet disclosure deduplicates learned clients, filters non-Ethernet ports and persists expansion', () => {
  const { include, document } = overview();
  const records = [
    {mac:'02:00:00:00:00:01',port:'lan1'}, {mac:'02:00:00:00:00:01',port:'lan2'},
    {mac:'02:00:00:00:00:02',port:'wlan0'}, {mac:'02:00:00:00:00:03',port:'wan'},
    {mac:'invalid',port:'lan1'}, {mac:'02:00:00:00:00:04',port:'lan1'}
  ];
  const hints = {getHostnameByMACAddr: mac => mac.endsWith('01') ? '<b>Printer</b>' : null,
    getIPAddrByMACAddr: () => '192.0.2.10', getIP6AddrByMACAddr: () => null};
  const data = [{}, {}, [], [], [device('lan1'),device('lan2'),{...device('wan'),isBridgePort:()=>false}], [], null, [], [false], {ethernet:records}, hints];
  let result = include.render(data); document.body.append(result);
  let card = result.querySelector('.sw-ethernet-clients');
  assert.equal(card.open, false);
  assert.equal(card.querySelector('.sw-mesh-count').textContent, '2 clients');
  assert.equal(card.querySelectorAll('.sw-mesh-clients li').length, 2);
  assert.ok(card.textContent.includes('<b>Printer</b>'));
  assert.equal(card.querySelectorAll('b').length, 0);
  assert.match(card.textContent, /192.0.2.10/);
  assert.match(card.textContent, /lan1, lan2/);
  card.open = true; card.dispatchEvent(new document.defaultView.Event('toggle'));
  result.remove(); result=include.render(data); document.body.append(result);
  card=result.querySelector('.sw-ethernet-clients'); assert.equal(card.open,true);
  card.open=false;card.dispatchEvent(new document.defaultView.Event('toggle'));
  assert.equal(include.render(data).querySelector('.sw-ethernet-clients').open,false);
  data[9]={ethernet:[]};
  card=include.render(data).querySelector('.sw-ethernet-clients');
  assert.match(card.textContent,/0 clients/);assert.match(card.textContent,/No clients learned/);
  data[9]={ethernet:null};
  card=include.render(data).querySelector('.sw-ethernet-clients');
  assert.match(card.textContent,/Clients unknown/);assert.match(card.textContent,/Client list unavailable/);
});

test('Ethernet excludes all Deco client MACs from both rows and count, including cached associations', () => {
  const { include } = overview();
  const records = [1,2,3].map(n => ({mac:`02:00:00:00:00:0${n}`,port:'lan1'}));
  const render = snapshot => include.render([{}, {}, [], [], [device('lan1')], [], snapshot, [], [false], {ethernet:records}]).querySelector('.sw-ethernet-clients');
  for (const state of ['ok','partial','error']) {
    const snapshot = {schema_version:1,state,updated_at:1,nodes:[
      {mac:'02:00:00:00:00:03',role:'main',clients:[{mac:'02-00-00-00-00-01'},{mac:'02:00:00:00:00:02'}]},
      {mac:'02:00:00:00:00:04',clients:[{mac:'02:00:00:00:00:01'},null,{mac:'invalid'}]},
      {mac:'02:00:00:00:00:05',clients:null}
    ]};
    const card=render(snapshot);
    assert.equal(card.querySelector('.sw-mesh-count').textContent,'1 client');
    assert.equal(card.querySelectorAll('li').length,1);
    assert.match(card.querySelector('li').textContent,/02:00:00:00:00:03/);
    assert.doesNotMatch(card.textContent,/02:00:00:00:00:01|02:00:00:00:00:02/);
  }
  assert.equal(render(null).querySelectorAll('li').length,3);
  const all={schema_version:1,state:'ok',nodes:[{mac:'02:00:00:00:00:04',clients:records}]};
  assert.equal(render(all).querySelector('.sw-mesh-count').textContent,'0 clients');
  assert.equal(render(all).querySelectorAll('li').length,0);
});

test('Ethernet keeps the main Deco but requires current wired backhaul confirmation for satellites', () => {
  const { include } = overview(), now=Date.now()/1000;
  const records=[1,2,3,4].map(n=>({mac:`02:00:00:00:00:0${n}`,port:'lan1'}));
  const snapshot={schema_version:1,state:'ok',updated_at:now,nodes_updated_at:now,nodes:[
    {mac:records[0].mac,role:'main',online:true,backhaul:[],clients:[]},
    {mac:records[1].mac,role:'satellite',online:true,backhaul:['5GHz'],clients:[]},
    {mac:records[2].mac,role:'satellite',online:true,backhaul:['wired'],clients:null},
    {mac:records[3].mac,role:'satellite',online:true,clients:[]}
  ]};
  const render=()=>include.render([{}, {}, [], [], [device('lan1')], [], snapshot, [], [false], {ethernet:records}]).querySelector('.sw-ethernet-clients');
  let card=render();
  assert.equal(card.querySelector('.sw-mesh-count').textContent,'2 clients');
  assert.match(card.textContent,/02:00:00:00:00:01/);
  assert.match(card.textContent,/02:00:00:00:00:03/);
  assert.doesNotMatch(card.textContent,/02:00:00:00:00:02|02:00:00:00:00:04/);
  for(const patch of [{state:'partial'},{nodes_updated_at:now-901},{updated_at:now-181}]) {
    const original={...snapshot};Object.assign(snapshot,patch);
    assert.equal(render().querySelector('.sw-mesh-count').textContent,'1 client');
    Object.assign(snapshot,original);
  }
  snapshot.nodes[2].online=false;
  assert.equal(render().querySelector('.sw-mesh-count').textContent,'1 client');
});

test('detailed Deco panel starts collapsed and remembers its own disclosure state', () => {
  const { document, deco } = decoPanel(), state = {}, data = decoSnapshot();
  let panel=deco.render(data,state);document.body.append(panel);
  assert.equal(panel.tagName,'DETAILS');assert.equal(panel.open,false);
  assert.equal(panel.firstElementChild.tagName,'SUMMARY');
  assert.doesNotMatch(panel.textContent,/Deco-reported clients can include wired devices/);
  panel.open=true;panel.dispatchEvent(new document.defaultView.Event('toggle'));
  panel.remove();panel=deco.render(data,state);document.body.append(panel);
  assert.equal(panel.open,true);
  panel.open=false;panel.dispatchEvent(new document.defaultView.Event('toggle'));
  assert.equal(deco.render(data,state).open,false);
  const {include}=overview();
  const result=include.render([{}, {}, [], [], [], [], data, [], [false]]);
  assert.doesNotMatch(result.textContent,/Internet status reflects routing|Ethernet clients are learned bridge addresses/);
});

test('navigation respects configured defaults and keeps the current group open', () => {
  const d=dom('<nav id="sw-navigation"></nav>');
  d.document.documentElement.dataset.navExpanded='network';
  const children=node=>Object.entries(node.children||{}).map(([name,value])=>({name,...value}));
  const menu=load('menu-sandwich.js',{...d,ui:{menu:{getChildren:children}},L:{env:{dispatchpath:['admin','system','sandwich'],requestpath:['admin']},url:(...p)=>'/'+p.join('/')}});
  menu.render({children:{admin:{children:{status:{title:'Status',children:{overview:{title:'Overview'}}},system:{title:'System',children:{sandwich:{title:'Sandwich Config'}}},network:{title:'Network',children:{network:{title:'Interfaces'}}},services:{title:'Services',children:{ddns:{title:'Dynamic DNS'}}}}}}});
  assert.deepEqual(Array.from(d.document.querySelectorAll('details'),el=>el.open),[false,true,true,false]);
  assert.match(d.document.querySelector('a[aria-current]').textContent,/Sandwich Config/);
  assert.equal(menu.iconFor('sandwich','system'),'palette');
});

test('config offers eight palettes, three icon libraries, validated scale and installed nav groups', async () => {
  const fields={};let saved=0,applied=0,reloaded=0;
  class Map {
    section(){return {option(type,name){return fields[name]={choices:[],value(key,label){this.choices.push([key,label]);}};}};}
    render(){return Promise.resolve('form');}
    save(){saved++;return Promise.resolve();}
  }
  const config=load('view/sandwich/config.js',{view:{extend:x=>x},form:{Map},uci:{},ui:{menu:{getChildren:n=>Object.entries(n.children||{}).map(([name,value])=>({name,...value}))},changes:{apply:checked=>{assert.equal(checked,true);applied++;}}},window:{location:{reload:()=>reloaded++}}});
  await config.render([{}, {children:{admin:{children:{system:{title:'Settings',children:{sandwich:{}}},services:{title:'Services',children:{ddns:{}}},logout:{title:'Logout'}}}}}]);
  assert.equal(fields.palette.choices.length,8);
  assert.deepEqual(fields.icons.choices.map(x=>x[0]),['lucide','tabler','heroicons']);
  for(const value of ['75','100','150']) assert.equal(fields.scale.validate('',value),true);
  for(const value of ['0','74','151','100.5','<script>']) assert.notEqual(fields.scale.validate('',value),true);
  assert.deepEqual(fields.expanded.choices.map(x=>x[0]),['system','services']);
  await config.handleSaveApply();assert.deepEqual([saved,applied,reloaded],[1,1,0]);
});

test('every icon library is bundled and every palette supports light and dark', () => {
  const css=fs.readFileSync(path.join(root,'htdocs/luci-static/sandwich/preferences.css'),'utf8');postcss.parse(css);
  const base=path.join(root,'htdocs/luci-static/sandwich');
  for(const file of fs.readdirSync(path.join(base,'icons')).filter(f=>f.endsWith('.svg'))) {
    for(const lib of ['tabler','heroicons']) {
      const svg=fs.readFileSync(path.join(base,'icons-'+lib,file),'utf8');
      assert.match(svg,/<svg/);assert.doesNotMatch(svg,/<script|https?:\/\/(?!www.w3.org)/);
    }
  }
  for(const name of ['eucalyptus','ocean','clay','ochre','plum','rose','slate','graphite']) {
    assert.ok(css.includes(`[data-palette="${name}"]:not([data-darkmode="true"])`));
    assert.ok(css.includes(`[data-palette="${name}"][data-darkmode="true"]`));
  }
  const menu=JSON.parse(fs.readFileSync(path.join(root,'root/usr/share/luci/menu.d/luci-theme-sandwich.json')));
  assert.equal(menu['admin/system/sandwich'].action.path,'sandwich/config');
});


test('persisted WAN history draws on the first dashboard render and preserves gaps', () => {
  const now = Date.now();
  const samples = [{time:now-15000,rx:10,tx:2},{time:now-10000,rx:null,tx:null},{time:now-5000,rx:20,tx:3},{time:now,rx:30,tx:4}];
  const { include } = overview();
  const result = include.render([{}, {}, [], [], [], [], null, [], [false], {traffic:{samples,updated_at:now}}]);
  assert.deepEqual(include.history, samples);
  assert.equal(result.querySelectorAll('.sw-chart svg path[d^="M"]').length, 5);
  assert.equal((metrics.path(samples, 'rx', 30).match(/M/g) || []).length, 2);
  assert.doesNotMatch(result.textContent, /Waiting for WAN/);
  assert.match(result.querySelector('.sw-stats').textContent, /Download30\.0 Mbit/ );
});

test('WAN history rejects expired, invalid and unordered samples', () => {
  const now = Date.now();
  assert.deepEqual(metrics.history({samples:[
    {time:now-21600001,rx:1,tx:1}, {time:now-5000,rx:2,tx:1},
    {time:now-5000,rx:3,tx:1}, {time:now,rx:-1,tx:2}, {time:now+60000,rx:1,tx:1}
  ]},now), [{time:now-5000,rx:2,tx:1}]);
  assert.equal(metrics.age(21600000), '6h 0m');
});


test('speed-test chart sits to the right of traffic, includes single results and excludes old data', () => {
  const { include } = overview();
  const now = Date.now();
  const result = include.render([{}, {}, [], [], [], [], null, [], [false], {speedtest:{status:'ok',results:[
    {time:now-86400001,status:'ok',rx:9999,tx:9999}, {time:now-1000,status:'ok',rx:60,tx:20}
  ]}}]);
  const charts = result.querySelector('.sw-charts');
  assert.equal(charts.children.length, 2);
  assert.match(charts.children[0].textContent, /WAN traffic/);
  assert.ok(charts.children[1].classList.contains('sw-speedtest-chart'));
  assert.equal(charts.children[1].querySelectorAll('circle').length, 2);
  assert.match(charts.children[1].textContent, /24 hours ago/);
  assert.doesNotMatch(charts.children[1].textContent, /9999/);
  assert.match(include.speedtestChart({status:'busy',results:[]}).textContent, /Skipped/);
});

test('speed tests connect successful measurements across skipped slots', () => {
  const { include } = overview();
  const now=Date.now();
  const figure=include.speedtestChart({results:[
    {time:now-3600000,status:'ok',rx:20,tx:5},
    {time:now-1800000,status:'busy',rx:null,tx:null},
    {time:now-1000,status:'ok',rx:30,tx:6}
  ]});
  const paths=figure.querySelectorAll('path');
  assert.equal((paths[3].getAttribute('d').match(/M/g)||[]).length,1);
  assert.equal(figure.querySelectorAll('circle').length,4);
});


test('Internet replaces the WAN label with the latest successful measured speeds', () => {
  const { include } = overview();
  const now = Date.now();
  const result = include.render([{}, {}, [wan(device('wan'))], [], [], [], null, [], [false], {
    speedtest: { results: [
      {time:now-3000,status:'ok',rx:201.46,tx:40.94},
      {time:now-1000,status:'busy',rx:null,tx:null}
    ] }
  }]);
  assert.equal(result.querySelector('.sw-node-upstream > small').textContent, 'Latest: 201.5 down · 40.9 up Mbit/s');
  assert.equal(result.querySelector('.sw-speedtest-chart strong').textContent, 'Speed tests');
  assert.ok(Array.from(result.querySelectorAll('.sw-router-facts dt')).every(el => el.textContent.endsWith(':')));
});
