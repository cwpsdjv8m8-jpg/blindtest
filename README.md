# blind test

> **⚠️ Disclaimer: this project is vibe coded.**
> The code was written almost entirely by an AI (Claude), with a human testing,
> steering and deciding. It runs fine on a few fan sites, but it has not been reviewed
> line by line by an experienced developer. Use it at your own risk, read it before
> you trust it, and expect rough edges. Issues and fixes are welcome.

A music blind test for any artist: name the song from a tiny clip, 1 second down to 0.1 second.
It runs for free on Cloudflare Pages, with a small database for the leaderboard.

- 50-clip games in several modes (the albums, then everything), 8 choices, points for speed
- a **daily**: 10 clips, the same for everyone, one try a day, Wordle-style share
- **custom games**: pick albums, number of clips, choices and clip length
- an all-time **top 100** per mode, with an optional country flag and one place per device
- a results page built around your rank among every game played, with a small animation of your place
- each song in the results links to Apple Music
- day and night modes (the device's setting by default, or the button at the top)
- the server picks the songs and checks each answer, so scores can't be faked from the page
- the page gets one clip at a time, and the server times each answer itself
- no account, no cookie, no IP stored. Saving a score keeps the name typed, the flag if one was picked, and a keyed
  hash of a random number made by the browser (for the "one place per device" rule)

Audio comes from the 30-second previews that Apple's iTunes Search API provides.
No music file is hosted or shared by this project.

## Make your own

You need a free [Cloudflare](https://dash.cloudflare.com/sign-up) account, [Node.js](https://nodejs.org) and Python 3.

**1. Pick the artist.** Edit `config.json`:

| key | what it is |
| --- | --- |
| `artist` | the artist's name, as on iTunes |
| `title` | the site's title, e.g. `"daft punk blind test"` |
| `site` | your live address, e.g. `https://daftpunk-blindtest.pages.dev` (only this address saves scores; preview addresses are read-only) |
| `source_url` | link shown at the bottom of the page ("make your own"), e.g. this repository |
| `daily_start` | the date of daily #1 (`YYYY-MM-DD`, UTC), usually your launch day |
| `albums` | the studio albums, in order: they make the main mode and the daily |
| `modes` | the game modes: `pool` is `"albums"` or `"all"`; `level` 1–4 sets the colour (light blue → red). The first mode must use `"albums"` |
| `levels` | five short texts shown with the result, from the lowest to the highest (song titles work well). Optional |
| `itunes_country` | the iTunes store to search (`us`, `gb`, `fr`...) |

**2. Get the songs.**

```bash
python3 fetch_tracks.py
```

With `albums` empty, it lists what iTunes has for the artist: copy the studio albums into `config.json`
and run it again. It writes `tracks.json`. Open it and delete what you don't want
(live versions, remixes, intros...): songs in `studio` are the albums, songs in `extra` are everything else.

**3. Create the database and the project.**

```bash
npx wrangler login
npx wrangler d1 create my-blindtest
```

Put the `database_id` it prints into `wrangler.jsonc`, and set `name` / `database_name` to your project's name. Then:

```bash
npx wrangler d1 execute my-blindtest --remote --file schema.sql
npx wrangler pages project create my-blindtest --production-branch main
```

**4. Set the secret** that signs games and seeds the daily (any long random string, keep it private):

```bash
npx wrangler pages secret put SCORE_SECRET --project-name my-blindtest
```

**5. Build and deploy.**

```bash
python3 build.py
npx wrangler pages deploy dist --project-name my-blindtest --branch main
```

Deploy with `--branch test` to get a test address first: games work there, but nothing is saved.

### Updating an existing site

`schema.sql` is only for a new database (running it twice fails). On an existing site, run the migrations you
are missing, once each and in this order, **before** deploying:

| your site was made | run |
| --- | --- |
| before 2026-12-20 | `migrate-2026-12-20.sql`, then `migrate-2026-12-22.sql` |
| before 2026-12-22 | `migrate-2026-12-22.sql` |

```bash
npx wrangler d1 execute my-blindtest --remote --file migrate-2026-12-20.sql
npx wrangler d1 execute my-blindtest --remote --file migrate-2026-12-22.sql
python3 build.py
npx wrangler pages deploy dist --project-name my-blindtest --branch main
npx wrangler d1 execute my-blindtest --remote --file rebuild-hist.sql
```

The last line recounts the games finished while you were deploying. `rebuild-hist.sql` is safe to run
at any time: run it whenever the rank or the number of games looks wrong.

The 2026-12-20 version also fixes ways to cheat (answer times and clip replacements are now checked by the server),
so updating is worth it.

### Try it on your computer

```bash
npx wrangler d1 execute my-blindtest --local --file schema.sql
printf 'SCORE_SECRET=local-test\nMIN_GAME_MS=0\n' > .dev.vars
python3 build.py && npx wrangler pages dev dist
```

(For an older local database: same migrations, with `--local` instead of `--remote`.)

## How it works

- `src/template.html`: the whole page (HTML, CSS, JS, no framework). `build.py` fills in the songs and settings.
- `src/worker.js`: the server (a Cloudflare Pages worker). It starts games, serves each clip's audio address,
  checks answers, keeps the score and the leaderboard in D1.
- `schema.sql`: the database tables (for a new database). The `migrate-*.sql` files bring an older one up to date.
- `static/`: files copied as they are into `dist/`. `_routes.json` tells Cloudflare to run the worker for
  `/api/*` only, so loading the page itself doesn't count as a worker request.
- The page never gets the answers: it only gets the clip and the choices. A game that finishes too fast gets its rank, but isn't counted.
- One question at a time: starting a game returns the first clip only, each answer returns the next one
  (`/api/next` gives the current one again after a lost reply). The server knows when it handed each clip
  out, so an answer time can't be declared much shorter than it really was, and a clip that won't load can
  only be replaced 3 times per game.
- Protected names: the server can tie a name to a secret code (table `names`, keyed hash only). The page no longer
  offers to set one, since each device has one place on the board anyway, but it still asks for the code when a
  name already has one. To free a name: `DELETE FROM names WHERE name = '<name in lower case>'`.
- A game's rank is read from the `hist` table (games per mode and score), kept up to date by the worker;
  `rebuild-hist.sql` recounts it from `plays`.
- The leaderboard is cached in the database, so it costs one row read per visit. The free D1 tier
  (5 million rows read a day) holds a lot of traffic. If it's ever exceeded, the site keeps working and shows
  a "not counted until 00:00 UTC" banner.

## Notes

- This is for unofficial fan sites. Don't present it as official, and respect
  [Apple's terms for iTunes previews](https://www.apple.com/legal/internet-services/itunes/) (previews only, linked to the music).
- Preview links from Apple can change over time: run `fetch_tracks.py` again if clips stop playing.

## License

MIT, see [LICENSE](LICENSE). The flags in `static/flags.png` come from
[flag-icons](https://github.com/lipis/flag-icons) (MIT, see `static/flags-LICENSE.txt`).
