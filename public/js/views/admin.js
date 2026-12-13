import { html, render, get, patch, put, $, $$, state, money, fmtDate, toast, onSubmit } from '../core.js';
import securityTab from './security.js';
import ordersTab from './adminorders.js';
import analyticsTab from './analytics.js';
import trafficTab from './traffic.js';
import enquiriesTab from './enquiries.js';
import addProduct from './addproduct.js';
import { measureList } from './order.js';
import { actions } from '../components.js';
import { go } from '../app.js';

const FLOW = ['placed', 'confirmed', 'preparing', 'shipped', 'out_for_delivery', 'delivered', 'cancelled'];

export default async function admin({ el, params, onLeave }) {
  if (!state.user || !state.user.staff) { render(el, html`<section class="wrap page-narrow empty"><h1>Admins only</h1><p>Sign in with an admin account to manage the store.</p><a class="btn btn-primary" href="#/login?next=/admin">Sign in</a></section>`); return 'Admin'; }
  const isAdmin = state.user.role === 'admin', tab = params[0] || (isAdmin ? 'overview' : 'orders');
  const tabs = isAdmin ? [['overview', 'Overview'], ['orders', 'Orders'], ['reports', 'Reports'], ['traffic', 'Visitors'], ['products', 'Products'], ['inquiries', 'Enquiries'], ['security', 'Security'], ['launch', 'Launch checklist'], ['settings', 'Settings']] : [['orders', 'Orders'], ['reports', 'Reports'], ['traffic', 'Visitors'], ['products', 'Products'], ['inquiries', 'Enquiries']];
  const shell = body => html`<section class="wrap page-head"><p class="eyebrow">Admin</p><h1>Store manager</h1></section><div class="wrap admin"><nav class="acct-nav row">${tabs.map(([k, l]) => html`<a href="#/admin/${k}" class="${tab === k ? 'on' : ''}">${l}</a>`)}</nav>${body}</div>`;

  if (tab === 'security' && isAdmin) {
    await securityTab(el, shell, onLeave);
  } else if (tab === 'orders') {
    await ordersTab(el, shell, onLeave);
  } else if (tab === 'reports') {
    await analyticsTab(el, shell, onLeave);
  } else if (tab === 'traffic') {
    await trafficTab(el, shell, onLeave);
  } else if (tab === 'products') {
    const { products } = await get('/admin/products');
    render(el, shell(html`<div id="addProdHost"></div><div class="table-wrap"><table class="tbl wide"><thead><tr><th>Product</th><th>Price (₹)</th><th>Stock by size</th><th>Live</th><th></th></tr></thead><tbody>${products.map(p => html`<tr data-id="${p.id}"><td>${p.name}</td><td><input name="price" type="number" min="1" value="${p.price}"></td><td><div class="stock-cells">${Object.entries(p.stock).map(([k, n]) => html`<label><small>${k}</small><input class="n" name="s_${k}" data-size="${k}" type="number" min="0" value="${n}"></label>`)}</div></td><td><input type="checkbox" name="active" ${p.active ? 'checked' : ''} aria-label="Visible in store"></td><td><button class="btn btn-ghost sm" data-action="adm-prod" data-id="${p.id}">Save</button></td></tr>`)}</tbody></table></div>`));
    addProduct($('#addProdHost', el), products, () => admin({ el, params, onLeave }));
    actions['adm-prod'] = async b => {
      const row = b.closest('tr'), v = n => row.querySelector(`[name=${n}]`), stock = {}; $$('[data-size]', row).forEach(i => { stock[i.dataset.size] = +i.value; });
      try { await patch('/admin/products/' + b.dataset.id, { price: +v('price').value, stock, active: v('active').checked }); toast('Product updated'); } catch (e) { toast(e.message, 'warn'); }
    };
    onLeave(() => delete actions['adm-prod']);
  } else if (tab === 'inquiries') {
    await enquiriesTab(el, shell, onLeave);
  } else if (tab === 'launch') {
    const { items } = await get('/admin/launch'), left = items.filter(i => !i.done).length;
    render(el, shell(html`<div class="panel"><h2>Launch checklist</h2><p class="muted">${left ? left + ' of ' + items.length + ' items still pending.' : 'Everything is ready to go live.'}</p>
      <ul class="chk-list">${items.map(i => html`<li><span class="st ${i.done ? 'ok' : 'todo'}">${i.done ? 'Done' : 'Pending'}</span><div><b>${i.label}</b><small>${i.hint}</small></div></li>`)}</ul></div>`));
  } else if (tab === 'settings') {
    const st = await get('/admin/settings');
    render(el, shell(html`<div class="panel settings"><h2>Store settings</h2>
      <form id="setForm" novalidate>
        <div class="field"><label for="wa">WhatsApp number</label><input id="wa" name="whatsapp" inputmode="tel" placeholder="10-digit mobile, e.g. 98765 43210" value="${st.whatsapp ? st.whatsapp.replace(/^91/, '') : ''}"><small class="hint">Shows the chat button and “Ask on WhatsApp” across the store. Leave empty to hide them.</small></div>
        <div class="field"><label for="tp">Twinning pair discount (%)</label><input id="tp" name="twinningPercent" type="number" min="0" max="50" value="${st.twinningPercent}"><small class="hint">Applied when a set and its matching kids’ set are bought together. 0 turns it off.</small></div>
        <div class="field"><label for="cd">Approved courier websites</label><input id="cd" name="courierDomains" placeholder="e.g. ecomexpress.in, xpressbees.com" value="${st.courierDomains || ''}"><small class="hint">Extra courier sites you may link to when you choose “Other” courier on an order. Every courier in the list below is already allowed. Only https:// pages on these sites are accepted.</small></div>
        <button class="btn btn-primary" type="submit">Save settings</button>
      </form></div><div class="panel settings" id="courierPanel"></div>`));
    // Couriers offered on the order Shipment form. Each tracking page must be an https:// page on that courier's own website.
    let cl = (await get('/admin/couriers')), rows = cl.couriers.map(c => ({ ...c, domains: c.domains.join(', ') }));
    const cRow = (c, i) => html`<div class="cour-row" data-i="${i}">
      <div class="field"><label for="cn-${i}">Courier</label><input id="cn-${i}" data-k="name" maxlength="100" value="${c.name}" placeholder="e.g. XpressBees"></div>
      <div class="field"><label for="cw-${i}">Website</label><input id="cw-${i}" data-k="domains" value="${c.domains}" placeholder="xpressbees.com"></div>
      <div class="field grow"><label for="cu-${i}">Tracking page</label><input id="cu-${i}" data-k="url" type="url" inputmode="url" maxlength="1000" value="${c.url}" placeholder="https://www.xpressbees.com/track"></div>
      <button type="button" class="link-btn" data-cour="del" data-i="${i}" aria-label="Remove ${c.name || 'courier'}">Remove</button></div>`;
    const drawCouriers = () => {
      render($('#courierPanel', el), html`<h2>Couriers</h2><p class="muted">Shown when you add shipment details to an order. Customers open the tracking page in a new tab and paste the tracking number there. Check each page on the courier’s own website before saving.</p>
        <form id="courForm" novalidate>${rows.map(cRow)}
          <div class="row-btns"><button type="button" class="btn btn-ghost sm" data-cour="add">+ Add courier</button><button type="button" class="btn btn-ghost sm" data-cour="reset">Reset to defaults</button><button class="btn btn-primary" type="submit">Save couriers</button></div></form>`);
      onSubmit($('#courForm', el), async () => {
        const r = await put('/admin/couriers', { couriers: rows.map(r => ({ code: r.code, name: r.name, url: r.url, domains: r.domains.split(/[\s,]+/).filter(Boolean) })) });
        rows = r.couriers.map(c => ({ ...c, domains: c.domains.join(', ') })); drawCouriers(); toast('Couriers saved');
      }, 'Saving…');
    };
    $('#courierPanel', el).addEventListener('input', e => { const row = e.target.closest('.cour-row'); if (row && e.target.dataset.k) rows[+row.dataset.i][e.target.dataset.k] = e.target.value; });
    $('#courierPanel', el).addEventListener('click', e => {
      const b = e.target.closest('[data-cour]'); if (!b) return;
      if (b.dataset.cour === 'add') rows.push({ code: '', name: '', domains: '', url: '' });
      if (b.dataset.cour === 'del') { if (rows.length === 1) return toast('Keep at least one courier.', 'warn'); rows.splice(+b.dataset.i, 1); }
      if (b.dataset.cour === 'reset') { if (!confirm('Replace the list with the four default couriers? (Saved only when you press Save couriers.)')) return; rows = cl.defaults.map(c => ({ ...c, domains: c.domains.join(', ') })); }
      drawCouriers();
    });
    drawCouriers();
    onSubmit($('#setForm', el), async d => {
      const r = await put('/admin/settings', { whatsapp: d.whatsapp, twinningPercent: Number(d.twinningPercent), courierDomains: d.courierDomains });
      if (state.meta) { state.meta.whatsapp = r.whatsapp; state.meta.twinningPercent = r.twinningPercent; }
      window.dispatchEvent(new Event('kb:meta')); toast('Settings saved');
    }, 'Saving…');
  } else {
    const s = await get('/admin/stats');
    render(el, shell(html`<div class="stats">${[['Revenue', money(s.revenue)], ['Orders', s.orders], ['Open orders', s.open], ['Customers', s.customers], ['Enquiries', s.inquiries]].map(([l, v]) => html`<div class="stat"><small>${l}</small><b>${v}</b></div>`)}</div>
      <div class="panel"><h2>Low or sold-out stock</h2>${s.lowStock.length ? html`<ul class="oitems">${s.lowStock.map(p => html`<li><div><b>${p.name}</b><small>${Object.entries(p.stock).map(([k, n]) => `${k}: ${n}`).join(' · ')}</small></div></li>`)}</ul>` : html`<p class="muted">Everything is well stocked.</p>`}</div>`));
  }
  return 'Admin';
}
