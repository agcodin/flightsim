"""Fits stock JSBSim flight models to the FlightGear 3D models.

For each aircraft the main gear keeps its FDM position (so the CG-to-gear balance and
rotation behaviour stay as JSBSim tuned them), and the 3D model is slid to match it.
The nose gear, track and wheel height then come from the 3D model, so the wheels
touch the runway where the model shows them.

Writes public/fdm/aircraft/<id>/<id>.xml, copies the engine files, and prints the
numbers src/aircraft.ts needs (model offset from the VRP and start height).
"""
import re, shutil, pathlib, json

ROOT = pathlib.Path(__file__).resolve().parent.parent
JSB = ROOT / 'vendor/jsbsim'
OUT = ROOT / 'public/fdm'
M = 39.3701

# Wheel contact points measured in the converted glTF (x left, y up, z forward, metres).
FLEET = {
    # Nosewheel limits are raised to tiller values so the aircraft can turn onto gate lead-in lines.
    # The controls scale steering down with ground speed, so pedal steering stays gentle at speed.
    '737-800': dict(fdm='737', nose=(15.50, -2.86), main=(-0.29, -3.07, 2.88), engines=['CFM56'],
                    patch=[(r'(<max_steer unit="DEG">)\s*35\s*(</max_steer>)', r'\g<1> 70 \g<2>')]),
    # JSBSim's A320 is so pitch-stable (Cmalpha -4/rad) that full up elevator only reaches ~8° alpha,
    # which stalls it out above Vref with full flaps. -2/rad lets it reach the wing's real maximum.
    'A320':    dict(fdm='A320', nose=(13.655, -4.34), main=(1.13, -4.39, 3.86), engines=['CFM56_5'],
                    patch=[(r'(Pitch_moment_due_to_alpha</description>.*?<value>)-4\.0000(</value>)', r'\g<1>-2.0000\g<2>'),
                           (r'(<max_steer unit="DEG">)\s*5\s*(</max_steer>)', r'\g<1> 70 \g<2>'),
                           # Its tyres have static and dynamic friction swapped (0.5 / 0.8): a sliding
                           # tyre gripping harder than a rolling one makes the nosewheel skid in turns.
                           (r'<static_friction> 0\.5 </static_friction>(\s*)<dynamic_friction> 0\.8 </dynamic_friction>',
                            r'<static_friction> 0.8 </static_friction>\1<dynamic_friction> 0.5 </dynamic_friction>', 0)]),
    # The C172's 10° nosewheel turns tighter on the ground with differential braking; 30° stands in for it.
    'c172p':   dict(fdm='c172p', nose=(1.115, -1.37), main=(-0.53, -1.33, 1.11), engines=['eng_io320', 'prop_75in2f'],
                    patch=[(r'(<max_steer unit="DEG">)\s*10\s*(</max_steer>)', r'\g<1> 30 \g<2>')]),
}

def xyz(t, name):
    m = re.search(rf'<location name="{name}" unit="IN">\s*<x>\s*([-\d.]+)\s*</x>\s*<y>\s*([-\d.]+)\s*</y>\s*<z>\s*([-\d.]+)', t)
    return tuple(float(v) for v in m.groups())

def set_loc(block, x, y, z):
    return re.sub(r'<x>.*?</x>\s*<y>.*?</y>\s*<z>.*?</z>',
                  f'<x> {x:.1f} </x>\n                <y> {y:.1f} </y>\n                <z> {z:.1f} </z>', block, count=1, flags=re.S)

out = {}
for ac, f in FLEET.items():
    t = (JSB / 'aircraft' / f['fdm'] / (f['fdm'] + '.xml')).read_text()
    vrp, cg = xyz(t, 'VRP'), xyz(t, 'CG')
    contacts = list(re.finditer(r'<contact type="BOGEY" name="[^"]+">.*?</contact>|<contact name="[^"]+" type="BOGEY">.*?</contact>', t, re.S))
    nose_c, left_c, right_c = contacts[:3]
    main_x = float(re.search(r'<x>\s*([-\d.]+)', left_c.group()).group(1))
    main_z = float(re.search(r'<z>\s*([-\d.]+)', left_c.group()).group(1))
    (nz, nb), (mz, mb, mx) = f['nose'], f['main']
    # Model origin in the structural frame (x aft, y right, z up, inches).
    ox = main_x + mz * M
    oz = main_z - mb * M
    new = {
        nose_c: (ox - nz * M, 0.0, oz + nb * M),
        left_c: (ox - mz * M, -mx * M, oz + mb * M),
        right_c: (ox - mz * M, mx * M, oz + mb * M),
    }
    for c in sorted(new, key=lambda c: -c.start()):
        t = t[:c.start()] + set_loc(c.group(), *new[c]) + t[c.end():]
    # A pushback force at the nose gear, as FlightGear's tugs use (external_reactions/pushback/magnitude).
    if '<external_reactions' not in t:
        nx, _, nz = new[nose_c]
        t = t.replace('</fdm_config>', f'''  <external_reactions>
    <force name="pushback" frame="BODY">
      <location unit="IN"><x>{nx:.1f}</x><y>0</y><z>{nz:.1f}</z></location>
      <direction><x>1</x><y>0</y><z>0</z></direction>
    </force>
  </external_reactions>
</fdm_config>''')
    # Drop network ports: they need sockets that do not exist in the browser.
    t = re.sub(r'<input port=[^>]*/>|<input port=.*?</input>', '', t, flags=re.S)
    t = re.sub(r'(<fdm_config[^>]*name=")[^"]*', rf'\g<1>{ac}', t, count=1)
    for pat, rep, *count in f.get('patch', []):
        t, n = re.subn(pat, rep, t, count=count[0] if count else 1, flags=re.S)
        assert n >= 1, (ac, pat)
    d = OUT / 'aircraft' / ac
    d.mkdir(parents=True, exist_ok=True)
    (d / f'{ac}.xml').write_text(t)
    for e in f['engines']:
        shutil.copy(JSB / 'engine' / f'{e}.xml', OUT / 'engine' / f'{e}.xml')
    # glTF offset of the model origin from the VRP: x left = -y, y up = z, z fwd = -x.
    off = (0.0, (oz - vrp[2]) / M, -(ox - vrp[0]) / M)
    hagl = (cg[2] - (oz + mb * M)) / 12 + 0.1
    out[ac] = dict(modelOffset=[round(v, 3) for v in off], startAglFt=round(hagl, 2),
                   files=[f'aircraft/{ac}/{ac}.xml'] + [f'engine/{e}.xml' for e in f['engines']])
print(json.dumps(out, indent=1))
