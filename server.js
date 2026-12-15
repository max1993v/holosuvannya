// Онлайн-голосування з живим рейтингом відділів. Без залежностей: node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC = path.join(__dirname, 'public');

// ---------- стан ----------
let state = {
  title: 'ГОЛОСУВАННЯ ЗАЛУ',
  open: true,
  depts: require('./depts.json'),
  texts: {},
  voterDept: {}, // voterId -> власний відділ
  qrImage: null,
  qrVersion: 0,
  votes: {} // voterId -> deptId
};
try {
  if (fs.existsSync(DATA_FILE)) state = { ...state, ...JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) };
} catch (e) { console.error('Не вдалося прочитати state.json', e); }

// ---------- Turso (безкоштовна хмарна база, щоб голоси не губились) ----------
const TURSO_URL = (process.env.TURSO_DATABASE_URL || '').trim().replace(/^libsql:\/\//, 'https://').replace(/\/+$/, '');
const TURSO_TOKEN = (process.env.TURSO_AUTH_TOKEN || '').trim();
const useTurso = !!(TURSO_URL && TURSO_TOKEN);
async function turso(stmts) {
  const r = await fetch(TURSO_URL + '/v2/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TURSO_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [...stmts.map(([sql, args = []]) => ({ type: 'execute', stmt: { sql, args: args.map(v => ({ type: 'text', value: String(v) })) } })), { type: 'close' }] })
  });
  if (!r.ok) throw new Error('Turso HTTP ' + r.status + ': ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  const err = j.results.find(x => x.type === 'error');
  if (err) throw new Error('Turso: ' + JSON.stringify(err.error));
  return j.results.slice(0, stmts.length).map(x => x.response.result);
}
async function loadFromTurso() {
  const [, res] = await turso([
    ['CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)'],
    ["SELECT k, v FROM kv WHERE k IN ('state','qr')"]
  ]);
  for (const row of res.rows) {
    const k = row[0].value, v = row[1].value;
    if (k === 'state') { const saved = JSON.parse(v); state = { ...state, ...saved, qrImage: state.qrImage }; }
    if (k === 'qr') state.qrImage = v || null;
  }
  console.log('✓ Дані завантажено з Turso');
}

let saveTimer = null, saving = false, again = false, lastQr;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}
async function flush() {
  if (saving) { again = true; return; }
  saving = true;
  const { qrImage, ...rest } = state;
  const json = JSON.stringify(rest);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE + '.tmp', JSON.stringify(state));
    fs.renameSync(DATA_FILE + '.tmp', DATA_FILE);
  } catch (e) { console.error('Помилка збереження у файл', e.message); }
  if (useTurso) {
    const stmts = [['INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', ['state', json]]];
    if (qrImage !== lastQr) stmts.push(['INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', ['qr', qrImage || '']]);
    try { await turso(stmts); lastQr = qrImage; }
    catch (e) { console.error('Помилка збереження в Turso, повтор через 3 с:', e.message); again = true; await new Promise(r => setTimeout(r, 3000)); }
  }
  saving = false;
  if (again) { again = false; flush(); }
}

function publicState() {
  const per = {};
  for (const d of state.depts) per[d.id] = 0;
  for (const id of Object.values(state.votes)) if (id in per) per[id]++;
  const depts = state.depts.map(d => ({ id: d.id, dept: d.name, votes: per[d.id] }));
  const ranking = [...depts].sort((a, b) => b.votes - a.votes || a.dept.localeCompare(b.dept, 'uk'));
  return {
    title: state.title,
    open: state.open,
    texts: state.texts || {},
    qrVersion: state.qrImage ? state.qrVersion : 0,
    total: Object.values(per).reduce((a, b) => a + b, 0),
    depts,
    ranking
  };
}

// ---------- live-оновлення (SSE) ----------
const clients = new Set();
let broadcastTimer = null;
function broadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    const msg = `data: ${JSON.stringify(publicState())}\n\n`;
    for (const res of clients) res.write(msg);
  }, 100);
}
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000);

// ---------- утиліти ----------
function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object';
  res.writeHead(code, { 'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', ch => { data += ch; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function cookies(req) {
  const out = {};
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
function voterId(req, res) {
  let id = cookies(req).voter;
  if (!id || !/^[a-f0-9]{32}$/.test(id)) {
    id = crypto.randomBytes(16).toString('hex');
    res.setHeader('Set-Cookie', `voter=${id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`);
  }
  return id;
}
function isAdmin(req) {
  const pw = req.headers['x-admin-password'] || '';
  const a = Buffer.from(String(pw)), b = Buffer.from(ADMIN_PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };
function serveFile(res, file) {
  const p = path.join(PUBLIC, file);
  if (!p.startsWith(PUBLIC)) return send(res, 404, 'Not found');
  fs.readFile(p, (err, buf) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

// ---------- маршрути ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/') return serveFile(res, 'index.html');
    if (req.method === 'GET' && (p === '/board' || p === '/board/')) return serveFile(res, 'board.html');
    if (req.method === 'GET' && (p === '/admin' || p === '/admin/')) return serveFile(res, 'admin.html');

    if (p === '/healthz' || p === '/api/health') return send(res, 200, { ok: true });

    if (req.method === 'GET' && p === '/api/state') {
      const id = voterId(req, res);
      return send(res, 200, { ...publicState(), myVote: state.votes[id] || null, myDept: (state.voterDept || {})[id] || null });
    }

    if (req.method === 'GET' && p === '/api/qr-image') {
      const m = /^data:(image\/(png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(state.qrImage || '');
      if (!m) return send(res, 404, 'Not found');
      res.writeHead(200, { 'Content-Type': m[1], 'Cache-Control': 'public, max-age=31536000' });
      return res.end(Buffer.from(m[3], 'base64'));
    }

    if (req.method === 'GET' && p === '/api/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`retry: 2000\ndata: ${JSON.stringify(publicState())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (req.method === 'POST' && p === '/api/my-dept') {
      const id = voterId(req, res);
      const { deptId } = await readBody(req);
      if (state.votes[id]) return send(res, 409, { error: 'Після голосування змінити відділ не можна', myDept: (state.voterDept || {})[id] || null });
      if (deptId !== null && !state.depts.some(d => d.id === deptId)) return send(res, 400, { error: 'Невідомий відділ' });
      state.voterDept = state.voterDept || {};
      if (deptId === null) delete state.voterDept[id]; else state.voterDept[id] = deptId;
      save();
      return send(res, 200, { ok: true, myDept: deptId });
    }

    if (req.method === 'POST' && p === '/api/vote') {
      const id = voterId(req, res);
      const { deptId, ownDeptId } = await readBody(req);
      if (!state.open) return send(res, 403, { error: 'Голосування закрито' });
      if (state.votes[id]) return send(res, 409, { error: 'Ви вже проголосували', myVote: state.votes[id] });
      if (!state.depts.some(d => d.id === deptId)) return send(res, 400, { error: 'Невідомий відділ' });
      const own = (state.voterDept || {})[id] || ownDeptId;
      if (!own || !state.depts.some(d => d.id === own)) return send(res, 400, { error: 'Спочатку оберіть свій відділ', needOwn: true });
      if (own === deptId) return send(res, 400, { error: 'За свій відділ голосувати не можна' });
      state.voterDept = state.voterDept || {}; state.voterDept[id] = own;
      state.votes[id] = deptId;
      save(); broadcast();
      return send(res, 200, { ok: true, myVote: deptId });
    }

    // ---- адмінка ----
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return send(res, 401, { error: 'Невірний пароль' });
      const action = p.slice('/api/admin/'.length);
      if (req.method === 'GET' && action === 'check') return send(res, 200, { ok: true, ...publicState() });
      const body = await readBody(req);
      if (action === 'settings') {
        if (typeof body.title === 'string') state.title = body.title.slice(0, 120);
        if (typeof body.open === 'boolean') state.open = body.open;
        if (body.texts && typeof body.texts === 'object') {
          const t = {};
          for (const [k, v] of Object.entries(body.texts).slice(0, 60)) if (/^\w{1,30}$/.test(k) && typeof v === 'string' && v.trim()) t[k] = v.trim().slice(0, 300);
          state.texts = t;
        }
      } else if (action === 'depts') {
        if (!Array.isArray(body.depts)) return send(res, 400, { error: 'Немає списку' });
        const old = new Map(state.depts.map(d => [d.name, d.id]));
        const names = [...new Set(body.depts.map(n => String(n || '').trim().slice(0, 100)).filter(Boolean))].slice(0, 200);
        state.depts = names.map(name => ({ id: old.get(name) || crypto.randomBytes(5).toString('hex'), name }));
        const ids = new Set(state.depts.map(d => d.id));
        for (const [v, cid] of Object.entries(state.votes)) if (!ids.has(cid)) delete state.votes[v];
        for (const [v, did] of Object.entries(state.voterDept || {})) if (!ids.has(did)) delete state.voterDept[v];
      } else if (action === 'qr') {
        if (body.dataUrl === null) state.qrImage = null;
        else if (typeof body.dataUrl === 'string' && /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(body.dataUrl) && body.dataUrl.length < 900000) {
          state.qrImage = body.dataUrl; state.qrVersion = Date.now();
        } else return send(res, 400, { error: 'Потрібна картинка PNG або JPG' });
      } else if (action === 'reset') {
        state.votes = {};
        state.voterDept = {};
      } else return send(res, 404, { error: 'Невідома дія' });
      save(); broadcast();
      return send(res, 200, { ok: true, ...publicState() });
    }

    if (req.method === 'GET' && /^\/[\w.-]+\.(css|js|svg|png|jpg|ico)$/.test(p)) return serveFile(res, p.slice(1));

    send(res, 404, 'Not found');
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'Помилка сервера' });
  }
});

async function start() {
  if (useTurso) {
    for (let i = 1; ; i++) {
      try { await loadFromTurso(); lastQr = state.qrImage; break; }
      catch (e) {
        console.error(`Не вдалося підключитись до Turso (спроба ${i}):`, e.message);
        if (i >= 5) { console.error('Перевірте TURSO_DATABASE_URL і TURSO_AUTH_TOKEN'); process.exit(1); }
        await new Promise(r => setTimeout(r, 2000 * i));
      }
    }
  } else {
    console.warn('⚠ Turso не налаштовано: дані зберігаються лише у файл і зникнуть при перезапуску на Render');
  }
  server.listen(PORT, () => {
    console.log(`Голосування: http://localhost:${PORT}  |  табло: /board  |  адмінка: /admin`);
    if (ADMIN_PASSWORD === 'admin') console.warn('⚠ Задайте змінну ADMIN_PASSWORD, зараз пароль адмінки: admin');
  });
}
start();
