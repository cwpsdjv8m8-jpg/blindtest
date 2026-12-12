# Fills tracks.json with an artist's songs and their 30-second iTunes previews.
#
#   python3 fetch_tracks.py            lists the artist's albums found on iTunes (if config.json has none yet)
#   python3 fetch_tracks.py            with "albums" filled in: writes tracks.json
#
# Songs from the albums listed in config.json become the main pool ("studio").
# Every other song by the artist (singles, EPs, b-sides...) goes to "extra", once per title.
# Check tracks.json by hand afterwards: remove live versions, remixes, duplicates you don't want.
import json, os, re, sys, time, urllib.parse, urllib.request

d = os.path.dirname(os.path.abspath(__file__))
cfg = json.load(open(os.path.join(d, 'config.json')))
COUNTRY = cfg.get('itunes_country', 'us')

def get(params):
    url = 'https://itunes.apple.com/' + params + ('&' if '?' in params else '?') + 'country=' + COUNTRY
    for attempt in range(4):
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                return json.load(r)['results']
        except Exception as e:  # the API limits to ~20 calls a minute
            print('  retrying:', e); time.sleep(5 * (attempt + 1))
    sys.exit('iTunes API unreachable')

artist_id = cfg.get('itunes_artist_id')
if not artist_id:
    found = [x for x in get('search?entity=musicArtist&limit=5&term=' + urllib.parse.quote(cfg['artist']))]
    if not found: sys.exit('artist not found on iTunes: ' + cfg['artist'])
    print('artists found (put the right one in config.json as "itunes_artist_id"):')
    for x in found: print(f"  {x['artistId']}  {x['artistName']}  {x.get('primaryGenreName', '')}")
    artist_id = found[0]['artistId']
    print('using', artist_id)

albums = [x for x in get(f'lookup?id={artist_id}&entity=album&limit=200') if x.get('wrapperType') == 'collection']
albums.sort(key=lambda x: x.get('releaseDate', ''))
if not cfg.get('albums'):
    print('\nalbums and singles on iTunes. Copy the studio albums into config.json "albums", in order:')
    for a in albums: print(f"  {a.get('releaseDate', '')[:4]}  {a['collectionName']}  ({a.get('trackCount')} tracks)")
    sys.exit(0)

norm = lambda s: re.sub(r'\s*[\(\[].*?[\)\]]|\s+-\s+.*$', '', s).strip().lower()
wanted = {norm(a): a for a in cfg['albums']}
studio, extra, seen = [], [], set()
# albums listed in config.json first, so a song counts as an album song when it is on one of them
albums.sort(key=lambda a: (norm(a['collectionName']) not in wanted, a.get('releaseDate', '')))
for a in albums:
    name = wanted.get(norm(a['collectionName']))
    if name and any(x['a'] == name for x in studio): continue   # another edition of an album already taken
    time.sleep(3)
    for s in get(f"lookup?id={a['collectionId']}&entity=song&limit=200"):
        if s.get('wrapperType') != 'track' or not s.get('previewUrl'): continue
        key = norm(s['trackName'])
        if key in seen: continue
        seen.add(key)
        x = {'id': s['trackId'], 't': s['trackName'], 'a': name or s['collectionName'],
             'y': s.get('releaseDate', '')[:4], 'p': s['previewUrl'], 'r': s['artistName']}
        (studio if name else extra).append(x)
    print(f"  {a['collectionName']}: {'album' if name else 'other'}")

missing = [a for a in cfg['albums'] if not any(x['a'] == a for x in studio)]
if missing: print('\nnot found on iTunes (check the spelling in config.json):', missing)
json.dump({'studio': studio, 'extra': extra}, open(os.path.join(d, 'tracks.json'), 'w'), ensure_ascii=False, indent=1)
print(f'\ntracks.json: {len(studio)} album songs, {len(extra)} other songs')
