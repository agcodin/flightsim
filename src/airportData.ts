// Airport ground layout from OpenStreetMap: stands (gates), taxiway graph and runway holding points.
// Used for gate starts and for AI aircraft taxiing between runways and gates.
import { overpass } from './osm';
import { loadRunways } from './airports';

export interface Stand { id: string; ref: string; lat: number; lon: number; heading: number; node: number; terminal?: string }
interface Node { id: number; lat: number; lon: number; edges: { to: number; w: number; name: string }[] }
export interface TaxiWay { name: string; lane: boolean; pts: [number, number][] }
export interface AirportLayout { icao: string; stands: Stand[]; nodes: Map<number, Node>; ways: TaxiWay[] }

const R = 6378137, D2R = Math.PI / 180;
export const distM = (a: number, b: number, c: number, d: number) => {
  const x = (d - b) * D2R * Math.cos(((a + c) / 2) * D2R), y = (c - a) * D2R;
  return Math.hypot(x, y) * R;
};
export const bearingDeg = (a: number, b: number, c: number, d: number) => {
  const x = (d - b) * Math.cos(((a + c) / 2) * D2R), y = c - a;
  return (Math.atan2(x, y) / D2R + 360) % 360;
};

const cache = new Map<string, Promise<AirportLayout | null>>();

/** Loads the layout once per airport. Resolves to null when OSM has no taxiways there. */
export function airportLayout(icao: string) {
  if (!cache.has(icao)) cache.set(icao, build(icao).catch((e) => { console.warn('layout', icao, e); cache.delete(icao); return null; }));
  return cache.get(icao)!;
}

async function build(icao: string): Promise<AirportLayout | null> {
  const a = (await loadRunways())[icao];
  if (!a) return null;
  let s = 90, w = 180, n = -90, e = -180;
  for (const r of a.rwy) for (const [la, lo] of [[r[1], r[2]], [r[6], r[7]]]) {
    s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo);
  }
  const pad = 0.02;
  const bbox = `${(s - pad).toFixed(3)},${(w - pad).toFixed(3)},${(n + pad).toFixed(3)},${(e + pad).toFixed(3)}`;
  const q = `[out:json][timeout:90];(way["aeroway"~"^(taxiway|taxilane|parking_position)$"](${bbox});` +
    `node["aeroway"~"^(parking_position|gate)$"](${bbox}););out geom qt;`;
  const data = await overpass(q, 60, true);
  const nodes = new Map<number, Node>();
  const addNode = (id: number, lat: number, lon: number) => {
    let nd = nodes.get(id);
    if (!nd) { nd = { id, lat, lon, edges: [] }; nodes.set(id, nd); }
    return nd;
  };
  const standEls: any[] = [];
  const ways: TaxiWay[] = [];
  for (const el of data.elements ?? []) {
    const t = el.tags?.aeroway;
    if (el.type === 'way' && (t === 'taxiway' || t === 'taxilane') && el.geometry) {
      const name = el.tags.ref ?? el.tags.name ?? (t === 'taxilane' ? '' : '?');
      ways.push({ name, lane: t === 'taxilane', pts: el.geometry.filter(Boolean).map((g: any) => [g.lat, g.lon]) });
      for (let i = 0; i + 1 < el.nodes.length; i++) {
        const p = el.geometry[i], q2 = el.geometry[i + 1];
        if (!p || !q2) continue;
        const A = addNode(el.nodes[i], p.lat, p.lon), B = addNode(el.nodes[i + 1], q2.lat, q2.lon);
        const wgt = distM(p.lat, p.lon, q2.lat, q2.lon) * (t === 'taxilane' ? 1.3 : 1);
        A.edges.push({ to: B.id, w: wgt, name }); B.edges.push({ to: A.id, w: wgt, name });
      }
    } else if (t === 'parking_position' || t === 'gate') standEls.push(el);
  }
  if (nodes.size < 10) return null;
  // Stands: points, or the end of a parking_position line furthest from the taxilane (the stop mark).
  const list = [...nodes.values()];
  const nearestNode = (lat: number, lon: number) => {
    let best = list[0], bd = Infinity;
    for (const nd of list) { const d = distM(lat, lon, nd.lat, nd.lon); if (d < bd) { bd = d; best = nd; } }
    return { node: best, d: bd };
  };
  const stands: Stand[] = [];
  const seen = new Set<string>();
  // Stands before gate nodes, so a stand wins when both carry the same ref.
  standEls.sort((x, y) => (x.tags?.aeroway === 'gate' ? 1 : 0) - (y.tags?.aeroway === 'gate' ? 1 : 0));
  for (const el of standEls) {
    let lat: number, lon: number;
    if (el.type === 'node') { lat = el.lat; lon = el.lon; }
    else {
      const g = el.geometry; if (!g?.length) continue;
      const a0 = g[0], a1 = g[g.length - 1];
      const n0 = nearestNode(a0.lat, a0.lon).d, n1 = nearestNode(a1.lat, a1.lon).d;
      ({ lat, lon } = n0 > n1 ? a0 : a1);
    }
    const ref = el.tags?.ref ?? el.tags?.name;
    if (!ref) continue;
    const key = ref;
    if (seen.has(key)) continue;
    seen.add(key);
    const { node, d } = nearestNode(lat, lon);
    if (d > 250) continue;
    // Parked aircraft face away from the taxilane they pushed back onto.
    stands.push({ id: `${el.type}${el.id}`, ref, lat, lon, heading: bearingDeg(node.lat, node.lon, lat, lon), node: node.id, terminal: el.tags?.terminal });
  }
  // Prefer gates with terminals and sort naturally (A1, A2 … A10).
  stands.sort((x, y) => x.ref.localeCompare(y.ref, undefined, { numeric: true }));
  return { icao, stands, nodes, ways };
}

/** Nearest taxi graph node to a point. */
export function nearestNode(L: AirportLayout, lat: number, lon: number, filter?: (n: Node) => boolean) {
  let best: Node | null = null, bd = Infinity;
  for (const nd of L.nodes.values()) {
    if (filter && !filter(nd)) continue;
    const d = distM(lat, lon, nd.lat, nd.lon);
    if (d < bd) { bd = d; best = nd; }
  }
  return best;
}

/** Shortest taxi route (A*) between graph nodes, as a list of points with the taxiway name on each leg. */
export function route(L: AirportLayout, from: number, to: number) {
  const goal = L.nodes.get(to)!;
  const open = new Map<number, number>([[from, 0]]);
  const g = new Map<number, number>([[from, 0]]);
  const prev = new Map<number, { id: number; name: string }>();
  const h = (id: number) => { const n = L.nodes.get(id)!; return distM(n.lat, n.lon, goal.lat, goal.lon); };
  const closed = new Set<number>();
  while (open.size) {
    let cur = -1, cf = Infinity;
    for (const [id, f] of open) if (f < cf) { cf = f; cur = id; }
    if (cur === to) break;
    open.delete(cur); closed.add(cur);
    for (const e of L.nodes.get(cur)!.edges) {
      if (closed.has(e.to)) continue;
      const ng = g.get(cur)! + e.w;
      if (ng < (g.get(e.to) ?? Infinity)) { g.set(e.to, ng); prev.set(e.to, { id: cur, name: e.name }); open.set(e.to, ng + h(e.to)); }
    }
  }
  if (from !== to && !prev.has(to)) return null;
  const pts: { lat: number; lon: number; name: string }[] = [];
  for (let id = to; ; ) {
    const n = L.nodes.get(id)!;
    const p = prev.get(id);
    pts.push({ lat: n.lat, lon: n.lon, name: p?.name ?? '' });
    if (!p) break;
    id = p.id;
  }
  return pts.reverse();
}

/** Runway end as used for runway entry lookups. */
export interface RunwayRef { ident: string; lat: number; lon: number; heading: number; lengthM: number; widthM: number }

/** Taxi graph nodes lying on a runway's centreline (where taxiways join it), sorted by distance from the threshold. */
export function runwayJoins(L: AirportLayout, r: RunwayRef) {
  const out: { id: number; along: number }[] = [];
  const h = r.heading * D2R;
  const en = (lat: number, lon: number) => [(lon - r.lon) * D2R * Math.cos(r.lat * D2R) * R, (lat - r.lat) * D2R * R];
  for (const n of L.nodes.values()) {
    const [e, nn] = en(n.lat, n.lon);
    const along = e * Math.sin(h) + nn * Math.cos(h), across = -e * Math.cos(h) + nn * Math.sin(h);
    if (Math.abs(across) < r.widthM / 2 + 8 && along > -60 && along < r.lengthM + 60 && n.edges.some((ed) => {
      const m = L.nodes.get(ed.to)!; const [e2, n2] = en(m.lat, m.lon);
      return Math.abs(-e2 * Math.cos(h) + n2 * Math.sin(h)) > Math.abs(across) + 15;
    })) out.push({ id: n.id, along });
  }
  return out.sort((a, b) => a.along - b.along);
}

export interface AirportDecor { aprons: [number, number][][]; terminals: [number, number][][]; holds: [number, number][][]; bridges: [number, number][][] }
const decorCache = new Map<string, Promise<AirportDecor>>();

/** Aprons, terminal outlines and runway holding positions, for the airport diagram. */
export function airportDecor(icao: string) {
  if (!decorCache.has(icao)) decorCache.set(icao, (async () => {
    const a = (await loadRunways())[icao];
    const out: AirportDecor = { aprons: [], terminals: [], holds: [], bridges: [] };
    if (!a) return out;
    let s = 90, w = 180, n = -90, e = -180;
    for (const r of a.rwy) for (const [la, lo] of [[r[1], r[2]], [r[6], r[7]]]) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
    const bbox = `${(s - 0.02).toFixed(3)},${(w - 0.02).toFixed(3)},${(n + 0.02).toFixed(3)},${(e + 0.02).toFixed(3)}`;
    const q = `[out:json][timeout:90];(way["aeroway"~"^(apron|terminal|holding_position|jet_bridge)$"](${bbox});` +
      `relation["aeroway"~"^(apron|terminal)$"](${bbox});way["building"="terminal"](${bbox}););out geom qt;`;
    const data = await overpass(q, 60, true);
    const ring = (g: any[]) => g.filter(Boolean).map((p: any) => [p.lat, p.lon] as [number, number]);
    for (const el of data.elements ?? []) {
      const t = el.tags?.aeroway ?? (el.tags?.building === 'terminal' ? 'terminal' : '');
      const list = t === 'apron' ? out.aprons : t === 'terminal' ? out.terminals : t === 'holding_position' ? out.holds : t === 'jet_bridge' ? out.bridges : null;
      if (!list) continue;
      if (el.type === 'way' && el.geometry) list.push(ring(el.geometry));
      else if (el.type === 'relation') for (const m of el.members ?? []) if (m.role === 'outer' && m.geometry) list.push(ring(m.geometry));
    }
    return out;
  })().catch((err) => { console.warn('decor', icao, err); decorCache.delete(icao); return { aprons: [], terminals: [], holds: [], bridges: [] }; }));
  return decorCache.get(icao)!;
}

export interface Tower { lat: number; lon: number; height: number }
const towerCache = new Map<string, Promise<Tower[]>>();

/** Control towers mapped in OSM around an airport (height 0 when OSM has none). */
export function airportTowers(icao: string) {
  if (!towerCache.has(icao)) towerCache.set(icao, (async () => {
    const a = (await loadRunways())[icao];
    if (!a) return [];
    let s = 90, w = 180, n = -90, e = -180;
    for (const r of a.rwy) for (const [la, lo] of [[r[1], r[2]], [r[6], r[7]]]) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
    const bbox = `${(s - 0.02).toFixed(3)},${(w - 0.02).toFixed(3)},${(n + 0.02).toFixed(3)},${(e + 0.02).toFixed(3)}`;
    const data = await overpass(`[out:json][timeout:30];(nwr["aeroway"~"^(control_tower|tower)$"](${bbox});nwr["tower:type"="airport_control"](${bbox});` +
      `nwr["man_made"="tower"]["service"="aircraft_control"](${bbox});nwr["man_made"="tower"]["name"~"[Cc]ontrol [Tt]ower"](${bbox}););out center tags;`, 60, true);
    const out: Tower[] = [];
    for (const el of data.elements ?? []) {
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      if (lat == null) continue;
      const h = parseFloat(el.tags?.height);
      // OSM often maps both the tower building and a node on it: keep one per site.
      const near = out.find((t) => Math.abs(t.lat - lat) < 0.0005 && Math.abs(t.lon - lon) < 0.0006);
      if (near) { if (!near.height && isFinite(h)) near.height = h; continue; }
      out.push({ lat, lon, height: isFinite(h) ? h : 0 });
    }
    return out;
  })().catch((err) => { towerCache.delete(icao); throw err; }));
  return towerCache.get(icao)!;
}
