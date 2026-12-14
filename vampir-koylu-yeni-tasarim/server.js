const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const ROLES = ['Köylü', 'Vampir', 'Doktor', 'Depresif', 'Keko', 'Detektif'];
const rooms = new Map();
const uid = () => crypto.randomBytes(8).toString('hex');
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const fail = m => { throw new Error(m); };

const inGame = r => r.players.filter(p => p.id !== r.modId);
const living = r => inGame(r).filter(p => p.alive);

function view(r, me) {
  const mod = me.id === r.modId, end = r.phase === 'end';
  return {
    code: r.code, phase: r.phase, isMod: mod, isHost: me.id === r.hostId, modId: r.modId,
    me: { id: me.id, name: me.name, role: me.role, alive: me.alive, ready: me.ready, pick: r.picks[me.id], seen: me.seen, kekoUsed: me.kekoUsed },
    speaker: r.speaker, buzz: r.buzz, news: r.news, winner: r.winner,
    players: r.players.map(p => ({
      id: p.id, name: p.name, alive: p.alive, ready: p.ready, online: !!p.res,
      role: mod || end || (me.role === 'Vampir' && p.role === 'Vampir') ? p.role : null,
      pick: mod && p.id in r.picks ? r.picks[p.id] : undefined
    }))
  };
}
const push = r => r.players.forEach(p => p.res && p.res.write(`data: ${JSON.stringify(view(r, p))}\n\n`));

function reset(r) {
  Object.assign(r, { phase: 'lobby', picks: {}, speaker: null, news: '', winner: null });
  r.players.forEach(p => Object.assign(p, { role: null, alive: true, ready: false, seen: null, kekoUsed: false }));
}
function checkWin(r) {
  const a = living(r), v = a.filter(p => p.role === 'Vampir').length;
  if (!v) r.winner = 'Köylüler kazandı';
  else if (v === a.length) r.winner = 'Vampirler kazandı';
  if (r.winner) r.phase = 'end';
}
function dawn(r) {
  const a = living(r), pickOf = role => a.filter(p => p.role === role).map(p => r.picks[p.id]).filter(Boolean);
  const count = {};
  pickOf('Vampir').forEach(id => count[id] = (count[id] || 0) + 1);
  const max = Math.max(0, ...Object.values(count));
  const hits = new Set();
  if (max) hits.add(shuffle(Object.keys(count).filter(id => count[id] === max))[0]);
  a.filter(p => p.role === 'Keko' && r.picks[p.id]).forEach(p => { p.kekoUsed = true; hits.add(r.picks[p.id]); });
  pickOf('Doktor').forEach(id => hits.delete(id));
  const dead = a.filter(p => hits.has(p.id));
  dead.forEach(p => p.alive = false);
  r.news = dead.length ? `Sabah oldu. Ölen: ${dead.map(p => p.name).join(', ')}` : 'Sabah oldu. Bu gece kimse ölmedi.';
  r.phase = 'day'; r.picks = {};
  checkWin(r);
}
function closeVote(r) {
  const a = living(r), count = {};
  a.forEach(p => { const t = r.picks[p.id]; if (t && t !== 'pas') count[t] = (count[t] || 0) + 1; });
  const name = id => r.players.find(p => p.id === id)?.name;
  const max = Math.max(0, ...Object.values(count));
  const top = Object.keys(count).filter(id => count[id] === max);
  const sum = Object.entries(count).map(([id, n]) => `${name(id)}: ${n}`).join(', ');
  r.phase = 'day'; r.picks = {};
  if (top.length !== 1) { r.news = `Kimse atılmadı (eşitlik ya da oy yok). ${sum}`; return; }
  const out = r.players.find(p => p.id === top[0]);
  out.alive = false;
  r.news = `${out.name} köyden atıldı. ${sum}`;
  if (out.role === 'Depresif') { r.winner = `Depresif kazandı: ${out.name}`; r.phase = 'end'; }
  else checkWin(r);
}

function act(r, me, b) {
  const mod = me.id === r.modId, host = me.id === r.hostId;
  const needMod = () => mod || fail('Bunu sadece yönetici yapabilir.');
  const target = r.players.find(p => p.id === b.target);
  const inPhase = (...x) => x.includes(r.phase) || fail('Şu an bunu yapamazsın.');
  switch (b.type) {
    case 'setMod': inPhase('lobby'); if (!host || !target) fail('Yetkin yok.'); r.modId = target.id; r.players.forEach(p => p.role = null); break;
    case 'kick': inPhase('lobby'); if (!host && b.target !== me.id) fail('Yetkin yok.');
      if (target) { target.res?.end(); r.players = r.players.filter(p => p !== target);
        if (target.id === r.hostId) r.hostId = r.players[0]?.id;
        if (target.id === r.modId) r.modId = r.hostId; } break;
    case 'setRole': needMod(); inPhase('lobby'); if (target && ROLES.includes(b.role)) target.role = b.role; break;
    case 'random': {
      needMod(); inPhase('lobby');
      const list = inGame(r), n = list.length;
      if (n < 4) fail('En az 4 oyuncu gerekli.');
      const v = Math.min(Math.max(1, +b.vampires || (n < 6 ? 1 : n < 10 ? 2 : 3)), Math.floor((n - 1) / 2));
      const deck = [...Array(v).fill('Vampir'), 'Doktor', 'Detektif', ...(n >= 5 ? ['Keko'] : []), ...(n >= 6 ? ['Depresif'] : [])];
      while (deck.length < n) deck.push('Köylü');
      shuffle(deck.slice(0, n)).forEach((role, i) => list[i].role = role); break;
    }
    case 'start': {
      needMod(); inPhase('lobby');
      const list = inGame(r);
      if (list.length < 4 || list.length > 12) fail('Oyun 4-12 oyuncuyla oynanır.');
      if (list.some(p => !p.role)) fail('Herkese rol ver.');
      const v = list.filter(p => p.role === 'Vampir').length;
      if (!v || v === list.length) fail('En az 1 vampir ve 1 vampir olmayan olmalı.');
      r.phase = 'reveal'; break;
    }
    case 'ready': inPhase('reveal'); me.ready = true; if (inGame(r).every(p => p.ready)) r.phase = 'day'; break;
    case 'forceStart': needMod(); inPhase('reveal'); r.phase = 'day'; break;
    case 'speak': needMod(); inPhase('day'); r.speaker = target?.id || null; r.buzz++; break;
    case 'night': needMod(); inPhase('day'); Object.assign(r, { phase: 'night', picks: {}, speaker: null, news: '' }); r.players.forEach(p => p.seen = null); break;
    case 'dawn': needMod(); inPhase('night'); dawn(r); break;
    case 'vote': needMod(); inPhase('day'); Object.assign(r, { phase: 'vote', picks: {}, speaker: null }); break;
    case 'closeVote': needMod(); inPhase('vote'); closeVote(r); break;
    case 'pick': {
      inPhase('night', 'vote');
      if (mod || !me.alive) fail('Seçim yapamazsın.');
      if (b.target !== 'pas' && !target?.alive) fail('Geçersiz seçim.');
      if (r.phase === 'night') {
        if (!['Vampir', 'Doktor', 'Detektif', 'Keko'].includes(me.role)) fail('Gece işin yok.');
        if (me.role === 'Keko' && me.kekoUsed) fail('Hakkını kullandın.');
        if (me.role === 'Detektif') {
          if (r.picks[me.id]) fail('Bu gece baktın.');
          if (target) me.seen = `${target.name}: ${target.role}`;
        }
      }
      r.picks[me.id] = b.target === 'pas' ? (r.phase === 'vote' ? 'pas' : '') : b.target; break;
    }
    case 'again': needMod(); reset(r); break;
    default: fail('Bilinmeyen işlem.');
  }
}

function join(b) {
  const name = String(b.name || '').trim().slice(0, 16) || fail('Adını yaz.');
  let r;
  if (b.type === 'create') {
    let code; do code = Array.from({ length: 4 }, () => 'ABCDEFGHJKMNPRSTUVYZ'[crypto.randomInt(20)]).join(''); while (rooms.has(code));
    r = { code, players: [], buzz: 0 }; reset(r); rooms.set(code, r);
  } else {
    r = rooms.get(String(b.code || '').toUpperCase()) || fail('Bu kodla oda yok.');
    if (r.phase !== 'lobby') fail('Oyun başlamış.');
    if (r.players.length >= 13) fail('Oda dolu.');
    if (r.players.some(p => p.name.toLocaleLowerCase('tr') === name.toLocaleLowerCase('tr'))) fail('Bu ad alınmış.');
  }
  const p = { id: uid(), token: uid(), name, role: null, alive: true, ready: false };
  r.players.push(p);
  if (b.type === 'create') r.hostId = r.modId = p.id;
  r.touched = Date.now(); push(r);
  return { code: r.code, token: p.token };
}

const find = (code, token) => { const r = rooms.get(code); return [r, r?.players.find(p => p.token === token)]; };
const FILES = { '/': ['index.html', 'text/html'], '/manifest.json': ['manifest.json', 'application/manifest+json'], '/icon.svg': ['icon.svg', 'image/svg+xml'] };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/events') {
    const [r, p] = find(url.searchParams.get('code'), url.searchParams.get('token'));
    if (!p) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    p.res = res; push(r);
    req.on('close', () => { if (p.res === res) { p.res = null; push(r); } });
    return;
  }
  if (url.pathname === '/api' && req.method === 'POST') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 2000) req.destroy(); });
    req.on('end', () => {
      let out = {}, status = 200;
      try {
        const b = JSON.parse(body);
        if (b.type === 'create' || b.type === 'join') out = join(b);
        else {
          const [r, p] = find(b.code, b.token);
          if (!p) { status = 404; fail('Oda kapandı.'); }
          act(r, p, b); r.touched = Date.now(); push(r);
        }
      } catch (e) { if (status === 200) status = 400; out = { error: e.message }; }
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
    });
    return;
  }
  const f = FILES[url.pathname];
  if (!f) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': f[1] + '; charset=utf-8' });
  fs.createReadStream(path.join(__dirname, 'public', f[0])).pipe(res);
}).on('error', e => {
  console.log(e.code === 'EADDRINUSE' ? `${PORT} portu dolu. Oyun zaten açık olabilir.` : e.message);
  setTimeout(() => process.exit(1), 10000);
}).listen(PORT, () => {
  console.log(`Bu bilgisayarda: http://localhost:${PORT}`);
  Object.values(require('os').networkInterfaces()).flat()
    .filter(n => n.family === 'IPv4' && !n.internal)
    .forEach(n => console.log(`Telefonlardan:   http://${n.address}:${PORT}`));
  console.log('Oyun bitene kadar bu pencereyi kapatma.');
  if (process.pkg && process.platform === 'win32') require('child_process').exec(`start http://localhost:${PORT}`);
});

setInterval(() => {
  rooms.forEach((r, c) => { if (Date.now() - r.touched > 6 * 3600e3) rooms.delete(c); });
}, 60000);
setInterval(() => rooms.forEach(r => r.players.forEach(p => p.res?.write(': ping\n\n'))), 20000);
