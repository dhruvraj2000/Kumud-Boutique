'use strict';
// Adding new designs from the admin panel: photos are stored in the database and served from /media/:key.
process.env.KUMUD_DB = ':memory:';
process.env.RATE_LIMIT_PER_MIN = '5000'; process.env.LOGIN_RATE_PER_MIN = '500';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const app = require('../server/server');

let srv, base;
const jar = {}, csrf = {};
const call = async (method, url, body, who = 'anon') => {
  const r = await fetch(base + url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Cookie: jar[who] || '', ...(csrf[who] ? { 'X-CSRF-Token': csrf[who] } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0];
  const buf = Buffer.from(await r.arrayBuffer()); let j = {}; try { j = JSON.parse(buf); } catch { /* not json */ }
  if (j.csrf) csrf[who] = j.csrf;
  return { s: r.status, j, buf, h: r.headers };
};
const jpeg = size => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size, 7), Buffer.from([0xff, 0xd9])]);
const dataUrl = buf => 'data:image/jpeg;base64,' + buf.toString('base64');
const admin = (m, u, b) => call(m, u, b, 'adm');
const upload = async (buf = jpeg(200000)) => (await admin('POST', '/api/admin/product-images', { data: dataUrl(buf) })).j.url;
const PRODUCT = { name: 'Gulabi Gota Lehenga', category: 'Lehenga Sets', collection: 'Festive Brights', price: 8990, description: 'Soft pink with gota work.', colors: 'Pink, Gold', stock: { XS: 1, S: 2, M: 3, L: 2, XL: 1 } };

before(async () => {
  srv = app.listen(0); base = 'http://127.0.0.1:' + srv.address().port; await new Promise(r => srv.once('listening', r));
  assert.equal((await call('POST', '/api/auth/login', { email: 'admin@kumudboutique.com', password: 'Admin@12345' }, 'adm')).s, 200);
  assert.equal((await call('POST', '/api/auth/register', { name: 'Asha Verma', email: 'asha.prod@example.com', password: 'Sunrise-2026' }, 'asha')).s, 201);
});
after(() => srv.close());

test('a photo larger than the normal request limit uploads and is served back unchanged', async () => {
  const photo = jpeg(300000);
  const r = await admin('POST', '/api/admin/product-images', { data: dataUrl(photo) });
  assert.equal(r.s, 201, JSON.stringify(r.j));
  assert.match(r.j.url, /^\/media\/[a-f0-9]{32}$/);
  const got = await call('GET', r.j.url);
  assert.equal(got.s, 200); assert.equal(got.h.get('content-type'), 'image/jpeg'); assert.match(got.h.get('cache-control'), /immutable/);
  assert.ok(got.buf.equals(photo));
  assert.equal((await call('GET', '/media/' + '0'.repeat(32))).s, 404);
});

test('only real JPEG photos within the size limit, and only from staff with product access', async () => {
  for (const data of ['data:image/jpeg;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64'), 'data:image/svg+xml;base64,PHN2Zz4=', '', dataUrl(jpeg(600000))])
    assert.equal((await admin('POST', '/api/admin/product-images', { data })).s, 400, data.slice(0, 30));
  assert.equal((await call('POST', '/api/admin/product-images', { data: dataUrl(jpeg(10)) })).s, 401);
  assert.equal((await call('POST', '/api/admin/product-images', { data: dataUrl(jpeg(10)) }, 'asha')).s, 403);
  assert.equal((await call('POST', '/api/admin/products', PRODUCT, 'asha')).s, 403);
});

test('a new design appears in the shop, on its own page, and can be ordered', async () => {
  const images = [await upload(), await upload(jpeg(1000))];
  const r = await admin('POST', '/api/admin/products', { ...PRODUCT, images });
  assert.equal(r.s, 201, JSON.stringify(r.j));
  assert.equal(r.j.product.slug, 'gulabi-gota-lehenga'); assert.equal(r.j.product.badge, 'New');
  assert.deepEqual(r.j.product.colors, ['Pink', 'Gold']); assert.deepEqual(r.j.product.images, images);
  const list = (await call('GET', '/api/products')).j.products;
  assert.equal(list[0].slug, 'gulabi-gota-lehenga', 'newest design is listed first');
  assert.equal((await call('GET', '/api/products/gulabi-gota-lehenga')).s, 200);
  const o = await call('POST', '/api/orders', { email: 'b@example.com', items: [{ id: r.j.product.id, size: 'M', qty: 1 }], address: { name: 'Asha Verma', phone: '9876543210', line1: '12 MG Road', city: 'Udaipur', state: 'Rajasthan', pincode: '313001' }, payment: { method: 'cod' } });
  assert.equal(o.s, 201, JSON.stringify(o.j));
  const again = await admin('POST', '/api/admin/products', { ...PRODUCT, images });
  assert.equal(again.s, 201); assert.equal(again.j.product.slug, 'gulabi-gota-lehenga-2', 'same name gets its own address');
});

test('kids designs use kids sizes; missing or wrong details are refused with the field named', async () => {
  const images = [await upload()];
  const kids = await admin('POST', '/api/admin/products', { ...PRODUCT, name: 'Little Gota Set', category: 'Kids', stock: { '2Y': 2, '4Y': 1, M: 9 }, images });
  assert.equal(kids.s, 201, JSON.stringify(kids.j));
  assert.equal(kids.j.product.stock['2Y'], 2); assert.equal(kids.j.product.stock.M, undefined);
  for (const [bad, field] of [[{ name: '' }, 'name'], [{ price: 0 }, 'price'], [{ price: 'abc' }, 'price'], [{ category: '' }, 'category'], [{ images: [] }, 'images'],
    [{ images: ['https://evil.example/x.jpg'] }, 'images'], [{ images: ['/media/' + 'a'.repeat(32)] }, 'images'], [{ stock: {} }, 'stock']]) {
    const r = await admin('POST', '/api/admin/products', { ...PRODUCT, images, ...bad });
    assert.equal(r.s, 400, JSON.stringify(bad)); assert.equal(r.j.field, field, JSON.stringify(bad));
  }
});
