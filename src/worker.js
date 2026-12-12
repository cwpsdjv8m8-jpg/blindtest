// Blind test — static site + scores (Cloudflare Pages, D1 database).
// Score = 10 pts per right answer + up to 10 pts for speed (max 1000).
// The server picks each game's songs and checks every answer, so the score can't be made up.
// Every finished game is recorded (mode, score, date) so players get a rank among all
// games; players in the top 100 can add a name. A visitor total is kept too.
// Nothing about the player (IP, cookie, device) is stored.

const MODES = __MODE_KEYS__, MAIN = MODES[0];
const TOTAL = 50, CHOICES = 8;
// song pools per mode, preview addresses and titles (filled in by build.py)
const SONGS = __SONGS__;
const SITE = '__SITE__';  // the live address: any other (preview) address can play but never writes scores
const ERR_KINDS = ['fetch', 'decode', 'decode2', 'load', 'elplay', 'start', 'swap', 'answer'];
const TOP = 100;
const MIN_GAME_MS = 60 * 1000;      // 50 questions can't honestly be played faster
const MAX_GAME_MS = 3 * 3600 * 1000;
// daily: 10 clips from the albums, 1.0 s down to 0.1 s, the same songs and choices for everyone
// that day (UTC). Picked from a secret-keyed seed, so nobody can know them in advance.
const DAY_N = 10, DAY_MIN_MS = 15 * 1000, DAY_START = '__DAY_START__';
const isDay = m => /^d:\d{4}-\d{2}-\d{2}$/.test(m);
const dayNum = d => Math.round((Date.parse(d) - Date.parse(DAY_START)) / 86400000) + 1;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const today = () => new Date().toISOString().slice(0, 10);

async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function cleanName(s) {
  s = String(s || '').normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f<>]/g, '').replace(/\s+/g, ' ').trim();
  return Array.from(s).slice(0, 16).join('').trim() || 'anonymous'; // whole characters (emoji-safe)
}

// The leaderboard (best score per name, top 100 per mode) is computed when a name is saved and kept
// in meta, so loading the page reads one row. (Computing it on every load read ~1000 rows each time.)
async function computeBoard(env) {
  const rows = await env.DB.batch(MODES.map(m =>
    env.DB.prepare('SELECT id, name AS n, score AS s, correct AS c, d FROM scores WHERE mode = ? ORDER BY score DESC, id').bind(m)));
  const out = {};
  MODES.forEach((m, i) => {
    const seen = new Set(), list = [];
    for (const e of rows[i].results) {
      const k = e.n.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k); list.push(e);
      if (list.length === TOP) break;
    }
    out[m] = list;
  });
  await env.DB.prepare("INSERT INTO meta (k, v) VALUES ('board', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(JSON.stringify(out)).run();
  return out;
}
async function board(env) {
  const row = await env.DB.prepare("SELECT v FROM meta WHERE k = 'board'").first();
  return row ? JSON.parse(row.v) : computeBoard(env);
}

// coarse browser family only, e.g. "iOS 18.5 Safari" or "Android Chrome"
function uaFamily(ua) {
  ua = String(ua || '');
  const ios = ua.match(/(?:iPhone|iPad|CPU) OS (\d+)_(\d+)/);
  const os = ios ? `iOS ${ios[1]}.${ios[2]}` : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'other';
  const br = /Discord/.test(ua) ? 'Discord' : /Instagram/.test(ua) ? 'Instagram' : /FBAN|FBAV/.test(ua) ? 'Facebook'
    : /Reddit/i.test(ua) ? 'Reddit' : /CriOS/.test(ua) ? 'Chrome' : /FxiOS|Firefox/.test(ua) ? 'Firefox'
    : /EdgiOS|Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'webview';
  return `${os} ${br}`;
}

// tokens are "<game id>.<start time>.<signature>"; minAge only applies when posting a result
async function checkToken(env, token) {
  const [id, ts, sig] = String(token || '').split('.');
  if (!id || !ts || !sig || sig !== await hmac(env.SCORE_SECRET, `${id}.${ts}`)) return { error: 'bad token' };
  const age = Date.now() - Number(ts);
  if (!(age >= 0) || age > MAX_GAME_MS) return { error: 'expired' };
  return { id, age };
}

// seeded random numbers (mulberry32), for the daily game
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
const dayRand = async (env, d, salt) => rng(parseInt((await hmac(env.SCORE_SECRET, `day:${d}:${salt}`)).slice(0, 8), 16));
const pick = (a, r = Math.random) => a[Math.floor(r() * a.length)];
function shuffle(a, r = Math.random) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
// the right song + 7 others with different titles, shuffled
function choicesFor(pool, id, k = CHOICES, r = Math.random) {
  const seen = new Set([SONGS.t[id].toLowerCase()]), out = [id];
  for (const x of shuffle(pool, r)) {
    const t = SONGS.t[x].toLowerCase();
    if (!seen.has(t)) { seen.add(t); out.push(x); }
    if (out.length === k) break;
  }
  return shuffle(out, r);
}
const question = (pool, id, k, r) => ({ p: SONGS.p[id], c: choicesFor(pool, id, k, r) });
// custom (practice) games: number of clips, of choices and of guesses per clip. Never ranked.
// custom games pick their own albums / song families (see build.py's groups)
const groupPool = groups => { const set = new Set(groups); return Object.keys(SONGS.g).map(Number).filter(id => set.has(SONGS.g[id])); };
function customOpts(c) {
  if (!c || typeof c !== 'object') return null;
  const groups = Array.isArray(c.groups) ? [...new Set(c.groups.filter(x => SONGS.groups.includes(x)))] : [];
  const pool = groupPool(groups);
  if (pool.length < 4) return { error: 'pick more songs' };
  const int = (v, lo, hi, dflt) => Math.min(hi, Math.max(lo, Number.isInteger(v) ? v : dflt));
  return { groups, n: int(c.n, 1, Math.min(100, pool.length), 20), k: int(c.k, 2, Math.min(12, pool.length), 8), tries: 1 };
}
const poolOf = g => g.opts && g.opts.groups ? groupPool(g.opts.groups) : SONGS.pools[isDay(g.mode) ? MAIN : g.mode];
// writes still work when the daily read limit is reached, but every answer needs a read: check one first
const canRead = env => env.DB.prepare("SELECT v FROM meta WHERE k = 'visitors'").first();
// When the database is unavailable (e.g. the free plan's daily read limit is reached), games still
// work: the page gets the answers and checks them itself, and the game isn't counted.
function offline(pool, qs, k, r, extra) {
  const used = new Set(qs), spare = shuffle(pool.filter(x => !used.has(x)), r).slice(0, 10);
  return json({ offline: true, qs: qs.map(x => question(pool, x, k, r)), a: qs, spare: spare.map(x => question(pool, x, k, r)), sa: spare, ...extra });
}
const readJson = async request => { try { return (await request.json()) || {}; } catch { return null; } };
// needMin: refuse games finished faster than a person can play them
async function loadGame(env, token, needMin) {
  const t = await checkToken(env, token);
  if (t.error) return { error: json({ error: t.error }, 403) };
  const g = await env.DB.prepare('SELECT * FROM games WHERE id = ?').bind(t.id).first();
  if (!g) return { error: json({ error: 'unknown game' }, 404) };
  g.qs = JSON.parse(g.qs); g.res = JSON.parse(g.res); g.opts = g.opts ? JSON.parse(g.opts) : null;
  g.total = g.opts ? g.opts.n : isDay(g.mode) ? DAY_N : TOTAL;
  const min = env.MIN_GAME_MS != null ? Number(env.MIN_GAME_MS) : isDay(g.mode) ? DAY_MIN_MS : MIN_GAME_MS; // overridable for local tests
  if (needMin && t.age < min) return { error: json({ error: 'expired' }, 403) };
  return { g };
}

export default {
  async fetch(request, env) {
    // any other database failure: a clean 503 the page understands (instead of a crash page)
    try { return await handle(request, env); }
    catch (e) { return json({ error: 'database unavailable' }, 503); }
  },
};

async function handle(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    // test deployments (any other address) can play, and read the leaderboard, but never write to it
    const live = url.origin === SITE || url.hostname === 'localhost';
    if (!live && request.method !== 'GET' && !['/api/start', '/api/answer', '/api/swap'].includes(url.pathname))
      return json({ error: 'test version: nothing is saved' }, 403);

    // new game: the server picks the 50 songs and only tells the page where the audio is and
    // the 8 titles to choose from. The right answers stay on the server, which also keeps the score.
    if (url.pathname === '/api/start' && request.method === 'POST') {
      const body = await readJson(request);
      const mode = body && body.mode;
      if (!MODES.includes(mode) && mode !== 'day') return json({ error: 'bad mode' }, 400);
      const id = crypto.randomUUID(), ts = Date.now();
      if (mode === 'day') {
        const d = today(), r = await dayRand(env, d, 'q'), pool = SONGS.pools[MAIN];
        const qs = shuffle(pool, r).slice(0, DAY_N), out = qs.map(x => question(pool, x, CHOICES, r));
        try { await canRead(env); await env.DB.prepare('INSERT INTO games (id, mode, qs, res, last, started) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(id, `d:${d}`, JSON.stringify(qs), '[]', ts, ts).run(); }
        catch { return offline(pool, qs, CHOICES, await dayRand(env, d, 'q'), { day: d, num: dayNum(d) }); }
        return json({ token: `${id}.${ts}.${await hmac(env.SCORE_SECRET, `${id}.${ts}`)}`, qs: out, day: d, num: dayNum(d) });
      }
      const opts = customOpts(body.custom);
      if (opts && opts.error) return json({ error: opts.error }, 400);
      const pool = opts ? groupPool(opts.groups) : SONGS.pools[mode];
      const qs = shuffle(pool).slice(0, opts ? opts.n : TOTAL);
      try { await canRead(env); await env.DB.prepare('INSERT INTO games (id, mode, qs, res, last, started, opts) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, mode, JSON.stringify(qs), '[]', ts, ts, opts ? JSON.stringify(opts) : null).run(); }
      catch { return offline(pool, qs, opts ? opts.k : CHOICES, Math.random, {}); }
      if (Math.random() < 0.02) // tidy up games abandoned more than a day ago
        await env.DB.prepare('DELETE FROM games WHERE started < ? AND counted = 0').bind(ts - 86400000).run().catch(() => {});
      return json({ token: `${id}.${ts}.${await hmac(env.SCORE_SECRET, `${id}.${ts}`)}`, qs: qs.map(x => question(pool, x, opts ? opts.k : CHOICES)) });
    }

    // one answer: checked here. Answers come in order and can't be changed once given.
    if (url.pathname === '/api/answer' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error } = await loadGame(env, body.token);
      if (error) return error;
      const n = body.n, now = Date.now();
      const reply = i => ({ id: g.qs[i], p: SONGS.p[g.qs[i]], pts: g.res[i][1], score: g.score, correct: g.correct });
      if (Number.isInteger(n) && n >= 0 && n < g.cur) return json(reply(n)); // resent after a lost reply
      if (n !== g.cur || n >= g.total) return json({ error: 'wrong question' }, 409);
      // answer time as measured by the page, but never less than a human can do,
      // nor more than the time that really passed since the last answer
      const said = Math.round(Number(body.ms) || 0), gap = now - g.last;
      const ms = Math.min(Math.max(said, 250), gap);
      const ok = body.choice === g.qs[n];
      // custom games with several guesses: a wrong guess with guesses left reveals nothing
      if (!ok && g.opts && g.tries + 1 < g.opts.tries) {
        const t = await env.DB.prepare('UPDATE games SET tries = tries + 1 WHERE id = ? AND cur = ? AND tries = ?').bind(g.id, n, g.tries).run();
        if (!t.meta.changes) return json({ error: 'wrong question' }, 409);
        return json({ retry: true, left: g.opts.tries - g.tries - 1 });
      }
      const pts = ok ? 10 + Math.round(10 * Math.max(0, 1 - ms / 10000)) : 0;
      g.res.push([ok ? 1 : 0, pts, said, gap]); // timings kept to spot inhuman games later
      g.score += pts; g.correct += ok ? 1 : 0;
      const upd = await env.DB.prepare('UPDATE games SET cur = cur + 1, tries = 0, score = ?, correct = ?, res = ?, last = ? WHERE id = ? AND cur = ?')
        .bind(g.score, g.correct, JSON.stringify(g.res), now, g.id, n).run();
      if (!upd.meta.changes) return json({ error: 'wrong question' }, 409);
      return json(reply(n));
    }

    // the audio of the current question can't be loaded: replace it by another song
    if (url.pathname === '/api/swap' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error } = await loadGame(env, body.token);
      if (error) return error;
      if (body.n !== g.cur || g.cur >= g.total) return json({ error: 'wrong question' }, 409);
      if (g.swaps >= 15) return json({ error: 'too many swaps' }, 429);
      const pool = poolOf(g), used = new Set(g.qs), spare = pool.filter(x => !used.has(x));
      if (!spare.length) return json({ error: 'no songs left' }, 409);
      // daily: the replacement is the same for everyone too
      const r = isDay(g.mode) ? await dayRand(env, g.mode.slice(2), `s${g.cur}:${g.swaps}`) : Math.random;
      g.qs[g.cur] = pick(spare, r);
      await env.DB.prepare('UPDATE games SET qs = ?, swaps = swaps + 1 WHERE id = ? AND cur = ?')
        .bind(JSON.stringify(g.qs), g.id, g.cur).run();
      return json(question(pool, g.qs[g.cur], g.opts ? g.opts.k : CHOICES, r));
    }

    if (url.pathname === '/api/scores' && request.method === 'GET') {
      try { return json(await board(env)); } catch { return json({ error: 'database unavailable' }, 503); }
    }

    // end of a game: count it (with the score the server kept), return its rank among all games of the mode
    if (url.pathname === '/api/played' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error } = await loadGame(env, body.token, true);
      if (error) return error;
      if (g.opts) return json({ error: 'custom games are not ranked' }, 400);
      if (g.cur < g.total) return json({ error: 'game not finished' }, 400);
      const lock = await env.DB.prepare('UPDATE games SET counted = 1 WHERE id = ? AND counted = 0').bind(g.id).run();
      if (!lock.meta.changes) return json({ error: 'already counted' }, 409);
      const { mode, score, correct } = g;
      let rows;
      try { rows = await env.DB.batch([
        env.DB.prepare('INSERT INTO plays (mode, score, correct, d, game) VALUES (?, ?, ?, ?, ?)').bind(mode, score, correct, today(), g.id),
        env.DB.prepare('SELECT COUNT(*) AS n FROM plays WHERE mode = ? AND score > ?').bind(mode, score),
        env.DB.prepare('SELECT COUNT(*) AS n FROM plays WHERE mode = ?').bind(mode),
        env.DB.prepare('SELECT COUNT(DISTINCT lower(name)) AS n FROM scores WHERE mode = ? AND score >= ?').bind(mode, score),
      ]); } catch (e) { // not recorded: let the page send it again
        await env.DB.prepare('UPDATE games SET counted = 0 WHERE id = ?').bind(g.id).run().catch(() => {});
        return json({ error: 'try again' }, 503);
      }
      const [, above, total, better] = rows;
      return json({
        rank: above.results[0].n + 1,
        total: total.results[0].n,
        // daily: rank only, no names (a replay knows the answers, so a named board would reward it)
        top100: !isDay(mode) && score > 0 && better.results[0].n < TOP,
      });
    }

    // add a name for a counted game that made the top 100 (score is taken from the server's record)
    if (url.pathname === '/api/scores' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error } = await loadGame(env, body.token, true);
      if (error) return error;
      if (g.opts || isDay(g.mode) || !g.counted) return json({ error: 'game not counted' }, 400);
      const upd = await env.DB.prepare('UPDATE games SET saved = 1 WHERE id = ? AND saved = 0').bind(g.id).run();
      if (!upd.meta.changes) return json({ error: 'already saved' }, 409);
      const better = await env.DB.prepare('SELECT COUNT(DISTINCT lower(name)) AS n FROM scores WHERE mode = ? AND score >= ? AND lower(name) != lower(?)')
        .bind(g.mode, g.score, cleanName(body.name)).first();
      if (g.score <= 0 || better.n >= TOP) return json({ error: 'not in the top 100' }, 400);
      const r = await env.DB.prepare('INSERT INTO scores (mode, name, score, correct, d, game) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
        .bind(g.mode, cleanName(body.name), g.score, g.correct, today(), g.id).first();
      const b = await computeBoard(env);
      const pos = b[g.mode].findIndex(e => e.id === r.id);
      return json({ rank: pos < 0 ? null : pos + 1, id: r.id, board: b });
    }

    // unique visitor count: the page posts once per browser (it remembers locally
    // that it already did). Nothing about the visitor is stored, only the total.
    if (url.pathname === '/api/visitors') {
      const q = request.method === 'POST'
        ? env.DB.prepare("INSERT INTO meta (k, v) VALUES ('visitors', '1') ON CONFLICT(k) DO UPDATE SET v = CAST(v AS INTEGER) + 1 RETURNING v")
        : env.DB.prepare("SELECT v FROM meta WHERE k = 'visitors'");
      const row = await q.first();
      return json({ count: Number(row && row.v) || 0 });
    }

    // anonymous error counts: day, error kind, browser family. Used to find what breaks where.
    if (url.pathname === '/api/err' && request.method === 'POST') {
      let body;
      try { body = (await request.json()) || {}; } catch { return json({ error: 'bad json' }, 400); }
      if (!ERR_KINDS.includes(body.k)) return json({ error: 'bad kind' }, 400);
      const clip = (v, n) => String(v ?? '').replace(/[^\w .:|-]/g, '').slice(0, n);
      await env.DB.prepare('INSERT INTO errs (d, k, m, ua) VALUES (?, ?, ?, ?) ON CONFLICT (d, k, m, ua) DO UPDATE SET n = n + 1')
        .bind(today(), clip(body.k, 20), clip(body.m, 60), uaFamily(request.headers.get('user-agent'))).run();
      return json({ ok: true });
    }

    return json({ error: 'not found' }, 404);
}
