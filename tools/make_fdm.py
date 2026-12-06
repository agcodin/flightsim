"""Builds the 777-300ER JSBSim model from JSBSim's 787-8 (same family of big twins).

Geometry comes from the 3D model (AC3D frame: x aft, y up, z left, metres),
converted to JSBSim's structural frame (x aft, y right, z up, inches).
Aero coefficients are kept from the 787 and tuned by test flights in tools/testflight.mjs.
"""
import re, pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
src = (ROOT / 'vendor/jsbsim/aircraft/787-8/787-8.xml').read_text()

M = 39.3701
def s(x, y, z):  # AC3D metres -> structural inches
    return x * M, -z * M, y * M

def loc(x, y, z):
    X, Y, Z = s(x, y, z)
    return f'<x> {X:.1f} </x>\n     <y> {Y:.1f} </y>\n     <z> {Z:.1f} </z>'

def sub(pattern, repl, text, count=1):
    new, n = re.subn(pattern, repl, text, count=count, flags=re.S)
    assert n == count or (count == 0 and n > 0), pattern
    return new

t = src
t = sub(r'name="787-8"', 'name="777-300ER"', t)
t = sub(r'<description>.*?</description>', '<description> Boeing 777-300ER, derived from the JSBSim 787-8 </description>', t)
# Metrics. Span 64.8 m, wing 436.8 m2. Chord scaled with sqrt(area ratio) to keep the 787's handling balance.
t = sub(r'<wingarea  unit="FT2">.*?</wingarea>', '<wingarea  unit="FT2"> 4702 </wingarea>', t)
t = sub(r'<wingspan  unit="FT" >.*?</wingspan>', '<wingspan  unit="FT" > 212.6 </wingspan>', t)
t = sub(r'<chord     unit="FT" >.*?</chord>', '<chord     unit="FT" > 45.1 </chord>', t)
t = sub(r'<htailarea unit="FT2">.*?</htailarea>', '<htailarea unit="FT2"> 1095 </htailarea>', t)
t = sub(r'<htailarm  unit="FT" >.*?</htailarm>', '<htailarm  unit="FT" > 105 </htailarm>', t)
t = sub(r'<vtailarea unit="FT2">.*?</vtailarea>', '<vtailarea unit="FT2"> 570 </vtailarea>', t)
# AERORP near 25% MAC, VRP at the 3D model origin so positions line up with the glTF.
t = sub(r'(<location name="AERORP" unit="IN">).*?(</location>)', r'\1\n     ' + loc(3.6, -0.6, 0) + r'\n   \2', t)
t = sub(r'(<location name="EYEPOINT" unit="IN">).*?(</location>)', r'\1\n     ' + loc(-26.6, 0.9, 0.55) + r'\n   \2', t)
# Mass. Empty 167.8 t. Inertias scaled from the 787 by mass x length^2 (about 2.6x).
for ax, v in (('ixx', 2.0e7), ('iyy', 1.71e7), ('izz', 5.8e7)):
    t = sub(rf'<{ax} unit="SLUG\*FT2">.*?</{ax}>', f'<{ax} unit="SLUG*FT2"> {v:.0f} </{ax}>', t)
t = sub(r'<emptywt unit="LBS" >.*?</emptywt>', '<emptywt unit="LBS" > 370000 </emptywt>', t)
t = sub(r'(<location name="CG" unit="IN">.*?)(<x>.*?</z>)', r'\1' + loc(3.4, -1.0, 0), t)
# Payload: 2 crew + ~300 passengers + bags, placed along the 777-300 cabin.
masses = [('Crew', 350, -26.0), ('first-class', 2400, -19.0), ('business-class', 9000, -10.0),
          ('economy-fwd', 28000, 2.0), ('economy-aft', 28000, 20.0), ('forward-cargo', 12000, -12.0), ('aft-cargo', 9000, 18.0)]
pm = '\n'.join(f'''	<pointmass name="{n}">
		<weight unit="LBS">{w}</weight>
		<location unit="IN">
			{loc(x, -1.5 if 'cargo' in n else 0.2, 0)}
		</location>
	</pointmass>''' for n, w, x in masses)
t = sub(r'\t<!--Crew\..*?</pointmass>\s*\n\s*</mass_balance>', pm + '\n\n</mass_balance>', t)
# Gear: wheel bottoms from the model (nose x -24.5, mains x 7.0 / z +-5.62, ground y -5.74).
t = sub(r'(name="NOSE_GEAR">\s*<location unit="IN">).*?(</location>)', r'\1\n     ' + loc(-24.5, -5.61, 0) + r'\n   \2', t)
t = sub(r'(name="LEFT_MAIN">\s*<location unit="IN">).*?(</location>)', r'\1\n     ' + loc(7.0, -5.74, 5.62) + r'\n   \2', t)
t = sub(r'(name="RIGHT_MAIN">\s*<location unit="IN">).*?(</location>)', r'\1\n     ' + loc(7.0, -5.74, -5.62) + r'\n   \2', t)
t = sub(r'(name="LEFT_WING_TIP">\s*<location unit="IN">).*?(</location>)', r'\1\n     ' + loc(16.0, 1.6, 32.4) + r'\n    \2', t)
t = sub(r'(name="RIGHT_WING_TIP">\s*<location unit="IN">).*?(</location>)', r'\1\n     ' + loc(16.0, 1.6, -32.4) + r'\n    \2', t)
t = sub(r'(name="TAIL_STRIKE">\s*<location unit="IN">).*?(</location>)', r'\1\n     ' + loc(30.0, -2.3, 0) + r'\n    \2', t)
t = sub(r'(name="NOSE">\s*<location unit="IN">).*?(</location>)', r'\1\n     ' + loc(-30.2, -1.0, 0) + r'\n    \2', t)
# Heavier aircraft needs stiffer gear (~350 t MTOW, ~93% on the mains).
t = t.replace('<spring_coeff unit="LBS/FT"> 160000 </spring_coeff>', '<spring_coeff unit="LBS/FT"> 300000 </spring_coeff>')
t = t.replace('<damping_coeff unit="LBS/FT/SEC"> 80000 </damping_coeff>', '<damping_coeff unit="LBS/FT/SEC"> 150000 </damping_coeff>')
t = t.replace('<spring_coeff unit="LBS/FT"> 833000 </spring_coeff>', '<spring_coeff unit="LBS/FT"> 1700000 </spring_coeff>')
t = t.replace('<damping_coeff unit="LBS/FT/SEC"> 166600 </damping_coeff>', '<damping_coeff unit="LBS/FT/SEC"> 340000 </damping_coeff>')
t = sub(r'<max_steer unit="DEG"> 70 </max_steer>', '<max_steer unit="DEG"> 70 </max_steer>', t)
# Engines: GE90-115B under each wing.
t = t.replace('<engine file="trent_1000">', '<engine file="GE90-115B">')
t = sub(r'(<thruster file="direct">\s*<location unit="IN">).*?(</location>)', r'\1\n      ' + loc(-1.0, -2.9, 11.8) + r'\n     \2', t)
t = sub(r'(<engine file="GE90-115B">\s*<feed>1</feed>.*?<thruster file="direct">\s*<location unit="IN">).*?(</location>)',
        r'\1\n      ' + loc(-1.0, -2.9, -11.8) + r'\n     \2', t)
# Fuel 145.5 t total: two wing tanks and a centre tank. Start with a medium-haul load.
t = sub(r'(<tank type="FUEL" number="0">.*?<capacity unit="KG">).*?(</capacity>\s*<contents unit="KG">).*?(</contents>)', r'\g<1> 32000 \g<2> 25000 \3', t)
t = sub(r'(<tank type="FUEL" number="1">.*?<capacity unit="KG">).*?(</capacity>\s*<contents unit="KG">).*?(</contents>)', r'\g<1> 32000 \g<2> 25000 \3', t)
t = sub(r'(<tank type="FUEL" number="2">.*?<capacity unit="KG">).*?(</capacity>\s*<contents unit="KG">).*?(</contents>)', r'\g<1> 81500 \g<2> 10000 \3', t)
t = t.replace('<flight_control name="FCS: 787-8">', '<flight_control name="FCS: 777-300ER">')
# 777 flap detents: 0 1 5 15 20 25 30. Max 30 deg, full travel ~40 s.
t = sub(r'<position>35.000</position>\s*<time>30.0000</time>', '<position>30.000</position>\n                    <time>40.0000</time>', t)
t = sub(r'<min>  0 </min>\s*<max> 35 </max>', '<min>  0 </min>\n        <max> 30 </max>', t)
out = ROOT / 'public/fdm/aircraft/777-300ER/777-300ER.xml'
out.write_text(t)

eng = (ROOT / 'vendor/jsbsim/engine/trent_1000.xml').read_text()
eng = eng.replace('name="trent_1000"', 'name="GE90-115B"').replace('<milthrust> 66500', '<milthrust> 115300')
eng = eng.replace('<bypassratio>     11', '<bypassratio>     9').replace('<tsfc>            0.27', '<tsfc>            0.30')
(ROOT / 'public/fdm/engine/GE90-115B.xml').write_text(eng)
print('wrote', out)
