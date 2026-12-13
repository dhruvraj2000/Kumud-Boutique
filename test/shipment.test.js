'use strict';
// Courier shipment details: admin saves courier + tracking number + dispatch date + official tracking page; the owner sees them.
process.env.KUMUD_DB = ':memory:';
process.env.RATE_LIMIT_PER_MIN = '5000'; process.env.LOGIN_RATE_PER_MIN = '500';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server/server');
const { db } = require('../server/db');
const SHIP = require('../server/shipments');

let srv, base;
const jar = {}, csrf = {};
const call = async (method, url, body, who = 'anon') => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Cookie: jar[who] || '', ...(csrf[who] ? { 'X-CSRF-Token': csrf[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
  const text = await r.text(); let j = {}; try { j = JSON.parse(text); } catch { /* not json */ }
  if (j.csrf) csrf[who] = j.csrf;
  return { s: r.status, j };
};
const ADDR = { name: 'Asha Verma', phone: '9876543210', line1: '12 MG Road, Indiranagar', city: 'Udaipur', state: 'Rajasthan', pincode: '313001' };
const pick = () => { for (const p of db.prepare('SELECT id,stock FROM products WHERE active=1 ORDER BY id').all()) { const st = JSON.parse(p.stock), size = Object.keys(st).find(k => st[k] > 1 && !/Y$/.test(k)); if (size) return { id: p.id, size }; } throw new Error('no stock'); };
let n = 0;
const place = async (who = 'asha', payment = { method: 'cod' }) => {
  const it = pick(), r = await call('POST', '/api/orders', { email: `buyer${++n}@example.com`, items: [{ id: it.id, size: it.size, qty: 1 }], address: ADDR, payment }, who);
  assert.equal(r.s, 201, JSON.stringify(r.j)); return r.j.order;
};
const admin = (m, u, b) => call(m, u, b, 'adm');
const today = new Date().toISOString().slice(0, 10);
const SHIPMENT = { courierCode: 'delhivery', trackingNumber: 'DL-00a12B', dispatchDate: today };

before(async () => {
  srv = app.listen(0); base = 'http://127.0.0.1:' + srv.address().port; await new Promise(r => srv.once('listening', r));
  assert.equal((await call('POST', '/api/auth/login', { email: 'admin@kumudboutique.com', password: 'Admin@12345' }, 'adm')).s, 200);
  assert.equal((await admin('POST', '/api/admin/staff', { name: 'Ravi Rider', email: 'ravi.ship@example.com', role: 'delivery', password: 'Rider-pass-12345' })).s, 201);
  assert.equal((await admin('POST', '/api/admin/staff', { name: 'Mina Manager', email: 'mina.ship@example.com', role: 'manager', password: 'Manager-pass-12' })).s, 201);
  assert.equal((await call('POST', '/api/auth/login', { email: 'ravi.ship@example.com', password: 'Rider-pass-12345' }, 'rider')).s, 200);
  assert.equal((await call('POST', '/api/auth/login', { email: 'mina.ship@example.com', password: 'Manager-pass-12' }, 'mgr')).s, 200);
  assert.equal((await call('POST', '/api/auth/register', { name: 'Asha Verma', email: 'asha.ship@example.com', password: 'Sunrise-2026' }, 'asha')).s, 201);
  assert.equal((await call('POST', '/api/auth/register', { name: 'Other Olga', email: 'olga.ship@example.com', password: 'Sunrise-2026' }, 'olga')).s, 201);
});
after(() => srv.close());

test('admin saves shipment: order becomes Shipped, details mirrored, history + audit written', async () => {
  const o = await place();
  assert.equal(o.shipment, null, 'no shipment before dispatch');
  const r = await admin('POST', `/api/admin/orders/${o.number}/shipment`, SHIPMENT);
  assert.equal(r.s, 201, JSON.stringify(r.j));
  assert.equal(r.j.status, 'shipped');
  assert.equal(r.j.shipment.courierName, 'Delhivery'); assert.equal(r.j.shipment.trackingNumber, 'DL-00a12B', 'letters, digits and hyphens kept exactly');
  assert.equal(r.j.shipment.trackingUrl, 'https://www.delhivery.com/tracking', 'configured official page used when none given');
  assert.equal(r.j.shipment.dispatchDate, today); assert.ok(r.j.shipment.createdBy, 'admin view names who saved it');
  const row = db.prepare('SELECT o.carrier,o.tracking_no,s.created_by FROM orders o JOIN order_shipments s ON s.order_id=o.id WHERE o.number=?').get(o.number);
  assert.equal(row.carrier, 'Delhivery'); assert.equal(row.tracking_no, 'DL-00a12B'); assert.ok(row.created_by, 'who created it is recorded');
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='shipment.create' AND target=?").get(o.number));
  const ad = (await admin('GET', '/api/admin/orders/' + o.number)).j.order;
  assert.equal(ad.status, 'shipped'); assert.equal(ad.shipment.trackingNumber, 'DL-00a12B');
  assert.ok(ad.events.some(e => e.status === 'shipped' && /Delhivery/.test(e.note)));
  assert.equal((await admin('POST', `/api/admin/orders/${o.number}/shipment`, SHIPMENT)).s, 409, 'second create refused: edit instead');
});

test('customer sees tracking only for their own order, only after it is saved', async () => {
  const o = await place('asha');
  let r = await call('GET', `/api/account/orders/${o.number}/shipment`, null, 'asha');
  assert.equal(r.s, 200); assert.equal(r.j.shipment, null, 'nothing before dispatch');
  await admin('POST', `/api/admin/orders/${o.number}/shipment`, { courierCode: 'bluedart', trackingNumber: '12345678901', dispatchDate: today });
  r = await call('GET', `/api/account/orders/${o.number}/shipment`, null, 'asha');
  assert.equal(r.s, 200); assert.equal(r.j.status, 'shipped');
  assert.deepEqual(Object.keys(r.j.shipment).sort(), ['courierName', 'dispatchDate', 'trackingNumber', 'trackingUrl', 'updatedAt'], 'no staff names or internal ids');
  assert.equal(r.j.shipment.trackingUrl, 'https://www.bluedart.com/tracking');
  const mine = (await call('GET', '/api/orders', null, 'asha')).j.orders.find(x => x.number === o.number);
  assert.equal(mine.shipment.trackingNumber, '12345678901', 'My Orders list carries the shipment');
  assert.equal((await call('GET', `/api/account/orders/${o.number}/shipment`, null, 'olga')).s, 404, 'another customer cannot see it by changing the number');
  assert.equal((await call('GET', `/api/account/orders/${o.number}/shipment`)).s, 401, 'must be signed in');
  assert.equal((await call('GET', '/api/account/orders/KB-000000-0000/shipment', null, 'asha')).s, 404);
});

test('only admins can create or edit shipments; managers can read them', async () => {
  const o = await place();
  for (const who of ['asha', 'rider', 'mgr']) assert.equal((await call('POST', `/api/admin/orders/${o.number}/shipment`, SHIPMENT, who)).s, 403, who);
  assert.equal((await call('POST', `/api/admin/orders/${o.number}/shipment`, SHIPMENT)).s, 401);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM order_shipments s JOIN orders o ON o.id=s.order_id WHERE o.number=?').get(o.number).c, 0);
  assert.equal((await admin('POST', `/api/admin/orders/${o.number}/shipment`, SHIPMENT)).s, 201);
  for (const who of ['asha', 'mgr']) assert.equal((await call('PUT', `/api/admin/orders/${o.number}/shipment`, { ...SHIPMENT, trackingNumber: 'HACKED1' }, who)).s, 403, who);
  assert.equal((await call('GET', '/api/admin/orders/' + o.number, null, 'mgr')).j.order.shipment.trackingNumber, 'DL-00a12B', 'manager can see it');
  // the old status form cannot be used to get around the rule
  assert.equal((await call('PATCH', '/api/admin/orders/' + o.number, { carrier: 'Fake', trackingNo: 'X1' }, 'mgr')).s, 403);
  assert.equal((await call('PATCH', '/api/admin/orders/' + o.number, { status: 'in_transit' }, 'mgr')).s, 200, 'managers still move statuses');
  assert.equal((await call('PUT', '/api/admin/couriers', { couriers: SHIP.DEFAULT_COURIERS }, 'mgr')).s, 403);
});

test('unsafe or unapproved tracking URLs are rejected', async () => {
  const o = await place(), url = `/api/admin/orders/${o.number}/shipment`;
  const BAD = [
    { courierCode: 'other', courierName: 'X', trackingUrl: 'javascript:alert(1)' },
    { courierCode: 'other', courierName: 'X', trackingUrl: 'data:text/html,<script>alert(1)</script>' },
    { courierCode: 'other', courierName: 'X', trackingUrl: 'file:///etc/passwd' },
    { courierCode: 'other', courierName: 'X', trackingUrl: 'http://www.delhivery.com/' },
    { courierCode: 'other', courierName: 'X', trackingUrl: 'https://evil.example/track' },
    { courierCode: 'other', courierName: 'X', trackingUrl: 'https://delhivery.com.evil.example/' },
    { courierCode: 'other', courierName: 'X', trackingUrl: 'https://user:pw@www.delhivery.com/' },
    { courierCode: 'other', courierName: 'X', trackingUrl: '' },
    { courierCode: 'delhivery', trackingUrl: 'https://www.bluedart.com/tracking' },   // configured courier: only its own site
    { courierCode: 'nope' }
  ];
  for (const b of BAD) { const r = await admin('POST', url, { ...SHIPMENT, ...b }); assert.equal(r.s, 400, JSON.stringify(b) + ' ' + JSON.stringify(r.j)); }
  for (const b of [{ trackingNumber: '' }, { trackingNumber: '<script>' }, { dispatchDate: '' }, { dispatchDate: '2099-01-01' }, { dispatchDate: '2020-01-01' }, { dispatchDate: '2026-02-31' }])
    assert.equal((await admin('POST', url, { ...SHIPMENT, ...b })).s, 400, JSON.stringify(b));
  assert.equal(db.prepare("SELECT status FROM orders WHERE number=?").get(o.number).status, 'placed', 'nothing changed after rejected saves');
  // An approved extra courier site (Admin → Settings) can be used under "Other".
  assert.equal((await admin('PUT', '/api/admin/settings', { whatsapp: '', twinningPercent: 10, courierDomains: 'not a domain!' })).s, 400);
  assert.equal((await admin('PUT', '/api/admin/settings', { whatsapp: '', twinningPercent: 10, courierDomains: 'https://www.ecomexpress.in/, xpressbees.com' })).j.courierDomains, 'ecomexpress.in, xpressbees.com');
  const ok = await admin('POST', url, { ...SHIPMENT, courierCode: 'other', courierName: 'Ecom Express', trackingUrl: 'https://ecomexpress.in/tracking' });
  assert.equal(ok.s, 201, JSON.stringify(ok.j)); assert.equal(ok.j.shipment.courierName, 'Ecom Express'); assert.equal(ok.j.shipment.trackingUrl, 'https://ecomexpress.in/tracking');
  assert.ok((await admin('GET', '/api/admin/couriers')).j.approvedDomains.includes('ecomexpress.in'));
});

test('edit keeps status, records who changed it, and shows in history', async () => {
  const o = await place(), url = `/api/admin/orders/${o.number}/shipment`;
  assert.equal((await admin('PUT', url, SHIPMENT)).s, 404, 'nothing to edit yet');
  await admin('POST', url, SHIPMENT);
  await admin('PATCH', '/api/admin/orders/' + o.number, { status: 'in_transit' });
  const r = await admin('PUT', url, { courierCode: 'indiapost', trackingNumber: 'EE123456789IN', dispatchDate: today });
  assert.equal(r.s, 200, JSON.stringify(r.j)); assert.equal(r.j.status, 'in_transit', 'editing never moves the status');
  assert.equal(r.j.shipment.courierName, 'India Post'); assert.equal(r.j.shipment.trackingNumber, 'EE123456789IN'); assert.ok(r.j.shipment.updatedBy);
  assert.deepEqual(r.j.shipment.history.map(h => h.action), ['Changed', 'Added'], 'change history, newest first');
  assert.match(r.j.shipment.history[0].detail, /DL-00a12B.*EE123456789IN/);
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='shipment.update' AND target=? AND detail LIKE '%DL-00a12B%EE123456789IN%'").get(o.number), 'old and new values audited');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM order_shipments s JOIN orders o ON o.id=s.order_id WHERE o.number=? AND s.active=1').get(o.number).c, 1);
  const ad = (await admin('GET', '/api/admin/orders/' + o.number)).j.order;
  assert.equal(ad.carrier, 'India Post'); assert.ok(ad.events.some(e => /Shipping details updated: India Post/.test(e.note)));
  assert.deepEqual((await admin('PUT', url, { courierCode: 'indiapost', trackingNumber: 'EE123456789IN', dispatchDate: today })).j.changed, [], 'no-op edit writes nothing');
});

test('status changes to Shipped only when appropriate', async () => {
  // Prepaid but unpaid: cannot ship.
  const unpaid = await place();
  db.prepare("UPDATE orders SET payment_method='Razorpay', payment_status='pending' WHERE number=?").run(unpaid.number);
  let r = await admin('POST', `/api/admin/orders/${unpaid.number}/shipment`, SHIPMENT);
  assert.equal(r.s, 400); assert.match(r.j.error || r.j.message || '', /Payment has not been confirmed/);
  // Cancelled: cannot ship.
  const c = await place();
  assert.equal((await admin('PATCH', '/api/admin/orders/' + c.number, { status: 'cancelled' })).s, 200);
  assert.equal((await admin('POST', `/api/admin/orders/${c.number}/shipment`, SHIPMENT)).s, 400);
  // Already shipped through the old status form: details are added, status left alone.
  const s = await place();
  await admin('PATCH', '/api/admin/orders/' + s.number, { status: 'out_for_delivery' });
  r = await admin('POST', `/api/admin/orders/${s.number}/shipment`, SHIPMENT);
  assert.equal(r.s, 201); assert.equal(r.j.status, 'out_for_delivery');
});

test('orders without shipments keep working; config helpers are strict', async () => {
  const o = await place('asha');
  const r = await call('GET', '/api/orders/' + o.number, null, 'asha');
  assert.equal(r.s, 200); assert.equal(r.j.order.shipment, null); assert.equal(r.j.order.status, 'placed');
  assert.equal(SHIP.safeUrl('https://www.delhivery.com/track?x=1', ['delhivery.com']), 'https://www.delhivery.com/track?x=1');
  assert.equal(SHIP.safeUrl('https://www.delhivery.com:8443/', ['delhivery.com']), null, 'odd ports refused');
  assert.equal(SHIP.safeUrl('https://notdelhivery.com/', ['delhivery.com']), null, 'suffix match needs a dot boundary');
  db.prepare("INSERT INTO settings(key,value) VALUES('couriers','{broken') ON CONFLICT(key) DO UPDATE SET value=excluded.value").run();
  assert.equal(SHIP.couriers().length, SHIP.DEFAULT_COURIERS.length, 'bad JSON falls back to defaults');
  db.prepare("UPDATE settings SET value=? WHERE key='couriers'").run(JSON.stringify([{ code: 'xb', name: 'XpressBees', url: 'https://www.xpressbees.com/track', domains: ['xpressbees.com'] }, { code: 'evil', name: 'Evil', url: 'javascript:alert(1)', domains: ['evil.example'] }]));
  assert.deepEqual(SHIP.couriers().map(c => c.code), ['xb'], 'unsafe configured courier dropped');
  db.prepare("DELETE FROM settings WHERE key='couriers'").run();
});

test('customer is notified with the courier link; edits notify only when asked', async () => {
  const o = await place('asha'), url = `/api/admin/orders/${o.number}/shipment`;
  const user = db.prepare("SELECT id FROM users WHERE email='asha.ship@example.com'").get().id;
  const notes = () => db.prepare('SELECT title,body FROM customer_notifications WHERE user_id=? AND order_number=? ORDER BY id').all(user, o.number);
  const before = notes().length;
  await admin('POST', url, SHIPMENT);
  const n1 = notes().slice(before);
  assert.equal(n1.length, 1, 'exactly one "shipped" notification (no duplicate from the status change)');
  assert.match(n1[0].title, /shipped/i); assert.match(n1[0].body, /Delhivery.*DL-00a12B/);
  const sent = db.prepare("SELECT subject,status FROM notification_log WHERE order_number=? AND channel='email' ORDER BY id DESC LIMIT 1").get(o.number);
  assert.match(sent.subject, /shipped/i, 'email attempted (logged as skipped when no provider is configured)');
  await new Promise(r => setTimeout(r, 50));
  await admin('PUT', url, { ...SHIPMENT, trackingNumber: 'DL-NEW-1' });
  assert.equal(notes().length, before + 1, 'edit without notify sends nothing');
  await admin('PUT', url, { ...SHIPMENT, trackingNumber: 'DL-NEW-2', notify: true });
  assert.match(notes().at(-1).title, /updated/i); assert.match(notes().at(-1).body, /DL-NEW-2/);
  const silent = await place();
  await admin('POST', `/api/admin/orders/${silent.number}/shipment`, { ...SHIPMENT, notify: false });
  assert.equal(db.prepare("SELECT COUNT(*) c FROM notification_log WHERE order_number=? AND subject LIKE '%hipped%'").get(silent.number).c, 0, 'notify:false sends no shipped message');
});

test('admin manages the courier list safely', async () => {
  const put = b => admin('PUT', '/api/admin/couriers', b);
  for (const [b, why] of [[{ couriers: [] }, 'empty'], [{ couriers: [{ name: 'X', domains: ['x.com'], url: 'http://x.com/t' }] }, 'http'],
    [{ couriers: [{ name: 'X', domains: ['x.com'], url: 'https://y.com/t' }] }, 'page off the courier site'], [{ couriers: [{ name: 'X', domains: [], url: 'https://x.com/t' }] }, 'no domain'],
    [{ couriers: [{ name: 'X', domains: ['x.com'], url: 'javascript:alert(1)' }] }, 'script'], [{ couriers: [{ name: 'X', domains: ['x.com'], url: 'https://x.com/' }, { name: 'X', domains: ['x.com'], url: 'https://x.com/' }] }, 'duplicate']])
    assert.equal((await put(b)).s, 400, why);
  const r = await put({ couriers: [...SHIP.DEFAULT_COURIERS, { name: 'XpressBees', domains: ['https://www.xpressbees.com/'], url: 'https://www.xpressbees.com/track' }] });
  assert.equal(r.s, 200, JSON.stringify(r.j));
  const xb = r.j.couriers.find(c => c.name === 'XpressBees');
  assert.equal(xb.code, 'xpressbees'); assert.deepEqual(xb.domains, ['xpressbees.com']);
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action='couriers.update'").get());
  const o = await place(), s = await admin('POST', `/api/admin/orders/${o.number}/shipment`, { ...SHIPMENT, courierCode: 'xpressbees' });
  assert.equal(s.s, 201); assert.equal(s.j.shipment.trackingUrl, 'https://www.xpressbees.com/track');
  assert.equal((await put({ couriers: SHIP.DEFAULT_COURIERS })).s, 200);
  db.prepare("DELETE FROM settings WHERE key='couriers'").run();
});

test('India Post and Blue Dart numbers must match the courier format', async () => {
  const o = await place(), url = `/api/admin/orders/${o.number}/shipment`;
  for (const [code, n] of [['indiapost', 'DL-12345'], ['indiapost', 'EE12345678IN'], ['indiapost', 'EE1234567890IN'], ['indiapost', '1E123456789IN'], ['bluedart', '1234567'], ['bluedart', 'AB12345678'], ['bluedart', '123456789012']]) {
    const r = await admin('POST', url, { ...SHIPMENT, courierCode: code, trackingNumber: n });
    assert.equal(r.s, 400, `${code} ${n}`); assert.match(r.j.error || '', /not a valid/);
  }
  const ok = await admin('POST', url, { ...SHIPMENT, courierCode: 'indiapost', trackingNumber: ' ee 123 456 789 in ' });
  assert.equal(ok.s, 201, JSON.stringify(ok.j)); assert.equal(ok.j.shipment.trackingNumber, 'EE123456789IN', 'spaces removed, capitalised');
  assert.equal((await admin('PUT', url, { ...SHIPMENT, courierCode: 'bluedart', trackingNumber: '79034111122' })).s, 200);
  assert.equal((await admin('PUT', url, { ...SHIPMENT, courierCode: 'delhivery', trackingNumber: 'any-Format-123' })).j.shipment.trackingNumber, 'any-Format-123', 'other couriers stay flexible and exact');
  const list = (await admin('GET', '/api/admin/couriers')).j.couriers;
  assert.equal(list.find(c => c.code === 'indiapost').format.example, 'EE123456789IN'); assert.equal(list.find(c => c.code === 'delhivery').format, null);
});

test('Turso rows are tidied to look like local SQLite rows', () => {
  const { tidyRow } = require('../server/db');
  assert.deepEqual(tidyRow({ ACTION: 'shipment.create', KEY: 'k', courierName: 'DTDC', _metadata: {} }), { action: 'shipment.create', key: 'k', courierName: 'DTDC' });
  assert.equal(tidyRow(undefined), undefined);
});
