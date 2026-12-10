'use strict';
// Courier shipments: the admin records courier, tracking number, dispatch date and the courier's official tracking page;
// the customer sees them on their own order and opens the courier's site. No courier APIs, polling or live events here:
// the courier's website stays the source of truth for scans and delivery status.
const express = require('express');
const { db, tx, getSetting, setSetting } = require('./db');
const S = require('./security');
const T = require('./tracking');
const L = require('./lifecycle');
const N = require('./notify');

const { Denied, audit, needUser, needPerm, logEvent } = S;
const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const bad = (m, field) => new Denied(400, m, { field });

/* ---------- courier configuration ---------- */
// Defaults point at each courier's OFFICIAL tracking page, checked on 10 Dec 2026:
//   India Post — the tracking form is on the home page (the old trackconsignment.aspx page returned 502).
//   DTDC — dtdc.com/track (dtdc.in now redirects to dtdc.com).   Blue Dart — bluedart.com/tracking.
//   Delhivery — delhivery.com/tracking loads ("Delhivery Tracking") but renders with JavaScript, so the form itself was not seen.
// No query parameters are invented: the customer copies the number and pastes it on the courier's page.
// Admins can edit the list in Admin → Settings → Couriers (stored in the `couriers` setting).
const DEFAULT_COURIERS = [
  { code: 'indiapost', name: 'India Post', url: 'https://www.indiapost.gov.in/', domains: ['indiapost.gov.in'] },
  { code: 'dtdc', name: 'DTDC', url: 'https://www.dtdc.com/track', domains: ['dtdc.com', 'dtdc.in'] },
  { code: 'bluedart', name: 'Blue Dart', url: 'https://www.bluedart.com/tracking', domains: ['bluedart.com'] },
  { code: 'delhivery', name: 'Delhivery', url: 'https://www.delhivery.com/tracking', domains: ['delhivery.com'] }
];
const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const cleanDomains = list => [...new Set((Array.isArray(list) ? list : String(list || '').split(/[\s,]+/)).map(d => String(d).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')).filter(d => DOMAIN_RE.test(d)))];
const hostAllowed = (host, domains) => domains.some(d => host === d || host.endsWith('.' + d));

// Returns the normalised URL, or null if it is not an https page on one of `domains`.
function safeUrl(raw, domains) {
  const s = str(raw, 1000); if (!s) return null;
  let u; try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;   // rejects javascript:, data:, file:, http:, credentials, odd ports
  if (!hostAllowed(u.hostname.toLowerCase(), domains)) return null;
  return u.href.length <= 1000 ? u.href : null;
}

const slug = s => str(s, 60).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
// One courier entry, or null if any part is unsafe. The tracking page must sit on one of the courier's own domains.
function parseCourier(c) {
  if (!c || typeof c !== 'object') return null;
  const domains = cleanDomains(c.domains), name = str(c.name, 100), code = slug(c.code) || slug(name), url = safeUrl(c.url, domains);
  return code && code !== 'other' && name.length >= 2 && domains.length && url ? { code, name, url, domains } : null;
}
function couriers() {
  const raw = getSetting('couriers');
  if (raw) {
    try { const parsed = JSON.parse(raw).map(parseCourier).filter(Boolean); if (parsed.length) return parsed; } catch { /* bad JSON in settings: keep the defaults */ }
  }
  return DEFAULT_COURIERS;
}
// Validates a whole list sent from Admin → Settings; throws a message naming the first bad row.
function readCourierList(list) {
  if (!Array.isArray(list) || !list.length) throw bad('Keep at least one courier.', 'couriers');
  if (list.length > 30) throw bad('Up to 30 couriers can be listed.', 'couriers');
  const out = [];
  list.forEach((c, i) => {
    const name = str(c && c.name, 100) || `row ${i + 1}`, domains = cleanDomains(c && c.domains);
    if (!domains.length) throw bad(`${name}: enter the courier’s website domain, e.g. delhivery.com.`, 'couriers');
    const p = parseCourier(c);
    if (!p) throw bad(`${name}: the tracking page must be an https:// address on ${domains.join(' or ')}.`, 'couriers');
    if (out.some(x => x.code === p.code)) throw bad(`${p.name} is listed twice.`, 'couriers');
    out.push(p);
  });
  return out;
}
// Courier sites an admin may link to under "Other": every configured courier's domains, plus extras from Settings / env.
const approvedDomains = () => [...new Set([...couriers().flatMap(c => c.domains), ...cleanDomains(getSetting('courierDomains')), ...cleanDomains(process.env.COURIER_DOMAINS)])];

/* ---------- reading ---------- */
const active = orderId => db.prepare('SELECT s.*, cu.name created_by_name, uu.name updated_by_name FROM order_shipments s LEFT JOIN users cu ON cu.id=s.created_by LEFT JOIN users uu ON uu.id=s.updated_by WHERE s.order_id=? AND s.active=1').get(orderId);
// What the customer sees: no staff names or internal ids.
const customerShape = s => (s ? { courierName: s.courier_name, trackingNumber: s.tracking_number, trackingUrl: s.tracking_url, dispatchDate: s.dispatch_date, updatedAt: s.updated_at } : null);
const adminShape = s => (s ? { ...customerShape(s), id: s.id, courierCode: s.courier_code, createdAt: s.created_at, createdBy: s.created_by_name || '', updatedBy: s.updated_by_name || '' } : null);
const forCustomer = orderId => customerShape(active(orderId));
// Change history for staff, from the audit log (who, when, what changed).
const history = number => db.prepare("SELECT ts, actor_email actor, action, detail FROM audit_log WHERE target=? AND action IN ('shipment.create','shipment.update') ORDER BY id DESC LIMIT 20").all(number)
  .map(r => ({ at: new Date(r.ts).toISOString(), actor: r.actor, action: r.action === 'shipment.create' ? 'Added' : 'Changed', detail: r.detail }));
const forAdmin = orderId => { const s = adminShape(active(orderId)); if (s) s.history = history(db.prepare('SELECT number FROM orders WHERE id=?').get(orderId).number); return s; };

/* ---------- customer notifications ---------- */
// In-app + email/SMS/WhatsApp (each channel only if configured). Includes the courier link so the customer can track at once.
function notifyShipment(o, s, headline) {
  const body = `${s.courierName} · tracking no. ${s.trackingNumber} · dispatched ${s.dispatchDate}`;
  if (o.user_id) db.prepare('INSERT INTO customer_notifications(user_id,order_number,title,body,ts) VALUES(?,?,?,?,?)').run(o.user_id, o.number, `${headline} · ${o.number}`, body, Date.now());
  N.orderUpdate({ number: o.number, trackingId: o.tracking_id, email: o.email, phone: o.phone }, headline,
    [`Courier: ${s.courierName}`, `Tracking number: ${s.trackingNumber}`, `Dispatched: ${s.dispatchDate}`, `Track it on ${s.courierName}’s website (paste the tracking number if asked): ${s.trackingUrl}`].join('\n'));
}

/* ---------- validation ---------- */
const TRACKING_NO_RE = /^[A-Za-z0-9][A-Za-z0-9\-/ ]{3,149}$/;
// Tracking-number formats we are sure of, keyed by courier code. Only these are enforced; other couriers accept any sensible number.
//   India Post: 13 characters, 2 letters + 9 digits + 2 letters (e.g. EE123456789IN) — the site only enables "Track" for this shape.
//   Blue Dart: 8–11 digit waybill (Blue Dart's own tracking page).
const FORMATS = {
  indiapost: { re: /^[A-Z]{2}\d{9}[A-Z]{2}$/, example: 'EE123456789IN', hint: 'India Post numbers have 13 characters: 2 letters, 9 digits, 2 letters — e.g. EE123456789IN.' },
  bluedart: { re: /^\d{8,11}$/, example: '79034111122', hint: 'Blue Dart waybill numbers are 8 to 11 digits — e.g. 79034111122.' }
};
const formatOf = code => (FORMATS[code] ? { example: FORMATS[code].example, hint: FORMATS[code].hint, pattern: FORMATS[code].re.source } : null);
const isoDay = d => d.toISOString().slice(0, 10);
function readShipment(b, o) {
  const code = str(b.courierCode, 30).toLowerCase(), list = couriers();
  let courierName, trackingUrl;
  if (code === 'other') {
    courierName = str(b.courierName, 100);
    if (courierName.length < 2) throw bad('Enter the courier’s name.', 'courierName');
    if (!str(b.trackingUrl, 1000)) throw bad('Enter the courier’s official tracking page (https://…).', 'trackingUrl');
    trackingUrl = safeUrl(b.trackingUrl, approvedDomains());
    if (!trackingUrl) throw bad('Use the courier’s official https:// tracking page. Only approved courier websites are allowed — an admin can add one under Settings → Approved courier websites.', 'trackingUrl');
  } else {
    const c = list.find(x => x.code === code);
    if (!c) throw bad('Choose a courier.', 'courierCode');
    courierName = c.name;
    trackingUrl = str(b.trackingUrl, 1000) ? safeUrl(b.trackingUrl, c.domains) : c.url;
    if (!trackingUrl) throw bad(`The tracking page must be an https:// page on ${c.name}’s own website (${c.domains.join(', ')}).`, 'trackingUrl');
  }
  const fmt = FORMATS[code];
  // Couriers with a known format: drop spaces and capitalise (how their own sites expect it). Others: kept exactly as entered.
  const trackingNumber = fmt ? str(b.trackingNumber, 150).replace(/\s+/g, '').toUpperCase() : str(b.trackingNumber, 150).replace(/\s+/g, ' ');
  if (!trackingNumber) throw bad('Enter the tracking / consignment number.', 'trackingNumber');
  if (fmt && !fmt.re.test(trackingNumber)) throw bad(`That is not a valid ${courierName} number. ${fmt.hint}`, 'trackingNumber');
  if (!TRACKING_NO_RE.test(trackingNumber)) throw bad('The tracking number can only contain letters, digits, hyphens, slashes and spaces (4–150 characters).', 'trackingNumber');
  const dispatchDate = str(b.dispatchDate, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dispatchDate) || isoDay(new Date(dispatchDate + 'T00:00:00Z')) !== dispatchDate) throw bad('Enter the dispatch date.', 'dispatchDate');
  if (dispatchDate > isoDay(new Date(Date.now() + 86400000))) throw bad('The dispatch date cannot be in the future.', 'dispatchDate');
  if (dispatchDate < String(o.created_at).slice(0, 10)) throw bad('The dispatch date cannot be before the order was placed.', 'dispatchDate');
  return { courierCode: code, courierName, trackingNumber, trackingUrl, dispatchDate };
}

// Statuses at which the parcel is already with (or back from) the courier: saving details there does not change the status.
const AFTER_DISPATCH = ['shipped', 'in_transit', 'out_for_delivery', 'delivery_failed', 'delivered', 'return_requested', 'return_approved', 'returned'];

function build() {
  const router = express.Router();
  const O = needPerm('orders'), ADMIN = needPerm('*');   // anyone on orders may read; only admins add or change shipments
  const findOrder = (req, res, next) => {
    const o = T.row(str(req.params.number, 30).toUpperCase());
    if (!o) return next(new Denied(404, 'Order not found'));
    req.order = o; next();
  };

  router.get('/admin/couriers', O, (req, res) => res.json({ couriers: couriers().map(c => ({ ...c, format: formatOf(c.code) })), approvedDomains: approvedDomains(), defaults: DEFAULT_COURIERS }));
  router.put('/admin/couriers', ADMIN, (req, res, next) => {
    try {
      const list = readCourierList(req.body.couriers), before = couriers().map(c => c.name).join(', ');
      setSetting('couriers', JSON.stringify(list));
      audit(req, 'couriers.update', 'couriers', `${before} → ${list.map(c => c.name).join(', ')}`);
      res.json({ couriers: couriers(), approvedDomains: approvedDomains() });
    } catch (e) { next(e); }
  });

  // Create: first dispatch. Moves the order to "Shipped" when the lifecycle allows it.
  router.post('/admin/orders/:number/shipment', ADMIN, findOrder, (req, res, next) => {
    try {
      const o = req.order;
      if (active(o.id)) throw new Denied(409, 'This order already has shipment details. Edit them instead.');
      const toShip = !AFTER_DISPATCH.includes(o.status);
      if (toShip && !L.allowed(o, 'shipped')) {
        if (!L.isCod(o) && o.payment_status !== 'paid' && !['cancelled', 'refund_processing', 'refunded'].includes(o.status)) throw bad('Payment has not been confirmed yet, so this order cannot be shipped.');
        throw bad(`An order that is "${T.LABEL[o.status]}" cannot be shipped.`);
      }
      const s = readShipment(req.body, o);
      tx(() => {
        db.prepare('INSERT INTO order_shipments(order_id,courier_code,courier_name,tracking_number,tracking_url,dispatch_date,created_by,updated_by) VALUES(?,?,?,?,?,?,?,?)')
          .run(o.id, s.courierCode, s.courierName, s.trackingNumber, s.trackingUrl, s.dispatchDate, req.user.id, req.user.id);
        db.prepare('UPDATE orders SET carrier=?, tracking_no=? WHERE id=?').run(s.courierName, s.trackingNumber, o.id);   // older screens and admin search read these
        if (!toShip) db.prepare('INSERT INTO order_events(order_id,status,note) VALUES(?,?,?)').run(o.id, o.status, `Shipping details: ${s.courierName} · ${s.trackingNumber}`);
      });
      if (toShip) T.setStatus(T.row(o.number), 'shipped', { note: `Dispatched via ${s.courierName} · tracking no. ${s.trackingNumber}`, notify: false });
      if (req.body.notify !== false) notifyShipment(T.row(o.number), s, 'Your order has shipped');
      audit(req, 'shipment.create', o.number, `${s.courierName} ${s.trackingNumber} ${s.dispatchDate}`);
      res.status(201).json({ shipment: forAdmin(o.id), status: T.row(o.number).status });
    } catch (e) { next(e); }
  });

  // Edit: corrections or a re-dispatch. Never changes the order status; every change is audited and shown in the order history.
  router.put('/admin/orders/:number/shipment', ADMIN, findOrder, (req, res, next) => {
    try {
      const o = req.order, cur = active(o.id);
      if (!cur) throw new Denied(404, 'This order has no shipment details yet.');
      if (o.status === 'refunded' || o.status === 'cancelled') throw bad(`An order that is "${T.LABEL[o.status]}" cannot be changed.`);
      const s = readShipment(req.body, o);
      const changed = ['courierCode', 'courierName', 'trackingNumber', 'trackingUrl', 'dispatchDate'].filter(k => s[k] !== cur[k.replace(/[A-Z]/g, m => '_' + m.toLowerCase())]);
      if (changed.length) {
        tx(() => {
          db.prepare("UPDATE order_shipments SET courier_code=?,courier_name=?,tracking_number=?,tracking_url=?,dispatch_date=?,updated_by=?,updated_at=datetime('now') WHERE id=?")
            .run(s.courierCode, s.courierName, s.trackingNumber, s.trackingUrl, s.dispatchDate, req.user.id, cur.id);
          db.prepare('UPDATE orders SET carrier=?, tracking_no=? WHERE id=?').run(s.courierName, s.trackingNumber, o.id);
          db.prepare('INSERT INTO order_events(order_id,status,note) VALUES(?,?,?)').run(o.id, o.status, `Shipping details updated: ${s.courierName} · ${s.trackingNumber}`);
        });
        audit(req, 'shipment.update', o.number, `${cur.courier_name} ${cur.tracking_number} ${cur.dispatch_date} → ${s.courierName} ${s.trackingNumber} ${s.dispatchDate}`);
        if (req.body.notify === true) notifyShipment(T.row(o.number), s, 'Shipping details updated');
      }
      res.json({ shipment: forAdmin(o.id), status: o.status, changed });
    } catch (e) { next(e); }
  });

  // Customer: only the signed-in owner of the order. Anyone else gets the same 404 as a missing order.
  router.get('/account/orders/:number/shipment', needUser, (req, res, next) => {
    const o = T.row(str(req.params.number, 30).toUpperCase());
    if (!o || o.user_id !== req.user.id) {
      logEvent('forbidden', 'info', req, { detail: `shipment access denied ${String(req.params.number).slice(0, 30)}` });
      return next(new Denied(404, 'Order not found.'));
    }
    res.json({ number: o.number, status: o.status, shipment: forCustomer(o.id) });
  });

  return router;
}

module.exports = { build, FORMATS, couriers, readCourierList, approvedDomains, safeUrl, cleanDomains, forCustomer, forAdmin, DEFAULT_COURIERS };
