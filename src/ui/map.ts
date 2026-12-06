// Navigation map: the player, traffic and airports on a Leaflet map. Click an airport to open it in
// the location panel, right-click anywhere to fly from there.
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { App, Placement } from './topbar';
import { airportIndex, type AirportInfo } from '../airports';

const planeSvg = (color: string, size: number) =>
  `<svg viewBox="-12 -12 24 24" width="${size}" height="${size}"><path d="M0-11 L2-3 L10 2 L10 4 L2 1.5 L1.5 8 L4 10 L4 11 L0 10 L-4 11 L-4 10 L-1.5 8 L-2 1.5 L-10 4 L-10 2 L-2-3 Z" fill="${color}" stroke="#000" stroke-width=".8"/></svg>`;

export class NavMap {
  private map: L.Map;
  private player: L.Marker;
  private trafficLayer = L.layerGroup();
  private airportLayer = L.layerGroup();
  private follow = true;
  private airports: AirportInfo[] = [];
  private trafficMarkers = new Map<string, L.Marker>();
  private t = 0;

  constructor(el: HTMLElement, private app: App, private onAirport: (a: AirportInfo) => void, private onPlace: (p: Placement) => void) {
    const p = app.position();
    this.map = L.map(el, { zoomControl: true, attributionControl: true, worldCopyJump: true }).setView([p.lat, p.lon], 11);
    const esri = 'https://services.arcgisonline.com/ArcGIS/rest/services/';
    L.tileLayer(esri + 'Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16, attribution: 'Esri, HERE, Garmin, © OpenStreetMap contributors' }).addTo(this.map);
    L.tileLayer(esri + 'Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', { maxZoom: 16 }).addTo(this.map);
    // Satellite view once zoomed in on an airport, where the dark base has no detail.
    const sat = L.tileLayer(esri + 'World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, minZoom: 14, opacity: 0.85 });
    sat.addTo(this.map);
    this.airportLayer.addTo(this.map);
    this.trafficLayer.addTo(this.map);
    this.player = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: 'mk', html: '', iconSize: [30, 30] }), zIndexOffset: 1000 }).addTo(this.map);
    const followBtn = L.Control.extend({
      onAdd: () => {
        const b = L.DomUtil.create('button', 'map-btn on');
        b.textContent = 'Follow';
        b.onclick = (e) => { e.stopPropagation(); this.follow = !this.follow; b.classList.toggle('on', this.follow); if (this.follow) this.center(); };
        return b;
      },
    });
    new followBtn({ position: 'topright' }).addTo(this.map);
    this.map.on('dragstart', () => { this.follow = false; el.querySelector('.map-btn')?.classList.remove('on'); });
    this.map.on('moveend zoomend', () => this.drawAirports());
    this.map.on('contextmenu', (e: L.LeafletMouseEvent) => this.placeMenu(e.latlng));
    airportIndex().then((a) => { this.airports = a; this.drawAirports(); });
  }

  show() { setTimeout(() => { this.map.invalidateSize(); this.center(); }, 0); }
  private center() { const p = this.app.position(); this.map.setView([p.lat, p.lon], this.map.getZoom(), { animate: false }); }

  private placeMenu(ll: L.LatLng) {
    const cur = this.app.position();
    const div = document.createElement('div');
    div.className = 'map-pop';
    div.innerHTML = `<b>Fly from here</b><label>Altitude <input type="number" value="${Math.max(3000, Math.round(cur.altFt / 500) * 500)}" step="500"> ft</label>
      <label>Heading <input type="number" value="${Math.round(cur.heading)}" min="0" max="359"> °</label><button>Go</button>`;
    const [alt, hdg] = div.querySelectorAll('input');
    div.querySelector('button')!.onclick = () => {
      this.map.closePopup();
      this.onPlace({ kind: 'air', airport: this.app.placement.airport, label: 'custom', lat: ll.lat, lon: ll.lng, heading: +hdg.value, altFt: +alt.value });
    };
    L.popup().setLatLng(ll).setContent(div).openOn(this.map);
  }

  private drawAirports() {
    if (!this.airports.length) return;
    const b = this.map.getBounds().pad(0.1), z = this.map.getZoom();
    // Fewer, bigger airports when zoomed out.
    const minFt = z >= 9 ? 0 : z >= 7 ? 6000 : z >= 5 ? 9000 : 11000;
    const shown = this.airports.filter((a) => a.longestFt >= minFt && b.contains([a.lat, a.lon])).slice(0, 600);
    this.airportLayer.clearLayers();
    for (const a of shown) {
      const m = L.circleMarker([a.lat, a.lon], { radius: a.longestFt > 9000 ? 6 : 4, color: '#59c3ff', weight: 2, fillColor: '#0b1a2a', fillOpacity: 1 });
      m.bindTooltip(`${a.icao}${a.iata ? ' ' + a.iata : ''} · ${a.name}`, { direction: 'top' });
      if (z >= 8) m.bindTooltip(a.icao, { permanent: true, direction: 'right', className: 'ap-lbl', offset: [6, 0] });
      m.on('click', () => this.onAirport(a));
      m.addTo(this.airportLayer);
    }
  }

  frame() {
    const now = performance.now();
    if (now - this.t < 500 || !this.map.getContainer().offsetParent) return;
    this.t = now;
    const p = this.app.position();
    this.player.setLatLng([p.lat, p.lon]);
    const el = this.player.getElement();
    if (el) el.innerHTML = `<div style="transform:rotate(${p.heading}deg)">${planeSvg('#ffd34d', 30)}</div>`;
    if (this.follow) this.map.panTo([p.lat, p.lon], { animate: false });
    const seen = new Set<string>();
    const b = this.map.getBounds().pad(0.2);
    for (const t of this.app.traffic()) {
      if (!b.contains([t.lat, t.lon]) || t.opacity < 0.3) continue;
      seen.add(t.id);
      let m = this.trafficMarkers.get(t.id);
      const html = `<div style="transform:rotate(${t.heading}deg)">${planeSvg(t.source === 'ai' ? '#b48cff' : '#7dffa0', 20)}</div>`;
      if (!m) {
        m = L.marker([t.lat, t.lon], { icon: L.divIcon({ className: 'mk', html, iconSize: [20, 20] }) });
        m.bindTooltip('', { direction: 'right', offset: [10, 0], className: 'tf-lbl' });
        m.addTo(this.trafficLayer);
        this.trafficMarkers.set(t.id, m);
      } else {
        m.setLatLng([t.lat, t.lon]);
        const e = m.getElement(); if (e) e.innerHTML = html;
      }
      m.setTooltipContent(`${t.callsign} ${t.type}<br>${Math.round(t.alt * 3.28084 / 100) * 100} ft · ${Math.round(t.gs)} kt`);
    }
    for (const [id, m] of this.trafficMarkers) if (!seen.has(id)) { m.remove(); this.trafficMarkers.delete(id); }
  }
}
