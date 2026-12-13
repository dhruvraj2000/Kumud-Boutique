'use strict';
// SQLite persistence (node:sqlite, built in to Node 22) + first-run seed data.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
process.removeAllListeners('warning');
const { DatabaseSync } = require('node:sqlite');

// Where the data lives:
//  - TURSO_DATABASE_URL + TURSO_AUTH_TOKEN set (production on Vercel): straight to the Turso database, so orders, accounts,
//    sessions and 2FA survive restarts and every server copy sees the same data.
//  - otherwise: a local SQLite file (node:sqlite). Vercel's own disk is temporary, so without Turso data resets on cold start.
// If Turso cannot be reached at start-up, the site still starts on the local file (and /api/health reports it) instead of crashing.
const SQL_KEYWORDS = new Set(('ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK ' +
  'COLLATE COLUMN COMMIT CONFLICT CONSTRAINT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED ' +
  'DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER FIRST FOLLOWING FOR FOREIGN FROM FULL ' +
  'GENERATED GLOB GROUP GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED INITIALLY INNER INSERT INSTEAD INTERSECT INTO IS ISNULL JOIN KEY LAST LEFT ' +
  'LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULL NULLS OF OFFSET ON OR ORDER OTHERS OUTER OVER PARTITION PLAN PRAGMA PRECEDING ' +
  'PRIMARY QUERY RAISE RANGE RECURSIVE REFERENCES REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RIGHT ROLLBACK ROW ROWS SAVEPOINT SELECT ' +
  'SET TABLE TEMP TEMPORARY THEN TIES TO TRANSACTION TRIGGER UNBOUNDED UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH WITHOUT').split(' '));
const WANT_TURSO =!!process.env.TURSO_DATABASE_URL && process.env.KUMUD_DB !== ':memory:';
const DB_FILE = process.env.KUMUD_DB || (process.env.VERCEL ? '/tmp/kumud.db' : path.join(__dirname, '..', 'data', 'kumud.db'));
const db = (WANT_TURSO && openTurso()) || openLocal();
db.exec('PRAGMA foreign_keys = ON;');

function openLocal() {
  if (DB_FILE !== ':memory:') fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const local = new DatabaseSync(DB_FILE);
  local.exec('PRAGMA journal_mode = WAL;');
  local.storage = WANT_TURSO ? 'local-fallback' : 'local';
  return local;
}
// libsql speaks the same synchronous prepare/get/all/run/exec API as node:sqlite, with two differences tidyRow hides:
// get() adds a `_metadata` field, which must never reach API responses, and the Turso server returns columns named like an
// SQL keyword in capitals (`action` arrives as `ACTION`), which the code would read as missing.
function tidyRow(r) {
  if (!r || typeof r !== 'object') return r;
  delete r._metadata;
  for (const k of Object.keys(r)) if (SQL_KEYWORDS.has(k)) { r[k.toLowerCase()] = r[k]; delete r[k]; }
  return r;
}
function openTurso() {
  try {
    const Database = require('libsql');
    const raw = new Database(process.env.TURSO_DATABASE_URL, { authToken: process.env.TURSO_AUTH_TOKEN || '' });
    raw.prepare('SELECT 1').get();   // fail now, not on the first customer's request
    return {
      storage: 'turso',
      prepare(sql) { const st = raw.prepare(sql); return { get: (...a) => tidyRow(st.get(...a)), all: (...a) => st.all(...a).map(tidyRow), run: (...a) => st.run(...a) }; },
      exec: sql => raw.exec(sql)
    };
  } catch (e) {
    console.error('[db] Turso unavailable, using the temporary local database instead:', String(e.message).replace(/eyJ[\w.-]+/g, '[token]').slice(0, 300));
    return null;
  }
}

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT DEFAULT '', salt TEXT NOT NULL, hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer',
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS addresses(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT DEFAULT 'Home', name TEXT NOT NULL, phone TEXT NOT NULL, line1 TEXT NOT NULL, line2 TEXT DEFAULT '',
  city TEXT NOT NULL, state TEXT NOT NULL, pincode TEXT NOT NULL, is_default INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS products(
  id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL, collection TEXT NOT NULL,
  price INTEGER NOT NULL, compare_at INTEGER, tagline TEXT, description TEXT, details TEXT, includes TEXT, care TEXT,
  colors TEXT, stock TEXT NOT NULL, images TEXT NOT NULL, badge TEXT, featured INTEGER DEFAULT 0, sort INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS wishlist(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, product_id));
CREATE TABLE IF NOT EXISTS reviews(
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL, author TEXT NOT NULL, rating INTEGER NOT NULL,
  title TEXT DEFAULT '', body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS orders(
  id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE, user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  email TEXT NOT NULL, phone TEXT NOT NULL, status TEXT NOT NULL, payment_method TEXT NOT NULL, payment_status TEXT NOT NULL,
  subtotal INTEGER NOT NULL, shipping INTEGER NOT NULL, discount INTEGER NOT NULL, total INTEGER NOT NULL, coupon TEXT,
  address TEXT NOT NULL, notes TEXT DEFAULT '', carrier TEXT DEFAULT '', tracking_no TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS order_items(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, product_id INTEGER NOT NULL,
  name TEXT NOT NULL, image TEXT, size TEXT NOT NULL, qty INTEGER NOT NULL, price INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS order_events(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, status TEXT NOT NULL,
  note TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS inquiries(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT DEFAULT '', topic TEXT DEFAULT '',
  preferred_date TEXT DEFAULT '', message TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS newsletter(email TEXT PRIMARY KEY COLLATE NOCASE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
CREATE TABLE IF NOT EXISTS measurements(
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
// additive migrations for databases created by earlier versions
const hasCol = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some(r => r.name === c);
if (!hasCol('products', 'twin_slug')) db.exec("ALTER TABLE products ADD COLUMN twin_slug TEXT DEFAULT ''");
if (!hasCol('orders', 'rzp_order_id')) db.exec("ALTER TABLE orders ADD COLUMN rzp_order_id TEXT DEFAULT ''");
if (!hasCol('orders', 'measurements')) db.exec("ALTER TABLE orders ADD COLUMN measurements TEXT DEFAULT ''");

// v3: security, audit, alerts, tracking, delivery. Additive only.
for (const [c, d] of [['failed_attempts', 'INTEGER DEFAULT 0'], ['locked_until', 'INTEGER DEFAULT 0'], ['totp_secret', "TEXT DEFAULT ''"], ['totp_enabled', 'INTEGER DEFAULT 0'],
  ['totp_last', 'INTEGER DEFAULT 0'], ['recovery_codes', "TEXT DEFAULT ''"], ['last_login_at', "TEXT DEFAULT ''"], ['last_login_ip', "TEXT DEFAULT ''"]])
  if (!hasCol('users', c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${d}`);
for (const [c, d] of [['created_at', 'INTEGER DEFAULT 0'], ['last_seen', 'INTEGER DEFAULT 0'], ['ip', "TEXT DEFAULT ''"], ['ua', "TEXT DEFAULT ''"], ['mfa', 'INTEGER DEFAULT 0']])
  if (!hasCol('sessions', c)) db.exec(`ALTER TABLE sessions ADD COLUMN ${c} ${d}`);
for (const [c, d] of [['lat', 'REAL'], ['lng', 'REAL'], ['place_id', "TEXT DEFAULT ''"]]) if (!hasCol('addresses', c)) db.exec(`ALTER TABLE addresses ADD COLUMN ${c} ${d}`);
for (const [c, d] of [['tax', 'INTEGER DEFAULT 0'], ['idempotency_key', "TEXT DEFAULT ''"], ['closed_as', "TEXT DEFAULT ''"], ['refunded_at', "TEXT DEFAULT ''"]]) if (!hasCol('orders', c)) db.exec(`ALTER TABLE orders ADD COLUMN ${c} ${d}`);
for (const [c, d] of [['tracking_id', "TEXT DEFAULT ''"], ['delivery_user_id', 'INTEGER'], ['eta', "TEXT DEFAULT ''"], ['dest_lat', 'REAL'], ['dest_lng', 'REAL'], ['place_id', "TEXT DEFAULT ''"],
  ['distance_km', 'REAL'], ['cancel_reason', "TEXT DEFAULT ''"], ['return_reason', "TEXT DEFAULT ''"], ['delivered_at', "TEXT DEFAULT ''"], ['sharing', 'INTEGER DEFAULT 0']])
  if (!hasCol('orders', c)) db.exec(`ALTER TABLE orders ADD COLUMN ${c} ${d}`);
db.exec(`
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_tracking ON orders(tracking_id) WHERE tracking_id<>'';
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idem ON orders(idempotency_key) WHERE idempotency_key<>'';
-- every money movement: provider_ref is unique so one gateway payment can never settle two orders
CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, provider TEXT NOT NULL, provider_ref TEXT, kind TEXT NOT NULL DEFAULT 'charge',
  amount INTEGER NOT NULL, status TEXT NOT NULL, note TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE UNIQUE INDEX IF NOT EXISTS idx_pay_ref ON payments(provider, provider_ref, kind) WHERE provider_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pay_order ON payments(order_id);
CREATE TABLE IF NOT EXISTS courier_locations(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, lat REAL NOT NULL, lng REAL NOT NULL,
  accuracy REAL DEFAULT 0, speed REAL DEFAULT 0, ts INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_courier_order ON courier_locations(order_id, ts);
CREATE TABLE IF NOT EXISTS customer_notifications(
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, order_number TEXT DEFAULT '', title TEXT NOT NULL, body TEXT DEFAULT '',
  ts INTEGER NOT NULL, read INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_cn_user ON customer_notifications(user_id, read);
CREATE TABLE IF NOT EXISTS security_events(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, type TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info', ip TEXT DEFAULT '',
  user_id INTEGER, email TEXT DEFAULT '', detail TEXT DEFAULT '', ua TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_sec_ts ON security_events(ts);
CREATE INDEX IF NOT EXISTS idx_sec_ip ON security_events(ip, type, ts);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, actor_id INTEGER, actor_email TEXT DEFAULT '', action TEXT NOT NULL,
  target TEXT DEFAULT '', detail TEXT DEFAULT '', ip TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS blocked_ips(ip TEXT PRIMARY KEY, until INTEGER NOT NULL, reason TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS admin_alerts(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, severity TEXT NOT NULL, title TEXT NOT NULL, body TEXT DEFAULT '', read INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS error_log(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, kind TEXT NOT NULL, route TEXT DEFAULT '', status INTEGER DEFAULT 0, ms INTEGER DEFAULT 0, message TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS backups(
  id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, file TEXT NOT NULL, bytes INTEGER DEFAULT 0, ok INTEGER DEFAULT 1, note TEXT DEFAULT '');
-- v4: courier shipments (tracking number + link to the courier's own tracking page). One-to-many so an order can later be split
-- into several parcels; in this release each order has at most one ACTIVE shipment (enforced by idx_ship_active).
CREATE TABLE IF NOT EXISTS order_shipments(
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  courier_code TEXT NOT NULL DEFAULT 'other', courier_name TEXT NOT NULL, tracking_number TEXT NOT NULL, tracking_url TEXT NOT NULL,
  dispatch_date TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL);
CREATE INDEX IF NOT EXISTS idx_ship_order ON order_shipments(order_id);
CREATE INDEX IF NOT EXISTS idx_ship_tracking ON order_shipments(tracking_number);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ship_active ON order_shipments(order_id) WHERE active=1;
`);

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}

const IMG = (...names) => names.map(n => `/assets/products/${n}`);
const SIZES = (a, b, c, d, e) => ({ XS: a, S: b, M: c, L: d, XL: e });
const KIDS = (a, b, c, d, e, f) => ({ '2Y': a, '4Y': b, '6Y': c, '8Y': d, '10Y': e, '12Y': f });

const PRODUCTS = [
  {
    slug: 'surkh-ajrakh-lehenga-set', name: 'Surkh Ajrakh Lehenga Set', category: 'Lehenga Sets', collection: 'Ajrakh Edit',
    price: 11990, compare_at: 13990, badge: 'Bestseller', featured: 1, sort: 1,
    tagline: 'Madder-red Ajrakh, finished with a silver-edged drape.',
    description: 'A fully block-printed lehenga in deep madder red and indigo-black, in the geometric Ajrakh tradition. The tiered skirt carries a hand-finished printed border, paired with a fitted three-quarter-sleeve choli and a printed dupatta edged in a silver zari ribbon.',
    details: ['Traditional Ajrakh-style block print', 'Flared panelled skirt with printed border', 'Three-quarter-sleeve choli with round neck', 'Dupatta with silver zari edge', 'Made-to-measure alterations available'],
    includes: ['Lehenga skirt', 'Choli', 'Dupatta'], care: 'Dry clean recommended. First wash separately; colours are natural-dye inspired and may bleed.',
    colors: ['Madder Red'], images: IMG('maroon-ajrakh-lehenga.webp'), stock: SIZES(3, 6, 8, 6, 3)
  },
  {
    slug: 'neel-indigo-tassel-lehenga', name: 'Neel Indigo Tassel Lehenga', category: 'Lehenga Sets', collection: 'Indigo Block-Print',
    price: 10490, compare_at: null, badge: 'New', featured: 1, sort: 2,
    tagline: 'Powder-blue ombré, indigo dabu border and cowrie-shell trim.',
    description: 'A softly dyed powder-blue lehenga that fades into a rich indigo block-printed tier, trimmed with cowrie shells and cotton tassels. The matching choli is printed in a fine floral stripe, and the dupatta falls in a bold botanical border with a silver lurex edge.',
    details: ['Ombré-dyed skirt with indigo block-print tier', 'Cowrie-shell and lace trim at the tier', 'Printed choli with back button closure', 'Dupatta with tassels and silver lurex border', 'Made-to-measure alterations available'],
    includes: ['Lehenga skirt', 'Choli', 'Dupatta'], care: 'Dry clean only. Store folded in muslin away from direct sunlight.',
    colors: ['Powder Blue'], images: IMG('indigo-1.webp', 'indigo-2.webp', 'indigo-3.webp'), stock: SIZES(2, 5, 7, 5, 2)
  },
  {
    slug: 'noir-bagh-blockprint-lehenga', name: 'Noir Bagh Block-Print Lehenga', category: 'Lehenga Sets', collection: 'Noir Edit',
    price: 9990, compare_at: 11490, badge: '', featured: 1, sort: 3,
    tagline: 'Midnight black, tiny motifs, a flash of mirror.',
    description: 'A twirl-ready black lehenga scattered with small block-printed motifs and bordered in Ajrakh-inspired bands of rust and indigo. The puff-sleeve choli, mirror-work waistband and sequin-flecked dupatta make it an easy choice for evening celebrations.',
    details: ['All-over small block-print motifs', 'Mirror-work waistband', 'Puff-sleeve choli', 'Sequin-flecked printed dupatta', 'Made-to-measure alterations available'],
    includes: ['Lehenga skirt', 'Choli', 'Dupatta'], care: 'Dry clean only. Do not iron directly on mirror work.',
    colors: ['Midnight Black'], images: IMG('noir-blockprint-lehenga.webp'), stock: SIZES(2, 5, 6, 5, 2)
  },
  {
    slug: 'safed-patchwork-lehenga-set', name: 'Safed Patchwork Lehenga Set', category: 'Lehenga Sets', collection: 'Ajrakh Edit',
    price: 8990, compare_at: null, badge: 'Festive Pick', featured: 1, sort: 4,
    tagline: 'Crisp white, scattered with Ajrakh and mirror-work patches.',
    description: 'A fluid white lehenga scattered with diamond appliqué patches of Ajrakh print and mirror work, worn with a halter-neck Ajrakh choli and a red printed dupatta finished with a lace edge and tassels. Made for Navratri nights and day-time festivities alike.',
    details: ['Flowing white skirt with Ajrakh appliqué patches', 'Halter-neck printed choli', 'Printed dupatta with lace edge and tassels', 'Mirror-work accents', 'Made-to-measure alterations available'],
    includes: ['Lehenga skirt', 'Choli', 'Dupatta'], care: 'Gentle hand wash or dry clean. Wash the dupatta separately.',
    colors: ['Ivory White'], twin: 'safed-patchwork-mini-set', images: IMG('white-patchwork-lehenga.webp', 'white-patchwork-detail.webp'), stock: SIZES(2, 5, 7, 5, 2)
  },
  {
    slug: 'midnight-ajrakh-halter-set', name: 'Midnight Ajrakh Halter Set', category: 'Skirt & Choli Sets', collection: 'Noir Edit',
    price: 6490, compare_at: null, badge: '', featured: 0, sort: 5,
    tagline: 'A black maxi skirt with a striped Ajrakh hem and mirror-work belt.',
    description: 'A voluminous black skirt banded with cream stripes and an Ajrakh-print hem, topped with a high-neck red Ajrakh halter choli and a diamond mirror-work waistband. Easy to wear, hard to ignore.',
    details: ['Full-flare black skirt with striped Ajrakh hem', 'High-neck halter choli', 'Diamond mirror-work waistband', 'Gold-ribbon waist trim', 'Made-to-measure alterations available'],
    includes: ['Skirt', 'Choli'], care: 'Dry clean recommended.',
    colors: ['Black & Madder'], images: IMG('black-ajrakh-set.webp'), stock: SIZES(3, 6, 8, 6, 3)
  },
  {
    slug: 'hara-bandhani-satin-lehenga', name: 'Hara Bandhani Satin Lehenga', category: 'Lehenga Sets', collection: 'Festive Brights',
    price: 7490, compare_at: 8490, badge: 'New', featured: 1, sort: 6,
    tagline: 'Mint satin that twirls, a rani-pink band and a bandhani dupatta.',
    description: 'A full-flare mint-green satin lehenga cut on a wide circle, so it opens beautifully when you spin. A rani-pink satin band edged in silver sequin lace runs through the skirt, matched with a pink pin-tuck halter choli and a hand-tied bandhani dupatta with a woven gold pallu and lace trim.',
    details: ['Full-circle satin skirt with rani-pink band', 'Silver sequin lace borders', 'Pin-tuck halter choli with lace yoke', 'Bandhani dupatta with zari pallu', 'Made-to-measure alterations available'],
    includes: ['Lehenga skirt', 'Choli', 'Dupatta'], care: 'Dry clean only. Steam on low; do not iron directly on lace.',
    colors: ['Mint & Rani Pink'], images: IMG('hara-satin-1.webp'), stock: SIZES(2, 4, 6, 4, 2)
  },
  {
    slug: 'safed-patchwork-mini-set', name: 'Safed Patchwork Mini Set', category: 'Kids', collection: 'Twinning',
    price: 3490, compare_at: null, badge: 'Twinning', featured: 0, sort: 8, twin: 'safed-patchwork-lehenga-set',
    tagline: 'The little one\u2019s match to our Safed Patchwork set.',
    description: 'A mini version of our Safed Patchwork lehenga for girls: a soft white cotton skirt with Ajrakh patches, a printed Ajrakh choli and a light tasselled dupatta. Pair it with the Safed Patchwork Lehenga Set and save on both.',
    details: ['Soft cotton skirt with elastic-back waist', 'Ajrakh-print sleeveless choli', 'Light dupatta with tassels', 'Comfortable lining for little ones', 'Free length adjustment'],
    includes: ['Lehenga skirt', 'Choli', 'Dupatta'], care: 'Gentle hand wash in cold water. Wash the dupatta separately.',
    colors: ['Ivory White'], images: IMG('white-patchwork-lehenga.webp'), stock: KIDS(3, 4, 4, 4, 3, 2)
  },
  {
    slug: 'rani-pink-tiered-anarkali', name: 'Rani Pink Tiered Anarkali', category: 'Anarkali', collection: 'Festive Anarkali',
    price: 12490, compare_at: null, badge: 'New', featured: 1, sort: 0,
    tagline: 'Rani pink in soft chanderi, edged in gold, finished in pearl.',
    description: 'A tiered, floor-length anarkali in rani-pink chanderi, each tier edged with fine gold lace. The scooped neckline carries gold gota and a fringe of pearl drops, and the half sleeves are hand-embroidered with bands of zari vines, gota and kundan, ending in a hem of hanging pearls.',
    details: ['Tiered flared skirt with gold lace edging', 'Scooped neckline with gota and pearl-drop fringe', 'Half sleeves hand-embroidered in zari, gota and kundan', 'Tie-up back with tassel', 'Made-to-measure alterations available'],
    includes: ['Anarkali dress'], care: 'Dry clean only. Store folded in muslin; do not iron directly on embroidery or pearls.',
    colors: ['Rani Pink'], images: IMG('pink-anarkali-full.jpg', 'pink-anarkali-neckline.jpg', 'pink-anarkali-sleeve.jpg'), stock: SIZES(2, 4, 6, 4, 2)
  },
  {
    slug: 'neel-moti-pearl-blouse', name: 'Neel Moti Pearl Blouse', category: 'Blouses', collection: 'Handwork Edit',
    price: 5990, compare_at: null, badge: 'New', featured: 0, sort: 2,
    tagline: 'Powder-blue, beaded stripe by stripe in pearl and glass.',
    description: 'A fitted, strappy blouse in powder blue, hand-beaded all over in a diamond pattern of pearls and silver glass beads. The pattern meets in a concentric diamond at the centre of the bust and back, and the back hem is finished with a row of larger hanging pearls.',
    details: ['All-over hand-beaded pearl and glass-bead diamond pattern', 'Sweetheart neckline with adjustable straps', 'Pearl-drop hem at the back', 'Structured, lined bodice', 'Made-to-measure alterations available'],
    includes: ['Blouse'], care: 'Dry clean only. Store flat in muslin; do not iron directly on beadwork.',
    colors: ['Powder Blue'], images: IMG('pearl-blouse-front.jpg', 'pearl-blouse-back.jpg'), stock: SIZES(2, 4, 6, 4, 2)
  }
];

const COUPONS = {
  KUMUD10: { type: 'percent', value: 10, min: 0, label: '10% off your order' },
  WELCOME500: { type: 'flat', value: 500, min: 5000, label: '₹500 off orders above ₹5,000' },
  FREESHIP: { type: 'ship', value: 0, min: 0, label: 'Free shipping' }
};

function insertProduct(p) {
  db.prepare(`INSERT INTO products(slug,name,category,collection,price,compare_at,tagline,description,details,includes,care,colors,stock,images,badge,featured,sort,twin_slug)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(p.slug, p.name, p.category, p.collection, p.price, p.compare_at, p.tagline, p.description,
    JSON.stringify(p.details), JSON.stringify(p.includes), p.care, JSON.stringify(p.colors), JSON.stringify(p.stock), JSON.stringify(p.images),
    p.badge, p.featured, p.sort, p.twin || '');
}

// Lookbook stories: hotspot x/y are percentages of the image; slug links to a product.
const LOOKS = [
  { id: 'twirl', title: 'The Twirl', kicker: 'Festive Brights', image: '/assets/lookbook/look-gunnu-twirl.webp', w: 1024, h: 1536,
    text: 'Mint satin cut on a full circle \u2014 one spin and the whole skirt opens like a flower.',
    spots: [{ x: 50, y: 36, slug: 'hara-bandhani-satin-lehenga', label: 'Pin-tuck halter choli' }, { x: 45, y: 74, slug: 'hara-bandhani-satin-lehenga', label: 'Full-circle satin skirt' }] },
  { id: 'patchwork', title: 'In the Details', kicker: 'Ajrakh Edit', image: '/assets/lookbook/ajrakh-patchwork.webp', w: 1080, h: 1439,
    text: 'Ajrakh-print halter choli and tasselled dupatta over soft white cotton, patched with hand block-printed squares.',
    spots: [{ x: 52, y: 32, slug: 'safed-patchwork-lehenga-set', label: 'Ajrakh halter choli' }, { x: 54, y: 69, slug: 'safed-patchwork-lehenga-set', label: 'Patchwork skirt' }] },
  { id: 'garba', title: 'Garba Night', kicker: 'Garba Nights', image: '/assets/lookbook/garba-night.webp', w: 1080, h: 1440,
    text: 'Block-printed black skirts, Ajrakh dupattas and gold-striped hems — made for garba nights and the friends who share them.',
    spots: [] },
  { id: 'anarkali', title: 'Rani Pink Anarkali', kicker: 'Festive Anarkali', image: '/assets/lookbook/pink-anarkali-full.jpg', w: 768, h: 1024,
    text: 'A tiered rani-pink anarkali in soft chanderi, each tier edged with a fine gold lace — it floats and swirls with every step.',
    spots: [] },
  { id: 'neckline', title: 'Pearl & Zari Neckline', kicker: 'Hand Embroidery', image: '/assets/lookbook/pink-anarkali-neckline.jpg', w: 768, h: 1024,
    text: 'A scooped neckline finished with gold gota and a fringe of tiny pearl drops, matched by zari-striped sleeves.',
    spots: [] },
  { id: 'sleeve', title: 'The Sleeve Detail', kicker: 'Zari & Kundan', image: '/assets/lookbook/pink-anarkali-sleeve.jpg', w: 472, h: 1024,
    text: 'Bands of zari vines, gold gota and kundan work, ending in a hem of hanging pearl drops — stitched by hand, stitch by stitch.',
    spots: [] }
];

const SETTING_DEFAULTS = { whatsapp: process.env.WHATSAPP_NUMBER || '', twinningPercent: '10',
  // GST (India, apparel): 5% on items priced up to the threshold, 18% above it; shipping at 18%. Defaults only — confirm the rates with your accountant and change them in Settings.
  gstLowPercent: '5', gstHighPercent: '18', gstThreshold: '2500' };
for (const [k, v] of Object.entries(SETTING_DEFAULTS)) db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)').run(k, v);
const getSetting = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value ?? SETTING_DEFAULTS[k] ?? '';
const setSetting = (k, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

function seed() {
  const hasProducts = db.prepare('SELECT COUNT(*) c FROM products').get().c;
  if (!hasProducts) {
    for (const p of PRODUCTS) insertProduct(p);
    const rv = db.prepare('INSERT INTO reviews(product_id,author,rating,title,body) VALUES((SELECT id FROM products WHERE slug=?),?,?,?,?)');
    rv.run('neel-indigo-tassel-lehenga', 'Ananya R.', 5, 'Looks like a dream in person', 'The ombré is even prettier than the photos and the tassels move beautifully when you twirl. The fit adjustment was done in two days.');
    rv.run('neel-indigo-tassel-lehenga', 'Meera S.', 5, 'Wore it to a sangeet', 'So many compliments. The dupatta drapes really well and is light enough to dance in.');
    rv.run('surkh-ajrakh-lehenga-set', 'Pooja K.', 5, 'Rich colours', 'Deep, earthy red with great print detail. Very comfortable for a full evening.');
    rv.run('surkh-ajrakh-lehenga-set', 'Divya M.', 4, 'Lovely, size up if in between', 'Beautiful print and finishing. I would size up in the choli if you are between sizes.');
    rv.run('safed-patchwork-lehenga-set', 'Riya T.', 5, 'Perfect for Navratri', 'Light, flowy and the patches are such a fun detail. Got so many questions about where it is from.');
    rv.run('noir-bagh-blockprint-lehenga', 'Sana H.', 5, 'Elegant evening wear', 'The mirror waistband and sequin dupatta make it feel special without being heavy.');
  }
  const adminEmail = (process.env.ADMIN_EMAIL || 'admin@kumudboutique.com').toLowerCase();
  if (!db.prepare('SELECT 1 FROM users WHERE email=?').get(adminEmail)) {
    // In production never fall back to the password published in the README: generate one and print it once.
    let adminPw = process.env.ADMIN_PASSWORD;
    if (!adminPw && process.env.NODE_ENV === 'production') { adminPw = crypto.randomBytes(15).toString('base64url'); console.log(`[security] ADMIN_PASSWORD not set. Generated a one-time admin password for ${adminEmail}: ${adminPw}  (change it after signing in)`); }
    const { salt, hash } = hashPassword(adminPw || 'Admin@12345');
    db.prepare("INSERT INTO users(name,email,salt,hash,role) VALUES('The Kumud Boutique Admin',?,?,?, 'admin')").run(adminEmail, salt, hash);
  }
}
seed();
const RETIRED_IMAGES = ['twinning-patchwork-1.webp', 'hara-satin-2.webp'];
// catalogue upgrades for existing databases: add new pieces, link twins, append new photos (stock and prices are left alone)
for (const p of PRODUCTS) {
  const row = db.prepare('SELECT id,images,twin_slug FROM products WHERE slug=?').get(p.slug);
  if (!row) { insertProduct(p); continue; }
  if (p.twin && !row.twin_slug) db.prepare('UPDATE products SET twin_slug=? WHERE id=?').run(p.twin, row.id);
  let have = JSON.parse(row.images);
  // retired photos: drop them from existing databases, falling back to the catalogue photos if nothing is left
  const kept = have.filter(i => !RETIRED_IMAGES.some(r => i.endsWith(r)));
  if (kept.length !== have.length) { have = kept.length ? kept : p.images; db.prepare('UPDATE products SET images=? WHERE id=?').run(JSON.stringify(have), row.id); }
  const add = p.images.filter(i => !have.includes(i));
  if (add.length && have.every(i => p.images.includes(i))) db.prepare('UPDATE products SET images=? WHERE id=?').run(JSON.stringify(p.images), row.id);
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

module.exports = { db, DB_FILE, tidyRow, tx,hashPassword, COUPONS, LOOKS, getSetting, setSetting };
