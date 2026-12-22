# Builds the site into dist/ from config.json + tracks.json + src/.
# Usage: python3 build.py
import html, json, os, shutil

d = os.path.dirname(os.path.abspath(__file__))
cfg = json.load(open(os.path.join(d, 'config.json')))
data = json.load(open(os.path.join(d, 'tracks.json')))

ALBUMS = cfg['albums']
OTHER = 'other songs'
for x in data['studio']:
    assert x['a'] in ALBUMS, f"album not in config.json: {x['a']}"
    x['g'] = x['a']
for x in data['extra']:
    x['g'] = OTHER
GROUPS = [a for a in ALBUMS if any(x['a'] == a for x in data['studio'])] + ([OTHER] if data['extra'] else [])

modes = cfg['modes']
assert modes and all(m['pool'] in ('albums', 'all') for m in modes), 'each mode needs "pool": "albums" or "all"'
assert modes[0]['pool'] == 'albums', 'the first mode is the main one (and the daily) and must use the albums'

def pool(m):
    ids = [x['id'] for x in data['studio']]
    return ids + [x['id'] for x in data['extra']] if m['pool'] == 'all' else ids

# shown with the result, from the lowest to the highest
LEVELS = cfg.get('levels') or ['keep listening', 'not bad', 'true fan', 'hardcore fan', 'nothing gets past you']
assert len(LEVELS) == 5, '"levels" needs exactly 5 texts'

artist = cfg['artist']
title = cfg.get('title') or f'{artist.lower()} blind test'
esc = html.escape
buttons = '\n'.join(
    f'<button class="mode lv{min(4, m.get("level", i + 1))}" data-mode="{esc(m["key"])}"><b>{esc(m["name"])}</b><i class="pb"></i>'
    f'<span>{esc(m["desc"])} &middot; {len(pool(m))} songs</span></button>'
    for i, m in enumerate(modes))

# the page gets titles only: the audio addresses stay on the server, so the answer can't be read from the page
page = {k: [{f: v for f, v in x.items() if f != 'p'} for x in data[k]] for k in ('studio', 'extra')}
page['groups'] = GROUPS
dumps = lambda o: json.dumps(o, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')

t = open(os.path.join(d, 'src', 'template.html')).read()
for k, v in {
    '__TRACKS__': dumps(page),
    '__MODE_BUTTONS__': buttons,
    '__MODES_JS__': dumps({m['key']: m['name'] for m in modes}),
    '__CLIPS_JS__': dumps({m['key']: min(50, len(pool(m))) for m in modes}),
    '__TITLE_JS__': dumps(title),
    '__LEVELS_JS__': dumps(LEVELS),
    '__MAIN__': modes[0]['key'],
    '__ALL__': modes[-1]['key'],
    '__N_ALBUMS__': str(len([g for g in GROUPS if g != OTHER])),
    '__H1__': esc(title).replace(' blind test', '<br>blind test'),
    '__TITLE__': esc(title),
    '__ARTIST_LC__': esc(artist.lower()),
    '__ARTIST__': esc(artist),
    '__SITE__': cfg['site'].rstrip('/'),
    '__SOURCE_URL__': esc(cfg.get('source_url', '')),
    '__DAY_START__': cfg['daily_start'],
}.items():
    t = t.replace(k, v)
assert '__' not in t.replace('__proto__', ''), 'unfilled placeholder in template'

allt = data['studio'] + data['extra']
songs = {'pools': {m['key']: pool(m) for m in modes},
         'p': {x['id']: x['p'] for x in allt}, 't': {x['id']: x['t'] for x in allt},
         'g': {x['id']: x['g'] for x in allt}, 'groups': GROUPS}
w = open(os.path.join(d, 'src', 'worker.js')).read()
for k, v in {'__SONGS__': dumps(songs), '__MODE_KEYS__': dumps([m['key'] for m in modes]),
             '__SITE__': cfg['site'].rstrip('/'), '__DAY_START__': cfg['daily_start']}.items():
    w = w.replace(k, v)

dist = os.path.join(d, 'dist')
os.makedirs(dist, exist_ok=True)
open(os.path.join(dist, 'index.html'), 'w').write(t)
open(os.path.join(dist, '_worker.js'), 'w').write(w)
for f in os.listdir(os.path.join(d, 'static')):
    shutil.copy(os.path.join(d, 'static', f), os.path.join(dist, f))
print('built', len(data['studio']), 'album songs +', len(data['extra']), 'other songs ->', dist)
