// Overpass (OpenStreetMap) queries with a Cache API layer. Mirrors are often slow or down, so a
// response younger than maxAgeDays is used without touching the network, and an older one is
// the fallback when every mirror fails. Requests are serialized: Overpass allows few per client.
import { asset } from './asset';
const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];
// Answers shipped with the site for the start airports (tools/demo_data.ts), so the first view does
// not wait for a public server. Maps a query to its file under data/demo/osm.
let bundled: Promise<Record<string, string>> | null = null;
async function fromBundle(q: string) {
  bundled ??= fetch(asset('data/demo/osm/index.json')).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const file = (await bundled)[q];
  if (!file) return null;
  return fetch(asset('data/demo/osm/' + file)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
}
const CACHE_NAME = 'osm-overpass-v1';
let queue: Promise<unknown> = Promise.resolve();

/** priority requests skip the queue: they are user-facing (gate lists) and must not wait behind building tiles. */
export async function overpass(q: string, maxAgeDays = 30, priority = false): Promise<{ elements: any[] }> {
  const shipped = await fromBundle(q);
  if (shipped) return shipped;
  const key = 'https://overpass-cache.invalid/?data=' + encodeURIComponent(q);
  const cache = 'caches' in self ? await caches.open(CACHE_NAME).catch(() => null) : null;
  const cached = cache && (await cache.match(key));
  const age = cached ? Date.now() - Number(cached.headers.get('x-fetched') || 0) : Infinity;
  if (cached && age < maxAgeDays * 864e5) return cached.json();
  const run = async () => {
    for (const url of MIRRORS) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 30000);
        const r = await fetch(url + '?data=' + encodeURIComponent(q), { signal: ctl.signal });
        clearTimeout(timer);
        if (!r.ok) continue;
        const text = await r.text();
        const j = JSON.parse(text);
        if (!j || !Array.isArray(j.elements)) continue;
        cache?.put(key, new Response(text, { headers: { 'content-type': 'application/json', 'x-fetched': String(Date.now()) } })).catch(() => {});
        return j;
      } catch { /* next mirror */ }
    }
    if (cached) return cached.json();
    throw new Error('all Overpass mirrors failed');
  };
  if (priority) return run();
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}
