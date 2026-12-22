const tg = window.Telegram?.WebApp;
tg?.ready();
tg?.expand();
const initData = tg?.initData || '';
const headers = { 'Content-Type': 'application/json', 'x-init-data': initData };
const $ = (id) => document.getElementById(id);
const rupiah = (n) => 'Rp ' + Number(n).toLocaleString('id-ID');
const esc = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS_LABEL = {
  pending: 'Menunggu pembayaran',
  awaiting_confirm: 'Menunggu konfirmasi admin',
  paid: 'Lunas',
  rejected: 'Ditolak',
  expired: 'Kedaluwarsa',
};

async function api(path, opts = {}) {
  const res = await fetch((window.API_BASE || 'https://kyuuapp.kynoey.my.id') + path, { ...opts, headers });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || res.statusText);
  return body;
}

let selectedGroups = new Set();
let countdownTimer = null;

// ---------- Pembeli ----------
async function loadProducts() {
  const products = await api('/api/products');
  $('products').innerHTML = products.length
    ? products.map((p) => `
        <div class="item">
          <div>
            <div class="name">${esc(p.name)}</div>
            <div class="desc">${esc(p.description)}</div>
            <div class="price">${rupiah(p.price)}</div>
          </div>
          <button class="btn small primary" data-buy="${p.id}">Beli</button>
        </div>`).join('')
    : '<p class="status">Belum ada produk.</p>';

  $('c-product').innerHTML = products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
}

async function loadMyOrders() {
  const orders = await api('/api/orders/mine');
  $('my-orders').innerHTML = orders.length
    ? orders.slice(0, 10).map((o) => `
        <div class="item">
          <div>
            <div class="name">${esc(o.productName)}</div>
            <div class="desc">#${o.id} · ${rupiah(o.amount)}</div>
          </div>
          <span class="tag tag-${o.status}">${STATUS_LABEL[o.status] || o.status}</span>
        </div>`).join('')
    : '<p class="status">Belum ada pesanan.</p>';
}

function openModal(html) {
  $('modal-body').innerHTML = html;
  $('modal').classList.remove('hidden');
}

function closeModal() {
  $('modal').classList.add('hidden');
  clearInterval(countdownTimer);
  countdownTimer = null;
}

$('modal-close').addEventListener('click', closeModal);

function renderQr(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createImgTag(6, 8);
}

function startCountdown(expiresAt, onExpire) {
  clearInterval(countdownTimer);
  const tick = () => {
    const left = expiresAt - Date.now();
    if (left <= 0) {
      clearInterval(countdownTimer);
      onExpire();
      return;
    }
    const m = Math.floor(left / 60000);
    const s = Math.floor((left % 60000) / 1000);
    const el = $('countdown');
    if (el) el.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

async function buy(productId) {
  try {
    const order = await api('/api/orders', { method: 'POST', body: JSON.stringify({ productId }) });
    showCheckout(order);
    loadMyOrders();
  } catch (err) {
    alert('Gagal membuat pesanan: ' + err.message);
  }
}

function showCheckout(order) {
  openModal(`
    <p class="name">${esc(order.productName)}</p>
    <p class="price big">${rupiah(order.amount)}</p>
    <div class="qr-box">${renderQr(order.qrisString)}</div>
    <p class="status">Scan dengan aplikasi DANA, lalu masukkan nominal <b>${rupiah(order.amount)}</b> dengan tepat.</p>
    <p class="status">Sisa waktu: <b id="countdown">--:--</b></p>
    <button id="btn-paid" class="btn primary">Saya sudah bayar</button>
    <p class="status small">Setelah itu admin akan mengecek mutasi dan mengonfirmasi pesanan.</p>
  `);

  startCountdown(order.expiresAt, () => {
    openModal('<p class="status">Pesanan kedaluwarsa. Silakan buat pesanan baru.</p>');
    loadMyOrders();
  });

  $('btn-paid').addEventListener('click', async () => {
    $('btn-paid').disabled = true;
    try {
      await api(`/api/orders/${order.id}/claim-paid`, { method: 'POST' });
      clearInterval(countdownTimer);
      openModal('<p class="status">Terima kasih. Pesanan menunggu konfirmasi admin.</p>');
      loadMyOrders();
    } catch (err) {
      alert('Gagal: ' + err.message);
      $('btn-paid').disabled = false;
    }
  });
}

$('products').addEventListener('click', (e) => {
  const id = e.target.dataset.buy;
  if (id) buy(id);
});

// ---------- Admin ----------
async function loadAdminOrders() {
  const orders = await api('/api/admin/orders');
  $('admin-orders').innerHTML = orders.length
    ? orders.slice(0, 30).map((o) => {
        const actions = o.status === 'awaiting_confirm' || o.status === 'pending'
          ? `<button class="btn small primary" data-confirm="${o.id}">Konfirmasi</button>
             <button class="btn small" data-reject="${o.id}">Tolak</button>`
          : '';
        return `
          <div class="item">
            <div>
              <div class="name">#${o.id} · ${esc(o.productName)}</div>
              <div class="desc">@${esc(o.buyerName)} · ${rupiah(o.amount)}</div>
              <span class="tag tag-${o.status}">${STATUS_LABEL[o.status] || o.status}</span>
            </div>
            <div class="actions">${actions}</div>
          </div>`;
      }).join('')
    : '<p class="status">Belum ada pesanan.</p>';
}

$('admin-orders').addEventListener('click', async (e) => {
  const confirmId = e.target.dataset.confirm;
  const rejectId = e.target.dataset.reject;
  try {
    if (confirmId) await api(`/api/admin/orders/${confirmId}/confirm`, { method: 'POST' });
    if (rejectId) await api(`/api/admin/orders/${rejectId}/reject`, { method: 'POST' });
    if (confirmId || rejectId) {
      tg?.HapticFeedback?.notificationOccurred('success');
      loadAdminOrders();
    }
  } catch (err) {
    alert('Gagal: ' + err.message);
  }
});

$('form-product').addEventListener('submit', async (e) => {
  e.preventDefault();
  await api('/api/products', {
    method: 'POST',
    body: JSON.stringify({ name: $('p-name').value, price: $('p-price').value, description: $('p-desc').value }),
  });
  e.target.reset();
  tg?.HapticFeedback?.notificationOccurred('success');
  loadProducts();
});

async function loadGroups() {
  const groups = await api('/api/groups');
  $('groups').innerHTML = groups.length
    ? groups.map((g) => `
        <label class="item">
          <span class="name">${esc(g.title)}</span>
          <input type="checkbox" value="${g.id}" />
        </label>`).join('')
    : '<p class="status">Bot belum ada di grup mana pun.</p>';
}

$('btn-send').addEventListener('click', async () => {
  const groupIds = [...document.querySelectorAll('#groups input:checked')].map((i) => i.value);
  if (!groupIds.length) return ($('c-status').textContent = 'Pilih minimal satu grup.');
  $('btn-send').disabled = true;
  try {
    const c = await api('/api/campaigns', {
      method: 'POST',
      body: JSON.stringify({ productId: $('c-product').value, groupIds }),
    });
    $('c-status').textContent = `Kampanye #${c.id} dimulai ke ${groupIds.length} grup. Pengiriman berjalan di latar belakang.`;
  } catch (err) {
    $('c-status').textContent = 'Gagal: ' + err.message;
  } finally {
    $('btn-send').disabled = false;
  }
});

// ---------- Init ----------
async function init() {
  const me = await api('/api/me');
  if (me.isAdmin) {
    $('badge').classList.remove('hidden');
    $('sec-admin-orders').classList.remove('hidden');
    $('sec-product-form').classList.remove('hidden');
    $('sec-campaign').classList.remove('hidden');
    loadAdminOrders();
    loadGroups();
  }
  await Promise.all([loadProducts(), loadMyOrders()]);
}

init().catch((err) => {
  $('products').innerHTML = `<p class="status">Gagal memuat: ${esc(err.message)}</p>`;
});
