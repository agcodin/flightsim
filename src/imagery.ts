// Satellite and aerial pictures from open sources, for the globe and the 2D maps.
//
// The US has public domain aerial photos from the USGS National Map, about 2 m a pixel. The rest of
// the world has EOX's cloudless Sentinel-2 mosaic, about 10 m a pixel.
import * as Cesium from 'cesium';
import L from 'leaflet';

const USGS = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}';
const SENTINEL = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/{z}/{y}/{x}.jpg';
const USGS_MIN = 9, USGS_MAX = 16; // below 9 the service shows a different, darker picture
const SENTINEL_MAX = 14;
const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

const link = (url: string, text: string) => `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;
export const USGS_CREDIT = `Imagery: ${link('https://www.usgs.gov/programs/national-geospatial-program/national-map', 'USGS The National Map')}`;
export const SENTINEL_CREDIT = `${link('https://cloudless.eox.at', 'EOxCloudless https://cloudless.eox.at')} by ${link('https://eox.at', 'EOX IT Services GmbH')} (Contains modified Copernicus Sentinel data 2024), ${link('https://creativecommons.org/licenses/by-nc-sa/4.0/', 'CC BY-NC-SA 4.0')}`;
export const OSM_CREDIT = `© ${link('https://www.openstreetmap.org/copyright', 'OpenStreetMap contributors')}`;
export const TERRAIN_CREDIT = `Terrain: ${link('https://github.com/tilezen/joerd/blob/master/docs/attribution.md', 'Terrain Tiles')} (USGS 3DEP, SRTM, EU-DEM and others)`;

/** Boxes that hold the states and territories the USGS has pictures of: [west, south, east, north]. */
const US: [number, number, number, number][] = [
  [-125, 24.3, -66.8, 49.5], [-180, 51, -129.9, 71.6], [172, 51, 180, 53.2], [-160.6, 18.8, -154.7, 22.4],
  [-67.4, 17.6, -64.5, 18.6], [144.5, 13.1, 146.2, 20.6], [-171.2, -14.6, -169.3, -14],
];

const fill = (url: string, z: number, x: number, y: number) => url.replace('{z}', `${z}`).replace('{x}', `${x}`).replace('{y}', `${y}`);
async function picture(url: string) {
  const r = await fetch(url);
  return r.ok ? createImageBitmap(await r.blob()) : null; // the USGS answers 404 where it has nothing
}

/**
 * Clears the parts of a USGS tile that hold no photo. Past the border these are pure white
 * blocks, which would otherwise cover the Sentinel picture. Returns whether anything is clear.
 */
function clearBlanks(ctx: CanvasRenderingContext2D) {
  const B = 16, img = ctx.getImageData(0, 0, 256, 256), d = img.data;
  let gaps = false;
  for (let o = 3; o < d.length && !gaps; o += 4) gaps = d[o] < 255;
  for (let by = 0; by < 256; by += B) for (let bx = 0; bx < 256; bx += B) {
    let blank = true;
    for (let y = by; y < by + B && blank; y++) for (let x = bx; x < bx + B; x++) {
      const o = (y * 256 + x) * 4;
      if (d[o] < 253 || d[o + 1] < 253 || d[o + 2] < 253) { blank = false; break; }
    }
    if (blank) { gaps = true; ctx.clearRect(bx, by, B, B); }
  }
  return gaps;
}

async function drawTile(x: number, y: number, z: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const n = 2 ** z, west = x / n * 360 - 180, east = west + 360 / n;
  const latAt = (row: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * row / n))) * 180 / Math.PI;
  const inUs = z >= USGS_MIN && US.some(([w, s, e, nn]) => east > w && west < e && latAt(y) > s && latAt(y + 1) < nn);
  const photo = inUs ? await picture(fill(USGS, z, x, y)).catch(() => null) : null;
  if (photo) {
    ctx.drawImage(photo, 0, 0);
    if (!clearBlanks(ctx)) return canvas;
  }
  // Past Sentinel's own detail, enlarge the part of the last tile that covers this one.
  const up = Math.max(0, z - SENTINEL_MAX), k = 2 ** up, size = 256 / k;
  const sentinel = await picture(fill(SENTINEL, z - up, x >> up, y >> up));
  if (!sentinel && !photo) throw new Error(`no imagery for ${z}/${x}/${y}`);
  if (!sentinel) return canvas;
  // The mosaic has more contrast and stronger colour than the aerial photos, and its open sea is nearly
  // black, so it is softened and the darkest colours are raised to a sea blue.
  ctx.globalCompositeOperation = 'copy';
  ctx.filter = 'contrast(0.78) brightness(1.08) saturate(0.8)';
  const under = photo && await createImageBitmap(canvas);
  ctx.drawImage(sentinel, (x % k) * size, (y % k) * size, size, size, 0, 0, 256, 256);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'lighten';
  ctx.fillStyle = 'rgb(28,50,62)';
  ctx.fillRect(0, 0, 256, 256);
  ctx.globalCompositeOperation = 'source-over';
  if (under) ctx.drawImage(under, 0, 0);
  return canvas;
}

let drawing = 0;
/** One imagery layer for the whole globe, USGS where it exists and Sentinel-2 elsewhere. */
export class OpenImagery extends Cesium.UrlTemplateImageryProvider {
  constructor() { super({ url: SENTINEL, maximumLevel: USGS_MAX }); }
  override requestImage(x: number, y: number, level: number): Promise<HTMLCanvasElement> | undefined {
    if (drawing >= 24) return undefined; // Cesium asks again, nearest tiles first
    drawing++;
    return drawTile(x, y, level).finally(() => drawing--);
  }
}

/** The same pictures as Leaflet layers, for the nav map and the airport diagram. */
export const satelliteTiles = (opts: L.TileLayerOptions) => L.layerGroup([
  L.tileLayer(SENTINEL, { ...opts, maxNativeZoom: SENTINEL_MAX, attribution: SENTINEL_CREDIT }),
  L.tileLayer(USGS, { ...opts, maxNativeZoom: USGS_MAX, attribution: USGS_CREDIT, bounds: [[US[0][1], US[0][0]], [US[0][3], US[0][2]]] }),
]);
/** OpenStreetMap's standard map. The style sheet turns it dark. */
export const streetTiles = () => L.tileLayer(OSM, { maxZoom: 19, className: 'osm-dark', attribution: OSM_CREDIT });
