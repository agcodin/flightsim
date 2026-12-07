"""Cuts Overture Maps buildings around the airports in tools/overture_regions.json into prebuilt tiles.

usage: .venv/bin/python tools/overture_buildings.py [ICAO ...]
(needs the duckdb CLI, brew install duckdb, and numpy, tifffile and imagecodecs in the venv)

Overture merges OpenStreetMap with Microsoft's and Google's machine-learning footprints, and carries a
height for most of them (measured, mapped or estimated). The tiles match src/buildings.ts: 0.025 degree
squares, each building in the tile that holds its centroid. Buildings split into 3D parts (towers with
setbacks) are written as their parts. Output goes to public/data/buildings/: one <i>_<j>.bin per tile and
an index.json listing the tiles, which the client checks before falling back to Overpass.

Buildings with no height, no floor count and no type (most of the machine-learning footprints outside
the US) take the average building height of their ~90 m cell from the EU's GHSL built-height grid
(GHS-BUILT-H ANBH, 2018, CC BY 4.0). Its 10 degree tiles are downloaded once into vendor/ghsl/.

Tile format, little-endian. Per building: uint8 class (index into index.json "classes", 0 = unknown),
uint8 floors (0 = unknown), uint16 height in dm (0 = unknown), uint16 min height in dm, uint16 seed,
uint16 point count, then int16 east and north per point in quarter metres from the tile centre.
"""
import io, json, math, pathlib, struct, subprocess, sys, tempfile, urllib.request, zipfile, zlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / 'public/data/buildings'
TILE_DEG = 0.025
M_LAT = 110540.0
Q = 4  # quarter metres

cfg = json.loads((ROOT / 'tools/overture_regions.json').read_text())
runways = json.loads((ROOT / 'public/data/runways.json').read_text())
want = sys.argv[1:] or list(cfg['airports'])
S3 = f"s3://overturemaps-us-west-2/release/{cfg['release']}/theme=buildings"

index_path = OUT / 'index.json'
index = json.loads(index_path.read_text()) if index_path.exists() else {'classes': ['yes'], 'tiles': {}, 'airports': {}}
if index.get('release') != cfg['release']:
    index = {'classes': ['yes'], 'tiles': {}, 'airports': {}}
index['release'] = cfg['release']
classes = index['classes']


def class_id(c):
    if not c: return 0
    if c not in classes: classes.append(c)
    return classes.index(c)


def region(icao):
    pts = [(r[1], r[2]) for r in runways[icao]['rwy']] + [(r[6], r[7]) for r in runways[icao]['rwy']]
    lat = sum(p[0] for p in pts) / len(pts); lon = sum(p[1] for p in pts) / len(pts)
    km = cfg['airports'].get(icao) or cfg['radiusKm']
    dlat = km * 1000 / M_LAT; dlon = km * 1000 / (111320 * math.cos(math.radians(lat)))
    # Snapped out to whole tiles, so every tile written holds all of its buildings.
    snap = lambda v, up: (math.ceil if up else math.floor)(v / TILE_DEG) * TILE_DEG
    return snap(lat - dlat, 0), snap(lon - dlon, 0), snap(lat + dlat, 1), snap(lon + dlon, 1)


def query(s, w, n, e, out):
    box = f"bbox.xmin < {e} AND bbox.xmax > {w} AND bbox.ymin < {n} AND bbox.ymax > {s}"
    sql = f"""
LOAD spatial; LOAD httpfs; SET s3_region='us-west-2';
COPY (
  WITH b AS (
    SELECT id, coalesce(class, subtype) cls, height, num_floors, min_height, has_parts, geometry
    FROM read_parquet('{S3}/type=building/*') WHERE {box} AND NOT coalesce(is_underground, false)),
  p AS (
    SELECT id, building_id, height, num_floors, min_height, geometry
    FROM read_parquet('{S3}/type=building_part/*') WHERE {box} AND NOT coalesce(is_underground, false))
  SELECT id, cls, height, num_floors, min_height, ST_AsGeoJSON(geometry) g FROM b
    WHERE NOT (has_parts AND id IN (SELECT building_id FROM p))
  UNION ALL
  SELECT p.id, b.cls, p.height, p.num_floors, p.min_height, ST_AsGeoJSON(p.geometry) FROM p JOIN b ON p.building_id = b.id
) TO '{out}' (FORMAT json);
"""
    subprocess.run(['duckdb', '-no-agent', '-c', sql], check=True, capture_output=True)


def outer_rings(g):
    g = json.loads(g) if isinstance(g, str) else g
    if g['type'] == 'Polygon': return [g['coordinates'][0]]
    if g['type'] == 'MultiPolygon': return [p[0] for p in g['coordinates']]
    return []


GHSL = ('https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_BUILT_H_GLOBE_R2023A/'
         'GHS_BUILT_H_ANBH_E2018_GLOBE_R2023A_4326_3ss/V1-0/tiles/')
GHSL_NAME = 'GHS_BUILT_H_ANBH_E2018_GLOBE_R2023A_4326_3ss_V1_0_R{r}_C{c}'


class HeightGrid:
    """GHSL average net building height (m) per 3 arc-second cell, read a 10 degree tile at a time."""
    def __init__(self):
        self.dir = ROOT / 'vendor/ghsl'
        self.tiles = {}  # an airport region can straddle two tiles (London sits on the 0 degree edge)

    def load(self, r, c):
        import numpy, tifffile
        tif = self.dir / (GHSL_NAME.format(r=r, c=c) + '.tif')
        if not tif.exists():
            self.dir.mkdir(parents=True, exist_ok=True)
            try:
                data = urllib.request.urlopen(GHSL + GHSL_NAME.format(r=r, c=c) + '.zip', timeout=300).read()
            except urllib.error.HTTPError as e:
                if e.code == 404: return None  # open ocean: no tile
                raise
            with zipfile.ZipFile(io.BytesIO(data)) as z:
                tif.write_bytes(z.read(tif.name))
        with tifffile.TiffFile(tif) as f:
            p = f.pages[0]
            px = p.tags['ModelPixelScaleTag'].value[0]
            tie = p.tags['ModelTiepointTag'].value
            return numpy.asarray(p.asarray(), dtype=numpy.float32), tie[3], tie[4], px

    def at(self, lat, lon):
        # Tiles are 10 degrees, numbered from 89.1 N and 180.0 W (from the files' own georeference).
        r, c = int((89.09958333863592 - lat) // 10) + 1, int((lon + 180.00791612934816) // 10) + 1
        if (r, c) not in self.tiles:
            if len(self.tiles) >= 2: self.tiles.pop(next(iter(self.tiles)))
            self.tiles[r, c] = self.load(r, c)
        tile = self.tiles[r, c]
        if tile is None: return None
        a, left, top, px = tile
        y, x = int((top - lat) / px), int((lon - left) / px)
        win = a[max(0, y - 1):y + 2, max(0, x - 1):x + 2]
        win = win[win > 0]
        return float(win.mean()) if win.size else None


grid = HeightGrid()


def dm(v):
    return 0 if v is None else max(1, min(65535, round(v * 10)))


OUT.mkdir(parents=True, exist_ok=True)
for icao in want:
    if icao not in runways: print(icao, 'not in runways.json'); continue
    s, w, n, e = region(icao)
    with tempfile.TemporaryDirectory() as tmp:
        f = pathlib.Path(tmp) / 'b.json'
        query(s, w, n, e, f)
        rows = [json.loads(l) for l in f.read_text().splitlines() if l.strip()]
    from_grid = 0
    tiles = {}
    for r in rows:
        for ring in outer_rings(r['g']):
            if len(ring) < 4: continue
            clat = sum(p[1] for p in ring) / len(ring); clon = sum(p[0] for p in ring) / len(ring)
            # Footprints whose centroid falls outside the region belong to a tile not fetched in full.
            i, j = math.floor(clat / TILE_DEG), math.floor(clon / TILE_DEG)
            tlat, tlon = (i + 0.5) * TILE_DEG, (j + 0.5) * TILE_DEG
            if not (s <= tlat <= n and w <= tlon <= e): continue
            if r['height'] is None and not r['num_floors'] and not r['cls']:
                g = grid.at(clat, clon)
                if g: r['height'] = max(3.0, g); r['grid'] = True; from_grid += 1
            tiles.setdefault((i, j), []).append((r, ring, tlat, tlon))
    total = 0
    for (i, j), items in tiles.items():
        buf = bytearray()
        count = 0
        for r, ring, tlat, tlon in items:
            m_lon = 111320 * math.cos(math.radians(tlat))
            pts = [(round((p[0] - tlon) * m_lon * Q), round((p[1] - tlat) * M_LAT * Q)) for p in ring]
            if any(abs(x) > 32767 or abs(y) > 32767 for x, y in pts) or len(pts) > 65535: continue
            floors = r['num_floors'] or 0
            buf += struct.pack('<BBHHHH', class_id(r['cls']), min(255, max(0, floors)), dm(r['height']),
                               dm(r['min_height']), zlib.crc32(r['id'].encode()) & 0xFFFF, len(pts))
            buf += struct.pack(f'<{2 * len(pts)}h', *[c for p in pts for c in p])
            count += 1
        (OUT / f'{i}_{j}.bin').write_bytes(bytes(buf))
        index['tiles'][f'{i},{j}'] = count
        total += count
    n = max(1, len(rows))
    with_h = sum(1 for r in rows if r['height'] is not None and not r.get('grid'))
    index['airports'][icao] = {'buildings': total, 'tiles': len(tiles), 'withHeight': round(with_h / n, 3), 'fromGrid': round(from_grid / n, 3)}
    print(f'{icao}: {total} buildings in {len(tiles)} tiles, {with_h / n:.0%} with a height, {from_grid / n:.0%} from the GHSL grid')
    index_path.write_text(json.dumps(index, separators=(',', ':')))
