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
// The page gets one question at a time, and the server knows when it handed each one out. The answer time
// counted is the one the page measured, but never less than the time since the hand-out minus SLACK_MS
// (showing the result for 1 s, loading and decoding the clip). The first clip gets twice that.
const SLACK_MS = 4000;
const MAX_SWAPS = 3;                // clips that failed to load and were replaced, per game
const MAX_ERR_ROWS = 300;           // different error lines kept per day
const MAX_CODE_TRIES = 5;           // wrong name codes per finished game
// daily: 10 clips from the albums, 1.0 s down to 0.1 s, the same songs and choices for everyone
// that day (UTC). Picked from a secret-keyed seed, so nobody can know them in advance.
const DAY_N = 10, DAY_MIN_MS = 15 * 1000, DAY_START = '__DAY_START__';
// fewer clips when the pool is smaller than a full game
const totalOf = m => isDay(m) ? Math.min(DAY_N, SONGS.pools[MAIN].length) : Math.min(TOTAL, SONGS.pools[m].length);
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

// optional country of a named score: ISO 3166 code, shown as a flag. Chosen by the player, never guessed.
const COUNTRIES = new Set('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' '));
const cleanCC = s => { s = String(s || '').toUpperCase(); return COUNTRIES.has(s) ? s : null; };

// Letters of other alphabets that look like Latin ones: a name made only of them, or mixing them with
// Latin letters, is written in Latin, so a look-alike of somebody's name ends up being the same name.
const LOOKALIKE = Object.fromEntries([...'аaеeоoрpсcуyхxіiјjѕsһhԁdԛqԝwАAВBЕEКKМMНHОOРPСCТTХXІIЈJЅSУYοoνvιiρpΑAΒBΕEΖZΗHΙIΚKΜMΝNΟOΡPΤTΥYΧX'].reduce((a, c, i, all) => i % 2 ? a : [...a, [c, all[i + 1]]], []));
const OTHER_ALPHABET = /[\u0370-\u03ff\u0400-\u052f]/;
function cleanName(s) {
  s = String(s || '').slice(0, 400).normalize('NFKC').replace(/[\u0000-\u001f\u007f-\u009f<>]/g, '')
    .replace(/[\u115f\u1160\u3164\uffa0\u2800\u034f\u17b4\u17b5]/g, '') // blank "letters"
    // invisible format characters (zero-width, text direction...), except what emoji are built with
    .replace(/\p{Cf}/gu, ch => { const c = ch.codePointAt(0); return c === 0x200d || (c >= 0xe0020 && c <= 0xe007f) ? ch : ''; })
    .replace(/(?<!\p{Extended_Pictographic}\ufe0f?|\p{Emoji_Modifier})\u200d/gu, '')
    .replace(/(?<!\u{1f3f4}[\u{e0020}-\u{e007f}]*)[\u{e0020}-\u{e007f}]/gu, '')
    .replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/^\p{M}+/u, '') // no piles of accents
    .replace(/\s+/g, ' ').trim();
  const latin = s.replace(new RegExp(OTHER_ALPHABET.source, 'g'), ch => LOOKALIKE[ch] || ch);
  if (!OTHER_ALPHABET.test(latin) || /[a-z]/i.test(s)) s = latin;
  return Array.from(s).slice(0, 16).join('').trim() || 'anonymous'; // whole characters (emoji-safe)
}

// The leaderboard (best score per name, top 100 per mode) is computed when a name is saved and kept
// in meta, so loading the page reads one row. (Computing it on every load read ~1000 rows each time.)
async function computeBoard(env) {
  const rows = await env.DB.batch(MODES.map(m =>
    env.DB.prepare('SELECT id, name AS n, score AS s, correct AS c, d, cc, dev FROM scores WHERE mode = ? ORDER BY score DESC, id').bind(m)));
  const out = {};
  MODES.forEach((m, i) => {
    // one place per name, and one per device: a player who saves under several names keeps only their best
    const seen = new Set(), devs = new Set(), list = [];
    for (const e of rows[i].results) {
      if (!e.cc) delete e.cc; // no country: keep the board small
      const k = e.n.toLowerCase(), dv = e.dev;
      delete e.dev; // never sent to pages
      if (seen.has(k) || (dv && devs.has(dv))) continue;
      seen.add(k); if (dv) devs.add(dv); list.push(e);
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
const seedRand = async (env, msg) => rng(parseInt((await hmac(env.SCORE_SECRET, msg)).slice(0, 8), 16));
const dayRand = (env, d, salt) => seedRand(env, `day:${d}:${salt}`);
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
// the daily game: its songs and their choices, the same for everyone
async function dayQuestions(env, d) {
  const r = await dayRand(env, d, 'q'), pool = SONGS.pools[MAIN], qs = shuffle(pool, r).slice(0, DAY_N);
  return { pool, qs, out: qs.map(x => question(pool, x, CHOICES, r)) };
}
// Question i of a game, as sent to the page. Its choices are always the same for a given game and song
// (asking twice must not give two lists whose only common title is the answer).
async function questionOf(env, g, i) {
  const pool = poolOf(g), id = g.qs[i], k = g.opts ? g.opts.k : CHOICES;
  if (isDay(g.mode)) {
    const d = g.mode.slice(2), dq = await dayQuestions(env, d);
    return dq.qs[i] === id ? dq.out[i] : question(pool, id, k, await dayRand(env, d, `c${id}`)); // a replaced clip
  }
  return question(pool, id, k, await seedRand(env, `c:${g.id}:${id}`));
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
  g.total = g.opts ? g.opts.n : totalOf(g.mode);
  const min = env.MIN_GAME_MS != null ? Number(env.MIN_GAME_MS) : isDay(g.mode) ? DAY_MIN_MS : MIN_GAME_MS * totalOf(g.mode) / TOTAL; // overridable for local tests
  const fast = t.age < min;
  if (needMin && fast) return { error: json({ error: 'expired' }, 403) };
  return { g, fast };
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
    // pages of other sites can't post here from their visitors' browsers
    const origin = request.headers.get('origin');
    if (origin && request.method !== 'GET' && origin !== url.origin) return json({ error: 'bad origin' }, 403);
    if (!live && request.method !== 'GET' && !['/api/start', '/api/answer', '/api/swap', '/api/next', '/api/played'].includes(url.pathname))
      return json({ error: 'test version: nothing is saved' }, 403);

    // new game: the server picks the 50 songs and tells the page, one clip at a time, where the audio is
    // and the 8 titles to choose from. The right answers stay on the server, which also keeps the score.
    if (url.pathname === '/api/start' && request.method === 'POST') {
      const body = await readJson(request);
      const mode = body && body.mode;
      if (!MODES.includes(mode) && mode !== 'day') return json({ error: 'bad mode' }, 400);
      const id = crypto.randomUUID(), ts = Date.now();
      if (mode === 'day') {
        const d = today(), { pool, qs, out } = await dayQuestions(env, d);
        try { await canRead(env); await env.DB.prepare('INSERT INTO games (id, mode, qs, res, last, started) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(id, `d:${d}`, JSON.stringify(qs), '[]', ts, ts).run(); }
        catch { return offline(pool, qs, CHOICES, await dayRand(env, d, 'q'), { day: d, num: dayNum(d) }); }
        return json({ token: `${id}.${ts}.${await hmac(env.SCORE_SECRET, `${id}.${ts}`)}`, qs: [out[0]], total: qs.length, day: d, num: dayNum(d) });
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
      return json({ token: `${id}.${ts}.${await hmac(env.SCORE_SECRET, `${id}.${ts}`)}`, qs: [await questionOf(env, { id, mode, qs, opts }, 0)], total: qs.length });
    }

    // one answer: checked here. Answers come in order and can't be changed once given.
    if (url.pathname === '/api/answer' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error } = await loadGame(env, body.token);
      if (error) return error;
      const n = body.n, now = Date.now();
      // the reply also brings the next clip
      const reply = async i => ({ id: g.qs[i], p: SONGS.p[g.qs[i]], pts: g.res[i][1], score: g.score, correct: g.correct,
        ...(i + 1 < g.total ? { next: await questionOf(env, g, i + 1) } : {}) });
      if (Number.isInteger(n) && n >= 0 && n < g.cur) return json(await reply(n)); // resent after a lost reply
      if (n !== g.cur || n >= g.total) return json({ error: 'wrong question' }, 409);
      // answer time as measured by the page, but never less than a human can do, nor much less than the
      // time since the clip was handed out, nor more than that time
      const said = Math.round(Number(body.ms) || 0), gap = now - g.last;
      const slack = (env.SLACK_MS != null ? Number(env.SLACK_MS) : SLACK_MS) * (n ? 1 : 2); // overridable for local tests
      const ms = Math.min(Math.max(said, 250, gap - slack), gap);
      const ok = body.choice === g.qs[n];
      // custom games with several guesses: a wrong guess with guesses left reveals nothing
      if (!ok && g.opts && g.tries + 1 < g.opts.tries) {
        const t = await env.DB.prepare('UPDATE games SET tries = tries + 1 WHERE id = ? AND cur = ? AND tries = ?').bind(g.id, n, g.tries).run();
        if (!t.meta.changes) return json({ error: 'wrong question' }, 409);
        return json({ retry: true, left: g.opts.tries - g.tries - 1 });
      }
      const pts = ok ? 10 + Math.round(10 * Math.max(0, 1 - ms / 10000)) : 0;
      g.res.push([ok ? 1 : 0, pts, said, gap, ms]); // timings kept to spot inhuman games later (ms: the time counted)
      g.score += pts; g.correct += ok ? 1 : 0;
      const upd = await env.DB.prepare('UPDATE games SET cur = cur + 1, tries = 0, score = ?, correct = ?, res = ?, last = ?, sent = 1 WHERE id = ? AND cur = ?')
        .bind(g.score, g.correct, JSON.stringify(g.res), now, g.id, n).run();
      if (!upd.meta.changes) return json({ error: 'wrong question' }, 409);
      return json(await reply(n));
    }

    // the current clip, when the page doesn't have it yet (a lost reply).
    // If it was never handed out, the clock of that clip starts here.
    if (url.pathname === '/api/next' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error } = await loadGame(env, body.token);
      if (error) return error;
      if (body.n !== g.cur || g.cur >= g.total) return json({ error: 'wrong question' }, 409);
      if (!g.sent) await env.DB.prepare('UPDATE games SET sent = 1, last = ? WHERE id = ? AND cur = ? AND sent = 0').bind(Date.now(), g.id, g.cur).run();
      return json(await questionOf(env, g, g.cur));
    }

    // the audio of the current question can't be loaded: replace it by another song
    if (url.pathname === '/api/swap' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error } = await loadGame(env, body.token);
      if (error) return error;
      if (body.n !== g.cur || g.cur >= g.total) return json({ error: 'wrong question' }, 409);
      if (g.swaps >= MAX_SWAPS) return json({ error: 'too many swaps' }, 429);
      const pool = poolOf(g), used = new Set(g.qs), spare = pool.filter(x => !used.has(x));
      if (!spare.length) return json({ error: 'no songs left' }, 409);
      // daily: the replacement is the same for everyone too
      const r = isDay(g.mode) ? await dayRand(env, g.mode.slice(2), `s${g.cur}:${g.swaps}`) : Math.random;
      g.qs[g.cur] = pick(spare, r);
      // only one of several swaps sent together goes through; the clock restarts with the new clip
      const upd = await env.DB.prepare('UPDATE games SET qs = ?, swaps = swaps + 1, sent = 1, last = ? WHERE id = ? AND cur = ? AND swaps = ?')
        .bind(JSON.stringify(g.qs), Date.now(), g.id, g.cur, g.swaps).run();
      if (!upd.meta.changes) return json({ error: 'wrong question' }, 409);
      return json(await questionOf(env, g, g.cur));
    }

    if (url.pathname === '/api/scores' && request.method === 'GET') {
      try { return json(await board(env)); } catch { return json({ error: 'database unavailable' }, 503); }
    }

    // end of a game: count it (with the score the server kept), return its rank among all games of the mode
    if (url.pathname === '/api/played' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error, fast } = await loadGame(env, body.token, false);
      if (error) return error;
      if (g.opts) return json({ error: 'custom games are not ranked' }, 400);
      if (g.cur < g.total) return json({ error: 'game not finished' }, 400);
      // played too fast to count, or on a test deployment: the place it would have, and nothing is written
      if (fast || !live) {
        const [above, total] = await env.DB.batch([
          env.DB.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM hist WHERE mode = ? AND score > ?').bind(g.mode, g.score),
          env.DB.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM hist WHERE mode = ?').bind(g.mode),
        ]);
        return json({ rank: above.results[0].n + 1, total: total.results[0].n + 1, top100: false, counted: false, fast });
      }
      const lock = await env.DB.prepare('UPDATE games SET counted = 1 WHERE id = ? AND counted = 0').bind(g.id).run();
      if (!lock.meta.changes) return json({ error: 'already counted' }, 409);
      const { mode, score, correct } = g;
      let rows;
      try { rows = await env.DB.batch([
        env.DB.prepare('INSERT INTO plays (mode, score, correct, d, game) VALUES (?, ?, ?, ?, ?)').bind(mode, score, correct, today(), g.id),
        // games per score are kept in hist: counting them in plays would read every game of the mode each time
        env.DB.prepare('INSERT INTO hist (mode, score, n) VALUES (?, ?, 1) ON CONFLICT (mode, score) DO UPDATE SET n = n + 1').bind(mode, score),
        env.DB.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM hist WHERE mode = ? AND score > ?').bind(mode, score),
        env.DB.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM hist WHERE mode = ?').bind(mode),
      ]); } catch (e) { // not recorded: let the page send it again
        await env.DB.prepare('UPDATE games SET counted = 0 WHERE id = ?').bind(g.id).run().catch(() => {});
        return json({ error: 'try again' }, 503);
      }
      const [, , above, total] = rows;
      // in the top 100 names? the kept leaderboard tells (best score per name, highest first)
      let top100 = false;
      if (!isDay(mode) && score > 0) { const b = (await board(env).catch(() => ({})))[mode] || []; top100 = b.length < TOP || b[TOP - 1].s < score; }
      return json({
        rank: above.results[0].n + 1,
        total: total.results[0].n,
        // daily: rank only, no names (a replay knows the answers, so a named board would reward it)
        top100,
      });
    }

    // add a name for a counted game that made the top 100 (score is taken from the server's record)
    if (url.pathname === '/api/scores' && request.method === 'POST') {
      const body = await readJson(request);
      if (!body) return json({ error: 'bad json' }, 400);
      const { g, error } = await loadGame(env, body.token, true);
      if (error) return error;
      if (g.opts || isDay(g.mode) || !g.counted) return json({ error: 'game not counted' }, 400);
      if (g.saved) return json({ error: 'already saved' }, 409);
      const name = cleanName(body.name), key = name.toLowerCase();
      const better = await env.DB.prepare('SELECT COUNT(DISTINCT lower(name)) AS n FROM scores WHERE mode = ? AND score >= ? AND lower(name) != lower(?)')
        .bind(g.mode, g.score, name).first();
      if (g.score <= 0 || better.n >= TOP) return json({ error: 'not in the top 100' }, 400);
      // Optional secret code: the first score saved under a new name can set one, and the name then
      // only takes scores that come with it. Only a keyed hash of the code is kept. A name already on
      // the board without a code can't be given one (anybody could lock a known player out).
      const code = String(body.code || '').slice(0, 64);
      const owner = await env.DB.prepare('SELECT h FROM names WHERE name = ?').bind(key).first();
      let claim = null;
      if (owner || code) {
        const h = await hmac(env.SCORE_SECRET, `name:${key}:${code}`);
        if (owner && owner.h !== h) {
          if (g.tries >= MAX_CODE_TRIES) return json({ error: 'too many wrong codes' }, 429);
          await env.DB.prepare('UPDATE games SET tries = tries + 1 WHERE id = ?').bind(g.id).run(); // tries is free once the game is over
          return json({ error: 'this name is protected: wrong code' }, 403);
        }
        if (!owner) {
          if (code.length < 4) return json({ error: 'code too short (4 characters at least)' }, 400);
          if (await env.DB.prepare('SELECT 1 FROM scores WHERE lower(name) = ? LIMIT 1').bind(key).first())
            return json({ error: 'this name is already on the board: leave the code empty, or pick another name' }, 403);
          claim = h;
        }
      }
      const upd = await env.DB.prepare('UPDATE games SET saved = 1 WHERE id = ? AND saved = 0').bind(g.id).run();
      if (!upd.meta.changes) return json({ error: 'already saved' }, 409);
      if (claim) {
        const c = await env.DB.prepare('INSERT INTO names (name, h, d) VALUES (?, ?, ?) ON CONFLICT (name) DO NOTHING').bind(key, claim, today()).run();
        if (!c.meta.changes) { // somebody took the name a moment ago: this game can still be saved
          await env.DB.prepare('UPDATE games SET saved = 0 WHERE id = ?').bind(g.id).run();
          return json({ error: 'this name is protected: wrong code' }, 403);
        }
      }
      // the device: a random id the page keeps, stored only as a keyed hash (it can't be traced back to anything)
      const devId = /^[0-9a-f]{32}$/.test(String(body.dev || '')) ? (await hmac(env.SCORE_SECRET, `dev:${body.dev}`)).slice(0, 24) : null;
      const r = await env.DB.prepare('INSERT INTO scores (mode, name, score, correct, d, game, cc, dev) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
        .bind(g.mode, name, g.score, g.correct, today(), g.id, cleanCC(body.cc), devId).first();
      const b = await computeBoard(env);
      const pos = (b[g.mode] || []).findIndex(e => e.id === r.id);
      return json({ rank: pos < 0 ? null : pos + 1, id: r.id, board: b, name, protected: !!(owner || claim) });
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
      const line = [today(), clip(body.k, 20), clip(body.m, 60), uaFamily(request.headers.get('user-agent'))];
      const upd = await env.DB.prepare('UPDATE errs SET n = n + 1 WHERE d = ? AND k = ? AND m = ? AND ua = ?').bind(...line).run();
      if (!upd.meta.changes) // a new line, unless the day already has too many (made-up messages can't fill the table)
        await env.DB.prepare('INSERT INTO errs (d, k, m, ua) SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM errs WHERE d = ?) < ? ON CONFLICT (d, k, m, ua) DO UPDATE SET n = n + 1')
          .bind(...line, line[0], MAX_ERR_ROWS).run();
      return json({ ok: true });
    }

    return json({ error: 'not found' }, 404);
}
