"""Builds public/data/runways.json from OurAirports (public domain) for runways >= 3000 ft with both ends located."""
import csv, json, sys, pathlib
runways_csv, airports_csv, out = sys.argv[1:4]
names = {r['ident']: (r['name'], r['iata_code'], r['municipality']) for r in csv.DictReader(open(airports_csv, encoding='utf-8'))}
db = {}
for r in csv.DictReader(open(runways_csv, encoding='utf-8')):
    try:
        if r['closed'] == '1' or int(r['length_ft'] or 0) < 3000: continue
        le = [float(r['le_latitude_deg']), float(r['le_longitude_deg'])]
        he = [float(r['he_latitude_deg']), float(r['he_longitude_deg'])]
    except ValueError:
        continue
    def f(x, d=0.0):
        try: return float(x)
        except ValueError: return d
    n = names.get(r['airport_ident'], ('', '', ''))
    a = db.setdefault(r['airport_ident'], {'name': n[0], 'iata': n[1], 'city': n[2], 'rwy': []})
    a['rwy'].append([r['le_ident'], *le, f(r['le_elevation_ft']), f(r['le_displaced_threshold_ft']),
                     r['he_ident'], *he, f(r['he_elevation_ft']), f(r['he_displaced_threshold_ft']),
                     int(r['length_ft']), int(f(r['width_ft'], 150))])
json.dump(db, open(out, 'w'), separators=(',', ':'))
print(len(db), 'airports')
