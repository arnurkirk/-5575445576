// Локальный сервер портфолио: Node.js >= 22.5, встроенная SQLite.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { BANK, PER_ATTEMPT } = require('./quiz');
const MAX_ATTEMPTS = 10;

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'portfolio.sqlite'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS quiz_progress (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    passed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, task)
  );
`);
db.exec(`CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);`);
db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
// Сессии хранятся в базе, поэтому переживают перезапуск сервера
const sessions = {
  get: t => { const r = db.prepare('SELECT user_id, expires FROM sessions WHERE token = ?').get(t); return r ? { userId: r.user_id, expires: r.expires } : undefined; },
  set: (t, v) => db.prepare('INSERT OR REPLACE INTO sessions (token, user_id, expires) VALUES (?, ?, ?)').run(t, v.userId, v.expires),
  delete: t => db.prepare('DELETE FROM sessions WHERE token = ?').run(t)
};
// Ограничение числа попыток входа/регистрации с одного адреса
const hits = new Map();
function tooMany(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  list.push(now);
  hits.set(ip, list);
  return list.length > 30;
}
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const MIME = {
  '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml',
  '.ico':'image/x-icon','.webp':'image/webp'
};

function send(res, status, data, headers = {}) {
  res.writeHead(status, {
    'Content-Type':'application/json; charset=utf-8',
    'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',
    'Referrer-Policy':'same-origin',
    ...headers
  });
  res.end(JSON.stringify(data));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 20_000) { reject(new Error('Слишком большой запрос.')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); }
      catch { reject(new Error('Некорректные данные.')); }
    });
    req.on('error', reject);
  });
}
function cookieToken(req) {
  const cookies = (req.headers.cookie || '').split(';');
  const entry = cookies.map(v => v.trim()).find(v => v.startsWith('portfolio_session='));
  return entry ? decodeURIComponent(entry.slice('portfolio_session='.length)) : '';
}
function currentUser(req) {
  const token = cookieToken(req);
  const session = sessions.get(token);
  if (!session || session.expires < Date.now()) {
    if (token) sessions.delete(token);
    return null;
  }
  return db.prepare('SELECT id, full_name, phone, email FROM users WHERE id = ?').get(session.userId) || null;
}
function publicUser(row) {
  return { id: row.id, fullName: row.full_name, phone: row.phone, email: row.email };
}
function setSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { userId, expires: Date.now() + SESSION_MS });
  res.setHeader('Set-Cookie', `portfolio_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}${req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);
}
function clearSession(req, res) {
  const token = cookieToken(req);
  if (token) sessions.delete(token);
  res.setHeader('Set-Cookie', 'portfolio_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
}
function passwordHash(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}
function safeEqual(a, b) {
  const aa = Buffer.from(a, 'hex'), bb = Buffer.from(b, 'hex');
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}
async function handleApi(req, res, url) {
  if (req.method === 'GET' && url.pathname === '/api/me') {
    const user = currentUser(req);
    return send(res, 200, { user: user ? publicUser(user) : null });
  }
  if (req.method === 'POST' && (url.pathname === '/api/register' || url.pathname === '/api/login') && tooMany(req))
    return send(res, 429, { error: 'Слишком много попыток. Подождите несколько минут.' });
  if (req.method === 'POST' && url.pathname === '/api/register') {
    let body;
    try { body = await readBody(req); } catch (e) { return send(res, 400, { error: e.message }); }
    const fullName = String(body.fullName || '').trim();
    const phone = String(body.phone || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (fullName.length < 2 || fullName.length > 80) return send(res, 400, { error: 'Укажи имя и фамилию (2–80 символов).' });
    if (phone.length < 6 || phone.length > 24) return send(res, 400, { error: 'Проверь номер телефона.' });
    if (!validEmail(email)) return send(res, 400, { error: 'Проверь адрес электронной почты.' });
    if (password.length < 8 || password.length > 200) return send(res, 400, { error: 'Пароль должен содержать от 8 до 200 символов.' });
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = passwordHash(password, salt);
    try {
      const result = db.prepare('INSERT INTO users (full_name, phone, email, password_hash, password_salt) VALUES (?, ?, ?, ?, ?)')
        .run(fullName, phone, email, hash, salt);
      const user = db.prepare('SELECT id, full_name, phone, email FROM users WHERE id = ?').get(Number(result.lastInsertRowid));
      setSession(req, res, user.id);
      return send(res, 201, { user: publicUser(user) });
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) return send(res, 409, { error: 'Аккаунт с такой почтой уже существует.' });
      return send(res, 500, { error: 'Не удалось создать аккаунт.' });
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/login') {
    let body;
    try { body = await readBody(req); } catch (e) { return send(res, 400, { error: e.message }); }
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const row = db.prepare('SELECT id, full_name, phone, email, password_hash, password_salt FROM users WHERE email = ? COLLATE NOCASE').get(email);
    if (!row || !safeEqual(passwordHash(password, row.password_salt), row.password_hash))
      return send(res, 401, { error: 'Неверная почта или пароль.' });
    setSession(req, res, row.id);
    return send(res, 200, { user: publicUser(row) });
  }
  if (req.method === 'POST' && url.pathname === '/api/logout') {
    clearSession(req, res);
    return send(res, 200, { ok: true });
  }
  const quizMatch = url.pathname.match(/^\/api\/quiz\/([\w-]+)(\/answer)?$/);
  if (quizMatch) {
    const user = currentUser(req);
    if (!user) return send(res, 401, { error: 'Сначала войдите в аккаунт.' });
    const task = quizMatch[1];
    const bank = BANK[task];
    if (!bank) return send(res, 404, { error: 'Для этого задания нет вопросов.' });
    const progress = () => db.prepare('SELECT attempts, passed FROM quiz_progress WHERE user_id = ? AND task = ?').get(user.id, task) || { attempts: 0, passed: 0 };
    const status = p => ({ passed: !!p.passed, attemptsUsed: p.attempts, attemptsLeft: Math.max(0, MAX_ATTEMPTS - p.attempts), maxAttempts: MAX_ATTEMPTS });
    if (req.method === 'GET' && !quizMatch[2]) {
      const p = progress();
      if (p.passed) return send(res, 200, { ...status(p), questions: [] });
      if (p.attempts >= MAX_ATTEMPTS) return send(res, 200, { ...status(p), questions: [] });
      const ids = bank.map((_, i) => i).sort(() => Math.random() - 0.5).slice(0, PER_ATTEMPT);
      const questions = ids.map(id => ({
        id,
        text: bank[id][0],
        options: bank[id][1].map((text, i) => ({ id: i, text })).sort(() => Math.random() - 0.5)
      }));
      return send(res, 200, { ...status(p), questions });
    }
    if (req.method === 'POST' && quizMatch[2]) {
      let body;
      try { body = await readBody(req); } catch (e) { return send(res, 400, { error: e.message }); }
      const p = progress();
      if (p.passed) return send(res, 200, { ...status(p), correct: true });
      if (p.attempts >= MAX_ATTEMPTS) return send(res, 403, { ...status(p), error: 'Попытки закончились.' });
      const answers = Array.isArray(body.answers) ? body.answers : [];
      const ids = [...new Set(answers.map(a => Number(a.q)))];
      if (ids.length !== PER_ATTEMPT || ids.some(id => !Number.isInteger(id) || !bank[id]) || answers.length !== PER_ATTEMPT)
        return send(res, 400, { error: 'Ответьте на все вопросы.' });
      const results = answers.map(a => ({ q: Number(a.q), correct: Number(a.a) === 0 }));
      const ok = results.every(r => r.correct);
      db.prepare(`INSERT INTO quiz_progress (user_id, task, attempts, passed) VALUES (?, ?, 1, ?)
        ON CONFLICT(user_id, task) DO UPDATE SET attempts = attempts + 1, passed = excluded.passed`).run(user.id, task, ok ? 1 : 0);
      return send(res, 200, { ...status(progress()), correct: ok, results });
    }
  }
  return send(res, 404, { error: 'API-маршрут не найден.' });
}
function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { pathname = '/'; }
  if (pathname === '/') pathname = '/index.html';
  // Отдаём только страницу и папку assets — не server.js, не базу, не вопросы теста
  if (pathname !== '/index.html' && !pathname.startsWith('/assets/')) { res.writeHead(404); return res.end('Not found'); }
  const file = path.resolve(ROOT, '.' + pathname);
  if (!file.startsWith(ROOT + path.sep) && file !== path.join(ROOT, 'index.html'))
    return send(res, 403, { error: 'Доступ запрещён.' });
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404); return res.end('Not found'); }
    const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options':'nosniff' });
    fs.createReadStream(file).pipe(res);
  });
}
const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url).catch(() => send(res, 500, { error: 'Внутренняя ошибка сервера.' }));
  serveStatic(req, res, url);
});
server.listen(PORT, HOST, () => {
  console.log(`Сайт запущен: http://${HOST}:${PORT}`);
  console.log(`База аккаунтов: ${path.join(DATA_DIR, 'portfolio.sqlite')}`);
  console.log('Для остановки нажми Ctrl+C.');
});
process.on('SIGINT', () => { db.close(); process.exit(0); });
process.on('SIGTERM', () => { db.close(); process.exit(0); });
