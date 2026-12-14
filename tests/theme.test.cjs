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
  const include = load('view/status/include/05_sandwich.js', { ...d, metrics, rpc: { declare: () => () => Promise.resolve({}) }, network: {}, ...scope });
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
  assert.match(result.textContent, /Network status unavailable/);
  assert.equal(result.querySelectorAll('.sw-stat dd')[0].textContent, '— Mbit/s');
});
test('topology escapes hostnames and counts unique wireless MACs', () => {
  const { include } = overview();
  const attack = '<img src=x onerror=alert(1)>';
  const result = include.render([{ hostname: attack }, { uptime: 100 }, [wan(device('wan'))], [], [device('lan1')], [[{ mac: 'AA:BB' }], [{ mac: 'aa:bb' }]]]);
  assert.equal(result.querySelectorAll('img').length, 0);
  assert.ok(result.textContent.includes(attack));
  assert.match(result.textContent, /1 associated MAC addresses/);
  assert.match(result.textContent, /1 of 1 links active/);
  assert.doesNotMatch(result.textContent, /Connected and ready|Internet online/);
});
test('disconnected WAN and partial station failure are explicit', () => {
  const { include } = overview();
  const result = include.render([{}, {}, [], [], [], [null]]);
  assert.match(result.textContent, /No default route/);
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
