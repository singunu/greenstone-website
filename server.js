/* ㈜그린석재 홈페이지 — 풀스택 서버 (정적 사이트 + 문의 게시판 API, 의존성 없음)
   실행:  node server.js            (기본 8080, PORT 환경변수 또는 첫 인자로 변경)

   - 문의 데이터: _data/inquiries.json (INQUIRY_DATA_DIR 환경변수로 변경 가능)
   - 관리자 열람: 시작 시 콘솔에 표시되는 키로  /board.html?key=<키>
     (키 파일 _data/admin_key.txt — 최초 실행 시 자동 생성)
   - GitHub Pages 등 정적 호스팅에서는 이 서버 없이도 사이트가 동작하며,
     게시판만 "전화 안내" 폴백으로 표시됩니다. */

const http   = require('http');
const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || Number(process.argv[2]) || 8080;

const DATA_DIR  = process.env.INQUIRY_DATA_DIR || path.join(ROOT, '_data');
const DATA_FILE = path.join(DATA_DIR, 'inquiries.json');
const KEY_FILE  = path.join(DATA_DIR, 'admin_key.txt');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, crypto.randomBytes(12).toString('hex'), 'utf8');
const ADMIN_KEY = fs.readFileSync(KEY_FILE, 'utf8').trim();

function loadInquiries(){
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch (_) { return []; }
}
function saveInquiries(list){
  fs.writeFileSync(DATA_FILE, JSON.stringify(list, null, 1), 'utf8');
}
function maskName(s){
  s = String(s);
  if (s.length <= 1) return s + '*';
  if (s.length === 2) return s[0] + '*';
  return s[0] + '*'.repeat(Math.min(s.length - 2, 4)) + s[s.length - 1];
}
function hashPw(pw, salt){
  return crypto.createHash('sha256').update(salt + '|' + pw).digest('hex');
}
function pwMatches(q, pw){
  if (!q.pwSalt || !q.pwHash || typeof pw !== 'string') return false;
  const h = Buffer.from(hashPw(pw, q.pwSalt), 'hex');
  const s = Buffer.from(q.pwHash, 'hex');
  return h.length === s.length && crypto.timingSafeEqual(h, s);
}
function publicView(q){
  const v = { id: q.id, title: q.title, name: maskName(q.name), date: q.date, status: q.status, public: !!q.public, hasReply: !!q.reply };
  if (q.public){ v.body = q.body; v.reply = q.reply || ''; }
  return v;
}
function fullView(q){
  return { id: q.id, title: q.title, name: q.name, contact: q.contact, body: q.body, reply: q.reply || '', date: q.date, status: q.status, public: !!q.public };
}
function sendJSON(res, code, obj){
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}
function readBody(req, res, limit, cb){
  let raw = '';
  req.on('data', c => { raw += c; if (raw.length > limit) req.destroy(); });
  req.on('end', () => {
    let b;
    try { b = JSON.parse(raw); } catch (_) { return sendJSON(res, 400, { error: '요청 형식 오류' }); }
    cb(b);
  });
}

const lastPostByIP = new Map();   // 도배 방지: IP당 30초 간격
const pwFailByIP   = new Map();   // 비밀번호 무차별 대입 방지: 10분 내 8회 실패 시 차단

function pwGuard(ip){
  const rec = pwFailByIP.get(ip);
  if (!rec) return true;
  if (Date.now() - rec.ts > 10 * 60 * 1000){ pwFailByIP.delete(ip); return true; }
  return rec.fails < 8;
}
function pwFail(ip){
  const rec = pwFailByIP.get(ip) || { fails: 0, ts: Date.now() };
  rec.fails++; rec.ts = Date.now();
  pwFailByIP.set(ip, rec);
}

function handleAPI(req, res, pathname, query){
  const ip = req.socket.remoteAddress || '?';

  if (req.method === 'GET' && pathname === '/api/inquiries'){
    const list = loadInquiries();
    if (query.get('key') === ADMIN_KEY){
      return sendJSON(res, 200, { admin: true, items: list.map(fullView) });
    }
    return sendJSON(res, 200, { admin: false, items: list.map(publicView) });
  }

  if (req.method === 'POST' && pathname === '/api/inquiry'){
    readBody(req, res, 32 * 1024, b => {
      if (b.website) return sendJSON(res, 200, { ok: true });   // 허니팟 — 봇은 조용히 무시

      const last = lastPostByIP.get(ip) || 0;
      if (Date.now() - last < 30 * 1000) return sendJSON(res, 429, { error: '잠시 후 다시 시도해 주세요.' });

      const title    = String(b.title    || '').trim().slice(0, 100);
      const name     = String(b.name     || '').trim().slice(0, 40);
      const contact  = String(b.contact  || '').trim().slice(0, 60);
      const body     = String(b.body     || '').trim().slice(0, 4000);
      const password = String(b.password || '');
      if (!title || !name || !contact || !body) return sendJSON(res, 400, { error: '필수 항목이 비었습니다.' });
      if (password.length < 4 || password.length > 30) return sendJSON(res, 400, { error: '비밀번호는 4~30자로 입력해 주세요.' });
      if (b.consent !== true) return sendJSON(res, 400, { error: '개인정보 수집·이용 동의가 필요합니다.' });

      const salt = crypto.randomBytes(8).toString('hex');
      const list = loadInquiries();
      const id = list.length ? list[list.length - 1].id + 1 : 1;
      list.push({
        id, title, name, contact, body,
        public: b.isPublic === true,
        pwSalt: salt, pwHash: hashPw(password, salt),
        reply: '',
        date: new Date().toISOString().slice(0, 10),
        status: '대기',
      });
      saveInquiries(list);
      lastPostByIP.set(ip, Date.now());
      return sendJSON(res, 200, { ok: true, id });
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/inquiry-view'){
    readBody(req, res, 4096, b => {
      const list = loadInquiries();
      const q = list.find(x => x.id === Number(b.id));
      if (!q) return sendJSON(res, 404, { error: '해당 문의가 없습니다.' });
      if (b.key === ADMIN_KEY) return sendJSON(res, 200, { ok: true, item: fullView(q) });
      if (!pwGuard(ip)) return sendJSON(res, 429, { error: '시도 횟수를 초과했습니다. 10분 후 다시 시도해 주세요.' });
      if (!pwMatches(q, String(b.password || ''))){
        pwFail(ip);
        return sendJSON(res, 403, { error: '비밀번호가 일치하지 않습니다.' });
      }
      return sendJSON(res, 200, { ok: true, item: fullView(q) });
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/inquiry-delete'){
    readBody(req, res, 4096, b => {
      const list = loadInquiries();
      const i = list.findIndex(x => x.id === Number(b.id));
      if (i < 0) return sendJSON(res, 404, { error: '해당 문의가 없습니다.' });
      const q = list[i];
      const isAdmin = b.key === ADMIN_KEY;
      if (!isAdmin){
        if (!pwGuard(ip)) return sendJSON(res, 429, { error: '시도 횟수를 초과했습니다. 10분 후 다시 시도해 주세요.' });
        if (!pwMatches(q, String(b.password || ''))){
          pwFail(ip);
          return sendJSON(res, 403, { error: '비밀번호가 일치하지 않습니다.' });
        }
      }
      list.splice(i, 1);
      saveInquiries(list);
      return sendJSON(res, 200, { ok: true });
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/inquiry-reply'){
    readBody(req, res, 16 * 1024, b => {
      if (b.key !== ADMIN_KEY) return sendJSON(res, 403, { error: '권한 없음' });
      const list = loadInquiries();
      const q = list.find(x => x.id === Number(b.id));
      if (!q) return sendJSON(res, 404, { error: '해당 문의가 없습니다.' });
      q.reply = String(b.reply || '').trim().slice(0, 4000);
      q.status = q.reply ? '답변완료' : '대기';
      saveInquiries(list);
      return sendJSON(res, 200, { ok: true });
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/inquiry-status'){
    readBody(req, res, 4096, b => {
      if (b.key !== ADMIN_KEY) return sendJSON(res, 403, { error: '권한 없음' });
      const list = loadInquiries();
      const q = list.find(x => x.id === Number(b.id));
      if (!q) return sendJSON(res, 404, { error: '해당 문의 없음' });
      q.status = b.status === '답변완료' ? '답변완료' : '대기';
      saveInquiries(list);
      return sendJSON(res, 200, { ok: true });
    });
    return;
  }

  sendJSON(res, 404, { error: 'no such api' });
}

const MIME = {
  '.html':'text/html; charset=utf-8',
  '.css' :'text/css; charset=utf-8',
  '.js'  :'text/javascript; charset=utf-8',
  '.mjs' :'text/javascript; charset=utf-8',
  '.json':'application/json; charset=utf-8',
  '.svg' :'image/svg+xml',
  '.png' :'image/png',
  '.jpg' :'image/jpeg',
  '.jpeg':'image/jpeg',
  '.webp':'image/webp',
  '.avif':'image/avif',
  '.woff2':'font/woff2',
  '.ttf' :'font/ttf',
  '.csv' :'text/csv; charset=utf-8',
};

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  let p = decodeURIComponent(u.pathname);

  if (p.startsWith('/api/')) return handleAPI(req, res, p, u.searchParams);

  // 문의 데이터 폴더는 정적으로 절대 내주지 않는다 (PII)
  if (p.includes('/_data/') || p === '/server.js' || p === '/Dockerfile'){ res.writeHead(403); return res.end('forbidden'); }

  if (p.endsWith('/')) p += 'index.html';

  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('forbidden'); }

  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type':'text/plain; charset=utf-8' });
      return res.end('404  ' + p);
    }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
});

server.listen(PORT, () => {
  console.log('READY http://localhost:' + PORT + '/');
  console.log('ADMIN http://localhost:' + PORT + '/board.html?key=' + ADMIN_KEY + '   (문의 관리자)');
});
