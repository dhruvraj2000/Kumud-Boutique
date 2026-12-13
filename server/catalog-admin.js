'use strict';
// New designs added from Admin → Products. Photos live in the database (Vercel has no permanent disk) and are
// served from /media/:key. The browser shrinks each photo to a JPEG before uploading it.
const crypto = require('crypto');
const express = require('express');
const { db } = require('./db');
const SEC = require('./security');

db.exec(`CREATE TABLE IF NOT EXISTS product_images(key TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')))`);

const MAX_BYTES = 500 * 1024, MAX_PHOTOS = 5;
const SIZES = ['XS', 'S', 'M', 'L', 'XL'], KIDS_SIZES = ['2Y', '4Y', '6Y', '8Y', '10Y', '12Y'];
const bad = (message, field) => Object.assign(new Error(message), { status: 400, field });
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Public photo. A key is never reused, so browsers and Vercel's CDN may keep it for good.
function media(req, res, next) {
  const row = /^[a-f0-9]{32}$/.test(req.params.key) && db.prepare('SELECT data FROM product_images WHERE key=?').get(req.params.key);
  if (!row) return next(Object.assign(new Error('Not found'), { status: 404 }));
  res.set('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable').type('image/jpeg').send(Buffer.from(row.data, 'base64'));
}

function readProduct(b) {
  const name = str(b.name, 100), category = str(b.category, 60), price = Math.round(Number(b.price));
  if (name.length < 3) throw bad('Enter the design name (at least 3 letters).', 'name');
  if (!category) throw bad('Choose or type a category.', 'category');
  if (!(price >= 1 && price <= 1000000)) throw bad('Enter the price in rupees.', 'price');
  const compareAt = b.compareAt ? Math.round(Number(b.compareAt)) : null;
  if (compareAt !== null && !(compareAt > price)) throw bad('The old price must be higher than the price, or left empty.', 'compareAt');
  const images = Array.isArray(b.images) ? b.images : [];
  const stored = url => typeof url === 'string' && /^\/media\/[a-f0-9]{32}$/.test(url) && db.prepare('SELECT 1 FROM product_images WHERE key=?').get(url.slice(7));
  if (!images.length || images.length > MAX_PHOTOS || !images.every(stored)) throw bad(`Add 1 to ${MAX_PHOTOS} photos.`, 'images');
  const stock = {};
  for (const size of category === 'Kids' ? KIDS_SIZES : SIZES) stock[size] = Math.min(999, Math.max(0, Math.floor(Number(b.stock && b.stock[size]) || 0)));
  if (!Object.values(stock).some(n => n > 0)) throw bad('Enter how many pieces you have in at least one size.', 'stock');
  return {
    name, category, price, compareAt, images, stock,
    collection: str(b.collection, 60) || 'New Arrivals', tagline: str(b.tagline, 160), description: str(b.description, 2000), care: str(b.care, 300),
    colors: str(b.colors, 200).split(',').map(c => c.trim()).filter(Boolean)
  };
}

const freeSlug = name => {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'design';
  let slug = base;
  for (let i = 2; db.prepare('SELECT 1 FROM products WHERE slug=?').get(slug); i++) slug = `${base}-${i}`;
  return slug;
};

function build({ shapeProduct }) {
  const router = express.Router(), STAFF = SEC.needPerm('products');

  router.post('/admin/product-images', STAFF, (req, res, next) => {
    const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(req.body.data || ''));
    const bytes = m && Buffer.from(m[1], 'base64');
    if (!bytes || bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return next(bad('That file is not a photo we can use. Choose a JPG or PNG picture.', 'images'));
    if (bytes.length > MAX_BYTES) return next(bad('That photo is too large. Choose a smaller one.', 'images'));
    const key = crypto.randomBytes(16).toString('hex');
    db.prepare('INSERT INTO product_images(key,data) VALUES(?,?)').run(key, bytes.toString('base64'));
    res.status(201).json({ url: '/media/' + key });
  });

  router.post('/admin/products', STAFF, (req, res, next) => {
    try {
      const p = readProduct(req.body), slug = freeSlug(p.name);
      const sort = db.prepare('SELECT COALESCE(MIN(sort),0)-1 AS s FROM products').get().s;   // newest first
      db.prepare(`INSERT INTO products(slug,name,category,collection,price,compare_at,tagline,description,details,includes,care,colors,stock,images,badge,featured,sort)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(slug, p.name, p.category, p.collection, p.price, p.compareAt, p.tagline, p.description, '[]', '[]', p.care,
        JSON.stringify(p.colors), JSON.stringify(p.stock), JSON.stringify(p.images), 'New', 1, sort);
      SEC.audit(req, 'product.create', slug, `${p.name} ₹${p.price}`);
      res.status(201).json({ product: shapeProduct(db.prepare('SELECT * FROM products WHERE slug=?').get(slug)) });
    } catch (e) { next(e); }
  });
  return router;
}

module.exports = { build, media };
