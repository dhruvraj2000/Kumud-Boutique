# The Kumud Boutique — storefront

Premium handblock-print fashion e-commerce site (Node.js + SQLite, vanilla JS front end).

## Run
```
npm install
npm start          # http://localhost:3000
npm test           # 20 API checks (in-memory database)
```
Requires Node 22.13+ (uses built-in `node:sqlite`). The database is created on first run in `data/kumud.db`.

## Accounts
- Admin (local development only): `admin@kumudboutique.com` / `Admin@12345`. In production set `ADMIN_EMAIL` / `ADMIN_PASSWORD` before first run (if unset, a random password is generated and printed once). Admins must enable 2-factor sign-in under **Admin → Security**.
- Staff roles: add managers and delivery partners under Admin → Security → Team. See [docs/SECURITY.md](docs/SECURITY.md) for security, Google Maps, order tracking, backups and DDoS guidance.
- Admin panel: `#/admin` (orders + status/tracking, stock & prices, enquiries).

## Coupons
`KUMUD10` (10%), `WELCOME500` (₹500 off ₹5,000+), `FREESHIP`.

## Product photos
Originals are in `raw/`. From the project root, `python tools/cutout.py` (rembg) cuts the background into `cutouts/`, then `python tools/compose.py` places each piece on a pure-white 1200×1500 canvas (shared scale and floor line) into `public/assets/products/`.
`raw/` holds 5 outfits; two photos are duplicates (`11.23.08` = `11.23.08 (1)`, and `11.23.07` ≈ `11.23.07 (2)`), so they are not used. More angles or new outfits can be added to `MAP` in `tools/compose.py`.

## Notes
- Product names, descriptions, prices and stock are placeholders — edit in `server/db.js` (before first run) or via the admin panel.
- Online payments (UPI/card) are simulated; no card data is stored. Replace with a real gateway (e.g. Razorpay) before going live.
- `legacy/` holds the previous one-page site.
- Contact details (shown on the contact page, footer and mobile menu): kumudgunjankumawat@gmail.com · +91 77425 84375 · Dewali, Udaipur. WhatsApp uses the same number (Admin → Settings).

## Adding new designs
In **Admin → Products → Add new design**, add up to 5 photos, name, price, category, stock by size and an optional description. Photos are shrunk in the browser, stored in the database and served from `/media/…`, so this also works on Vercel. New designs appear first in the shop with a **New** badge. To hide one, untick **Live** and save.

## Courier shipment tracking
In **Admin → Orders → Manage → Shipment**, an admin chooses the courier, enters the tracking/consignment number and dispatch date, and saves. The order moves to **Shipped** when the lifecycle allows it, and the customer is told (in-app, plus email/SMS/WhatsApp where configured) with the courier's tracking link. Customers see the courier, number and dispatch date under **Account → Orders** and on the order page, with **Copy tracking ID** and **Track package** (opens the courier's own website in a new tab). There is no courier API or live tracking: the courier's site shows the scans.
- **Who can change it:** admins only. Managers can see shipment details but not add or edit them (the old courier fields on the status form are admin-only too).
- **Couriers:** edit the list in **Admin → Settings → Couriers** (name, website domain, tracking page). Each tracking page must be an `https://` page on that courier's own domain. Extra sites for "Other" go in **Approved courier websites** (or the `COURIER_DOMAINS` env var).
- **Default tracking pages** (checked 10 Dec 2026): India Post `indiapost.gov.in` (form on the home page), DTDC `dtdc.com/track`, Blue Dart `bluedart.com/tracking`, Delhivery `delhivery.com/tracking` (page loads; its form needs JavaScript, so it could not be seen by the checker).
- **Number formats:** India Post numbers must be 13 characters (2 letters, 9 digits, 2 letters, e.g. `EE123456789IN`) and Blue Dart waybills 8–11 digits; spaces are removed and letters capitalised for these. Other couriers accept any number as entered.
- **History:** every save is in the audit log, the order history, and the "Change history" list on the admin shipment card. Editing details can optionally notify the customer.
- **Android app:** shows the website, so it gets this feature on the next website deploy. External links open in the phone's browser.
- **API:** `POST`/`PUT /api/admin/orders/:number/shipment` (admin), `GET`/`PUT /api/admin/couriers`, `GET /api/account/orders/:number/shipment` (signed-in owner only).

## Features added in v2
- **Lookbook** (`#/lookbook`): editorial model shots with tappable hotspots that open a mini product card (bottom sheet on phones). Stories and hotspot positions live in `LOOKS` in `server/db.js`.
- **Mother & daughter twinning** (`#/twinning`): kids sizes 2Y–12Y, pair builder, and an automatic pair discount (default 10%) when a set and its linked twin (`twin` in the seed data) are in the bag.
- **WhatsApp**: floating chat button, "Ask about this piece" on product pages (includes the chosen size) and "Order on WhatsApp" in the bag. Set the number in **Admin → Settings** (or the `WHATSAPP_NUMBER` env var before first run). Hidden until a number is set.
- **Made-to-measure**: customers save bust/waist/hip etc. under **Account → Measurements**, then pick saved / new measurements / standard size at checkout. Measurements are stored on the order and shown to the atelier in **Admin → Orders**.
- Existing databases are upgraded automatically on start (new tables/columns, new products; stock and prices you edited are kept).

## Model photos
Originals in `raw/lifestyle/`. `python tools/cutout_people.py` and `python tools/cutout_people.py u2net_human_seg` make person cutouts; `python tools/lifestyle.py` combines both masks, removes leftovers (statue, bench, sky), and places each look on a studio backdrop (`public/assets/products/`) plus graded lookbook versions (`public/assets/lookbook/`). Everything runs locally; no photo is uploaded.

## Going live
- **Database:** Vercel's filesystem is temporary, so orders would be lost there. Deploy with `render.yaml` (Render + persistent disk, sets `KUMUD_DB`) or any host with a disk. The Admin → Launch checklist shows what is still pending.
- **Payments:** set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` and checkout switches from simulated UPI/card to Razorpay (payment is verified server-side by signature). Without them the demo flow stays on.
- **Admin password:** set `ADMIN_PASSWORD` before the first run (the default is public).
- **Designer page:** replace the general copy in `public/js/views/info.js` (`designer`) with the real bio and portrait.

## Bookings & Admin Portal (MySQL)
Rentals and atelier appointments are stored in MySQL; prices come from a date-based rate calendar managed in the portal at `/admin`. Setup, rate rules and tests: see [docs/booking-setup.md](docs/booking-setup.md). The shop itself still runs on SQLite (migration is a separate step).
