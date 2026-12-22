require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { Telegraf, Markup } = require('telegraf');
const db = require('./server/db');

const {
  BOT_TOKEN,
  WEBAPP_URL,
  PORT = 3000,
  ADMIN_USERNAMES = '',
  SEND_DELAY_MS = 1500,
  QRIS_STRING = '',
  ORDER_EXPIRY_MINUTES = 15,
} = process.env;

if (!BOT_TOKEN) throw new Error('BOT_TOKEN belum diisi di .env');
if (!QRIS_STRING) console.warn('QRIS_STRING kosong: pembayaran belum bisa dibuat.');

const admins = ADMIN_USERNAMES.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const bot = new Telegraf(BOT_TOKEN);
const app = express();
app.use(express.json());

// CORS: frontend di Vercel memanggil API di domain ini
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', WEBAPP_URL);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-init-data');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.static(path.join(__dirname, '..', 'public')));

const isAdmin = (username) => !!username && admins.includes(username.toLowerCase());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const expiryMs = Number(ORDER_EXPIRY_MINUTES) * 60 * 1000;

// Verifikasi initData dari Telegram Mini App
function verifyInitData(initData) {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  params.delete('hash');
  const dataCheck = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const calc = crypto.createHmac('sha256', secret).update(dataCheck).digest('hex');
  if (calc !== hash) return null;
  return JSON.parse(params.get('user') || 'null');
}

function authMiddleware(req, res, next) {
  const user = verifyInitData(req.get('x-init-data') || '');
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  req.tgUser = user;
  req.isAdmin = isAdmin(user.username);
  next();
}

function adminOnly(req, res, next) {
  if (!req.isAdmin) return res.status(403).json({ error: 'forbidden' });
  next();
}

// Status pesanan dihitung ulang: pesanan yang lewat masa berlaku jadi kedaluwarsa
function currentStatus(order) {
  if ((order.status === 'pending') && Date.now() > order.expiresAt) return 'expired';
  return order.status;
}

function withStatus(order) {
  return { ...order, status: currentStatus(order) };
}

// ---------- API ----------
app.get('/api/me', authMiddleware, (req, res) => {
  res.json({ user: req.tgUser, isAdmin: req.isAdmin });
});

app.get('/api/products', authMiddleware, (req, res) => {
  res.json(Object.values(db.state().products));
});

app.post('/api/products', authMiddleware, adminOnly, (req, res) => {
  const { name, price, description } = req.body || {};
  if (!name || !price) return res.status(400).json({ error: 'nama & harga wajib' });
  const id = db.id();
  db.state().products[id] = { id, name, price: Number(price), description: description || '' };
  db.save();
  res.json(db.state().products[id]);
});

app.get('/api/groups', authMiddleware, (req, res) => {
  res.json(Object.values(db.state().groups));
});

// Buat pesanan baru. Pembeli harus membayar sesuai harga produk dengan QRIS statis.
app.post('/api/orders', authMiddleware, (req, res) => {
  if (!QRIS_STRING) return res.status(503).json({ error: 'QRIS belum dikonfigurasi admin' });
  const product = db.state().products[req.body?.productId];
  if (!product) return res.status(400).json({ error: 'produk tidak ditemukan' });

  const id = db.id();
  const now = Date.now();
  const order = {
    id,
    productId: product.id,
    productName: product.name,
    amount: product.price,
    buyerId: req.tgUser.id,
    buyerName: req.tgUser.username || req.tgUser.first_name || String(req.tgUser.id),
    status: 'pending',
    createdAt: now,
    expiresAt: now + expiryMs,
    paidClaimedAt: null,
  };
  db.state().orders[id] = order;
  db.save();
  res.json({ ...withStatus(order), qrisString: QRIS_STRING });
});

// Pesanan milik pembeli
app.get('/api/orders/mine', authMiddleware, (req, res) => {
  const mine = Object.values(db.state().orders)
    .filter((o) => o.buyerId === req.tgUser.id)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(withStatus);
  res.json(mine);
});

// Pembeli menekan "Saya sudah bayar". Menunggu konfirmasi admin.
app.post('/api/orders/:id/claim-paid', authMiddleware, (req, res) => {
  const order = db.state().orders[req.params.id];
  if (!order || order.buyerId !== req.tgUser.id) return res.status(404).json({ error: 'pesanan tidak ditemukan' });
  if (currentStatus(order) !== 'pending') return res.status(400).json({ error: `pesanan ${currentStatus(order)}` });
  order.status = 'awaiting_confirm';
  order.paidClaimedAt = Date.now();
  db.save();
  res.json(withStatus(order));
});

// Admin: daftar pesanan
app.get('/api/admin/orders', authMiddleware, adminOnly, (req, res) => {
  const list = Object.values(db.state().orders)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(withStatus);
  res.json(list);
});

// Admin: konfirmasi setelah mengecek mutasi DANA
app.post('/api/admin/orders/:id/confirm', authMiddleware, adminOnly, (req, res) => {
  const order = db.state().orders[req.params.id];
  if (!order) return res.status(404).json({ error: 'pesanan tidak ditemukan' });
  if (!['awaiting_confirm', 'pending'].includes(order.status)) {
    return res.status(400).json({ error: `pesanan ${order.status}` });
  }
  order.status = 'paid';
  order.confirmedBy = req.tgUser.username || req.tgUser.id;
  order.confirmedAt = Date.now();
  db.save();
  res.json(withStatus(order));
});

// Admin: tolak pesanan (misal nominal tidak cocok atau tidak ada mutasi masuk)
app.post('/api/admin/orders/:id/reject', authMiddleware, adminOnly, (req, res) => {
  const order = db.state().orders[req.params.id];
  if (!order) return res.status(404).json({ error: 'pesanan tidak ditemukan' });
  order.status = 'rejected';
  order.confirmedBy = req.tgUser.username || req.tgUser.id;
  order.confirmedAt = Date.now();
  db.save();
  res.json(withStatus(order));
});

app.post('/api/campaigns', authMiddleware, adminOnly, async (req, res) => {
  const { productId, groupIds = [] } = req.body || {};
  const product = db.state().products[productId];
  if (!product) return res.status(400).json({ error: 'produk tidak ditemukan' });

  const id = db.id();
  const campaign = { id, productId, groupIds, status: 'running', sent: 0, failed: 0 };
  db.state().campaigns[id] = campaign;
  db.save();
  res.json(campaign);

  const text = `🔥 *${escapeMd(product.name)}*\n\n${escapeMd(product.description)}\n\n💰 Harga: Rp ${escapeMd(product.price.toLocaleString('id-ID'))}`;
  for (const gid of groupIds) {
    try {
      await bot.telegram.sendMessage(gid, text, { parse_mode: 'MarkdownV2' });
      campaign.sent++;
    } catch {
      campaign.failed++;
    }
    db.save();
    await sleep(Number(SEND_DELAY_MS));
  }
  campaign.status = 'done';
  db.save();
});

function escapeMd(s = '') {
  return String(s).replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, '\\$&');
}

// ---------- Bot ----------
bot.start((ctx) => {
  ctx.reply(
    'Selamat datang di Jasa Tebar Promosi Produk Digital! 🚀',
    Markup.inlineKeyboard([Markup.button.webApp('Buka Mini App', WEBAPP_URL)])
  );
});

bot.on('my_chat_member', (ctx) => {
  const chat = ctx.myChatMember.chat;
  const status = ctx.myChatMember.new_chat_member.status;
  if (chat.type === 'group' || chat.type === 'supergroup') {
    if (status === 'member' || status === 'administrator') {
      db.state().groups[chat.id] = { id: chat.id, title: chat.title };
    } else {
      delete db.state().groups[chat.id];
    }
    db.save();
  }
});

bot.launch().then(() => console.log('Bot berjalan'));
app.listen(PORT, () => console.log(`Server di port ${PORT}`));

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
