"""Prints reference points of a converted model (frame: x forward, y left, z up, metres)
for the aircraft registry: wingtips, tail, fuselage top/bottom, nose and a pilot eye estimate."""
import json, sys, pathlib, numpy as np
d = pathlib.Path(sys.argv[1]); g = json.loads((d / 'model.gltf').read_text()); b = (d / 'model.bin').read_bytes()
P = []
for p in g['meshes'][0]['primitives']:
    a = g['accessors'][p['attributes']['POSITION']]; v = g['bufferViews'][a['bufferView']]
    P.append(np.frombuffer(b, np.float32, a['count'] * 3, v['byteOffset']).reshape(-1, 3))
P = np.concatenate(P); F = np.stack([P[:, 2], P[:, 0], P[:, 1]], 1)  # glTF (left, up, fwd) -> (fwd, left, up)
r = lambda v: [round(float(x), 2) for x in v]
tip = F[np.argmax(F[:, 1])]; print('left wingtip', r(tip))
c = F[np.abs(F[:, 1]) < 0.3]
print('tail (aftmost centre)', r(c[np.argmin(c[:, 0])]), 'nose', r(c[np.argmax(c[:, 0])]))
nose = c[:, 0].max(); L = nose - c[:, 0].min()
mid = c[np.abs(c[:, 0] - (nose - L * 0.45)) < 0.5]; print('fuselage top/bottom at mid', r([mid[:, 2].max(), mid[:, 2].min()]))
for k in (0.05, 0.065, 0.08, 0.1):
    s = c[np.abs(c[:, 0] - (nose - L * k)) < 0.15]
    if len(s): print(f'slice {k}: x {nose - L*k:.2f} z {s[:, 2].min():.2f}..{s[:, 2].max():.2f}')
