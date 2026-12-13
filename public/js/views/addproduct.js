// Admin → Products → Add new design. Photos are shrunk here before upload, so phone pictures of any size work.
import { html, render, post, get, $, $$, toast, onSubmit } from '../core.js';

const SIZES = ['XS', 'S', 'M', 'L', 'XL'], KIDS_SIZES = ['2Y', '4Y', '6Y', '8Y', '10Y', '12Y'];
const MAX_PHOTOS = 5, MAX_CHARS = 640000;   // about 470 KB of picture, under the server's 500 KB

// Fit inside 1200 × 1500 and save as JPEG, lowering quality only if the picture is still too big.
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url;
    await img.decode().catch(() => { throw Object.assign(new Error(`“${file.name}” could not be opened. Use a JPG or PNG photo.`), { field: 'images' }); });
    let scale = Math.min(1, 1200 / img.naturalWidth, 1500 / img.naturalHeight);
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    for (let q = 0.85; ; q -= 0.1) {
      canvas.width = Math.round(img.naturalWidth * scale); canvas.height = Math.round(img.naturalHeight * scale);
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', Math.max(q, 0.55));
      if (data.length <= MAX_CHARS) return data;
      if (q <= 0.55) scale *= 0.8;
    }
  } finally { URL.revokeObjectURL(url); }
}

export default function addProduct(host, products, done) {
  const categories = [...new Set([...products.map(p => p.category), 'Lehenga Sets', 'Skirt & Choli Sets', 'Anarkali', 'Blouses', 'Kids'])];
  const collections = [...new Set(['New Arrivals', ...products.map(p => p.collection)])];
  let photos = [];   // { file, preview, url (once uploaded) }
  render(host, html`<details class="panel add-prod"><summary>+ Add new design</summary>
    <form id="addProd" class="card-form" novalidate>
      <div class="field"><label for="ap-img">Photos <small>up to ${MAX_PHOTOS}; the first one is the main photo</small></label><input id="ap-img" name="images" type="file" accept="image/*" multiple><div class="ap-thumbs"></div></div>
      <div class="two"><div class="field"><label for="ap-n">Design name</label><input id="ap-n" name="name" maxlength="100"></div>
        <div class="field"><label for="ap-p">Price (₹)</label><input id="ap-p" name="price" type="number" min="1" inputmode="numeric"></div></div>
      <div class="two"><div class="field"><label for="ap-c">Category <small>choose or type</small></label><input id="ap-c" name="category" list="ap-cats" maxlength="60" value="Lehenga Sets"><datalist id="ap-cats">${categories.map(c => html`<option value="${c}"></option>`)}</datalist></div>
        <div class="field"><label for="ap-l">Collection</label><input id="ap-l" name="collection" list="ap-cols" maxlength="60" value="New Arrivals"><datalist id="ap-cols">${collections.map(c => html`<option value="${c}"></option>`)}</datalist></div></div>
      <div class="field"><label>Pieces in stock</label><div class="stock-cells ap-stock"></div></div>
      <div class="field"><label for="ap-d">Description <small>optional</small></label><textarea id="ap-d" name="description" rows="3" maxlength="2000"></textarea></div>
      <div class="two"><div class="field"><label for="ap-co">Colours <small>optional, separated by commas</small></label><input id="ap-co" name="colors" maxlength="200"></div>
        <div class="field"><label for="ap-ca">Care <small>optional</small></label><input id="ap-ca" name="care" maxlength="300" placeholder="Dry clean only"></div></div>
      <button class="btn btn-primary" type="submit">Add to shop</button>
    </form></details>`);

  const form = $('#addProd', host), cat = $('#ap-c', form);
  let kids = null;
  const sizes = () => {
    const now = cat.value.trim() === 'Kids';
    if (now === kids) return;
    kids = now;
    render($('.ap-stock', form), html`${(kids ? KIDS_SIZES : SIZES).map(s => html`<label><small>${s}</small><input class="n" data-size="${s}" type="number" min="0" value="0"></label>`)}`);
  };
  sizes(); cat.addEventListener('input', sizes);

  const thumbs = () => render($('.ap-thumbs', form), html`${photos.map((p, i) => html`<figure><img src="${p.preview}" alt="Photo ${i + 1}"><button type="button" data-i="${i}" aria-label="Remove photo ${i + 1}">×</button></figure>`)}`);
  $('#ap-img', form).addEventListener('change', async e => {
    for (const file of [...e.target.files]) {
      if (photos.length >= MAX_PHOTOS) { toast(`Only ${MAX_PHOTOS} photos for one design`, 'warn'); break; }
      try { photos.push({ preview: await shrink(file) }); } catch (err) { toast(err.message, 'warn'); }
    }
    e.target.value = ''; thumbs();
    if (photos.length) { const field = e.target.closest('.field'); field.classList.remove('invalid'); $$('.field-err', field).forEach(x => x.remove()); }
  });
  $('.ap-thumbs', form).addEventListener('click', e => { const b = e.target.closest('button'); if (b) { photos.splice(+b.dataset.i, 1); thumbs(); } });

  onSubmit(form, async () => {
    if (!photos.length) throw Object.assign(new Error('Add at least one photo.'), { field: 'images' });
    for (const p of photos) p.url ||= (await post('/admin/product-images', { data: p.preview })).url;
    const value = n => form.querySelector(`[name=${n}]`).value, stock = {};
    $$('[data-size]', form).forEach(i => { stock[i.dataset.size] = +i.value; });
    const { product } = await post('/admin/products', { name: value('name'), price: value('price'), category: value('category'), collection: value('collection'), description: value('description'), colors: value('colors'), care: value('care'), stock, images: photos.map(p => p.url) });
    toast(`${product.name} is now in the shop`);
    photos = [];
    await done();
  }, 'Adding…');
}
