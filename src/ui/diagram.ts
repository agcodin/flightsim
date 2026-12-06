// Airport diagram: runways, taxiways with their names, aprons, terminals and stands drawn from
// OpenStreetMap, with the aircraft and its taxi route. Click a stand or a runway end to plan a
// route there.
import L from 'leaflet';
import { airportLayout, airportDecor, type AirportLayout, type Stand } from '../airportData';
import { loadRunways, runwayEnds } from '../airports';
import type { App } from './topbar';
import type { TaxiTarget } from '../taxi';

const planeSvg = `<svg viewBox="-12 -12 24 24" width="26" height="26"><path d="M0-11 L2-3 L10 2 L10 4 L2 1.5 L1.5 8 L4 10 L4 11 L0 10 L-4 11 L-4 10 L-1.5 8 L-2 1.5 L-10 4 L-10 2 L-2-3 Z" fill="#ffd34d" stroke="#000" stroke-width=".8"/></svg>`;
const D2R = Math.PI / 180;

export class AirportDiagram {
  private map: L.Map;
  private base = L.layerGroup();
  private standLayer = L.layerGroup();
  private routeLine: L.Polyline;
  private player: L.Marker;
  private icao = '';
  private layout: AirportLayout | null = null;
  private info: HTMLElement;
  private hint = document.createElement('div');
  private routeBox = document.createElement('div');
  private routeText = document.createElement('div');
  private nextText = document.createElement('div');
  private autoBtn: HTMLButtonElement;
  private t = 0;
  private drawnVersion = -1;

  constructor(private el: HTMLElement, private app: App) {
    const holder = document.createElement('div');
    holder.className = 'diagram-map';
    this.info = document.createElement('div');
    this.info.className = 'diagram-info';
    el.append(holder, this.info);
    this.routeText.className = 'dg-route'; this.nextText.className = 'dg-next';
    this.autoBtn = this.button('Auto taxi', () => { const err = this.app.setAutoTaxi(!this.app.taxi.auto); if (err) this.nextText.textContent = err; });
    this.routeBox.append(this.routeText, this.nextText, this.autoBtn, this.button('Clear', () => this.app.taxiTo(null)));
    this.routeBox.hidden = true;
    this.info.append(this.hint, this.routeBox);
    this.map = L.map(holder, { zoomSnap: 0.25, attributionControl: false, preferCanvas: true, zoomControl: true }).setView([0, 0], 15);
    const sat = L.tileLayer('https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, opacity: 0.45 });
    const satBtn = L.Control.extend({
      onAdd: () => {
        const b = L.DomUtil.create('button', 'map-btn');
        b.textContent = 'Satellite';
        b.onclick = (e) => { e.stopPropagation(); if (this.map.hasLayer(sat)) sat.remove(); else sat.addTo(this.map).bringToBack(); b.classList.toggle('on', this.map.hasLayer(sat)); };
        return b;
      },
    });
    new satBtn({ position: 'topright' }).addTo(this.map);
    this.base.addTo(this.map);
    this.standLayer.addTo(this.map);
    this.routeLine = L.polyline([], { color: '#ff3df5', weight: 5, opacity: 0.95 }).addTo(this.map);
    this.player = L.marker([0, 0], { icon: L.divIcon({ className: 'mk', html: '', iconSize: [26, 26] }), zIndexOffset: 1000 }).addTo(this.map);
    // Labels only once there is room for them.
    this.map.on('zoomend', () => holder.classList.toggle('zoomed', this.map.getZoom() >= 15.5));
  }

  /** Loads the airport the aircraft is at (or nearest to) the first time, then follows the aircraft. */
  async show() {
    setTimeout(() => this.map.invalidateSize(), 0);
    const icao = this.app.currentAirport();
    if (icao !== this.icao) await this.load(icao);
    const p = this.app.position();
    this.map.setView([p.lat, p.lon], Math.max(this.map.getZoom(), 15.5), { animate: false });
    this.frame(true);
  }

  private async load(icao: string) {
    this.icao = icao;
    this.base.clearLayers(); this.standLayer.clearLayers(); this.layout = null;
    this.setHint(`Loading the ${icao} diagram…`);
    const [L0, decor, db, ends] = await Promise.all([airportLayout(icao), airportDecor(icao), loadRunways(), runwayEnds(icao)]);
    if (icao !== this.icao) return;
    this.layout = L0;
    for (const a of decor.aprons) L.polygon(a, { color: '#3a4452', weight: 0, fillColor: '#2a313b', fillOpacity: 1, interactive: false }).addTo(this.base);
    for (const t of decor.terminals) L.polygon(t, { color: '#7d8796', weight: 1, fillColor: '#4b5563', fillOpacity: 1, interactive: false }).addTo(this.base);
    // Runways as true-width rectangles with their idents at each end.
    for (const r of db[icao]?.rwy ?? []) {
      const [, la1, lo1, , , , la2, lo2] = r, w = r[11] * 0.3048 / 2;
      const brg = Math.atan2((lo2 - lo1) * Math.cos(la1 * D2R), la2 - la1);
      const dLat = -Math.sin(brg) * w / 111320, dLon = Math.cos(brg) * w / (111320 * Math.cos(la1 * D2R));
      L.polygon([[la1 + dLat, lo1 + dLon], [la2 + dLat, lo2 + dLon], [la2 - dLat, lo2 - dLon], [la1 - dLat, lo1 - dLon]],
        { color: '#c8d0da', weight: 1, fillColor: '#11151b', fillOpacity: 1, interactive: false }).addTo(this.base);
    }
    for (const e of ends) {
      L.marker([e.lat, e.lon], { icon: L.divIcon({ className: 'rwy-lbl', html: e.ident, iconSize: [36, 18] }), zIndexOffset: 500 })
        .on('click', () => this.plan({ kind: 'runway', rwy: e }))
        .bindTooltip(`Taxi to runway ${e.ident}`, { direction: 'top' }).addTo(this.base);
    }
    for (const h of decor.holds) L.polyline(h, { color: '#ff4d4d', weight: 3, interactive: false }).addTo(this.base);
    if (!L0) { this.setHint(`OpenStreetMap has no taxiways for ${icao}.`); return; }
    for (const w of L0.ways) L.polyline(w.pts, { color: w.lane ? '#8a7a3a' : '#e2c044', weight: w.lane ? 1.5 : 2.5, interactive: false }).addTo(this.base);
    // One label per taxiway name, spaced out along long taxiways.
    const placed: [string, number, number][] = [];
    for (const w of L0.ways) {
      if (!w.name || w.name === '?' || w.pts.length < 2) continue;
      const [la, lo] = w.pts[Math.floor(w.pts.length / 2)];
      if (placed.some(([n, a, b]) => n === w.name && Math.hypot(a - la, (b - lo) * Math.cos(la * D2R)) * 111320 < 450)) continue;
      placed.push([w.name, la, lo]);
      L.marker([la, lo], { icon: L.divIcon({ className: 'twy-lbl', html: w.name, iconSize: [0, 0] }), interactive: false }).addTo(this.base);
    }
    for (const s of L0.stands) {
      L.circleMarker([s.lat, s.lon], { radius: 4, color: '#59c3ff', weight: 1.5, fillColor: '#0b1a2a', fillOpacity: 1 })
        .bindTooltip(s.ref, { permanent: true, direction: 'right', className: 'stand-lbl', offset: [4, 0] })
        .on('click', () => this.plan({ kind: 'stand', stand: s }))
        .addTo(this.standLayer);
    }
    this.setHint('Click a gate or a runway end to plan a taxi route.');
  }

  private plan(t: TaxiTarget) {
    const err = this.app.taxiTo(t);
    if (err) { this.setHint(err); return; }
    this.frame(true);
  }

  private setHint(text: string) { this.hint.textContent = text; this.routeBox.hidden = true; this.hint.hidden = false; }

  frame(force = false) {
    const now = performance.now();
    if (!force && (now - this.t < 250 || !this.el.offsetParent)) return;
    this.t = now;
    const p = this.app.position();
    this.player.setLatLng([p.lat, p.lon]);
    const pe = this.player.getElement();
    if (pe) pe.innerHTML = `<div style="transform:rotate(${p.heading}deg)">${planeSvg}</div>`;
    const taxi = this.app.taxi;
    if (taxi.version !== this.drawnVersion || force) {
      this.drawnVersion = taxi.version;
      const pts = taxi.plan?.pts ?? [];
      const rest: L.LatLngExpression[] = pts.length ? [taxi.pointAt(taxi.along), ...pts.slice(taxi.idx + 1).map((q) => [q.lat, q.lon] as [number, number])] : [];
      this.routeLine.setLatLngs(rest);
    }
    if (!taxi.plan) { if (!this.routeBox.hidden) this.setHint('Click a gate or a runway end to plan a taxi route.'); return; }
    this.hint.hidden = true; this.routeBox.hidden = false;
    this.routeText.textContent = `To ${taxi.plan.label}${taxi.plan.via.length ? ' via ' + taxi.plan.via.join(' ') : ''} · ${(taxi.remaining / 1000).toFixed(1)} km`;
    this.nextText.textContent = taxi.guidance;
    this.autoBtn.textContent = taxi.auto ? 'Stop auto taxi' : 'Auto taxi';
    this.autoBtn.classList.toggle('on', taxi.auto);
  }

  private button(label: string, f: () => void) {
    const b = document.createElement('button');
    b.className = 'map-btn'; b.textContent = label;
    b.onclick = () => { f(); this.frame(true); };
    return b;
  }
}
