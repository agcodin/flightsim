// Top menu bar with the aircraft picker, location picker, nav map and settings.
import type * as Cesium from 'cesium';
import type { AircraftDef } from '../aircraft';
import type { Traffic } from '../traffic/types';
import type { Metar } from '../weather';
import type { Autopilot } from '../autopilot';
import type { IlsTuner } from '../nav';
import type { Quality } from '../quality';
import { API } from '../asset';
import { airportIndex, runwayStart, type AirportInfo } from '../airports';
import { airportLayout } from '../airportData';
import { NavMap } from './map';
import { AirportDiagram } from './diagram';
import type { TaxiRoute, TaxiTarget } from '../taxi';
import type { Atc } from '../atc';
import { ACTIONS, keyName, comboOf, type KeyBindings } from '../keys';
import { CHALLENGES, bestScores, type Challenge, type Score } from '../challenges';

export interface Placement {
  kind: 'runway' | 'gate' | 'air';
  airport: string; label: string;
  lat: number; lon: number; heading: number;
  altFt?: number; kts?: number;
}

export interface App {
  viewer: Cesium.Viewer;
  aircraftList: AircraftDef[];
  readonly aircraft: AircraftDef;
  readonly placement: Placement;
  readonly paused: boolean;
  setPaused(p: boolean): void;
  position(): { lat: number; lon: number; heading: number; altFt: number; kts: number };
  traffic(): Traffic[];
  metar(): Metar | null;
  autopilot: Autopilot; ilsTuner: IlsTuner;
  taxi: TaxiRoute;
  atc: Atc;
  /** Airport the aircraft is at, or the nearest one. */
  currentAirport(): string;
  /** Plans a taxi route (null clears it). Returns an error message, or null on success. */
  taxiTo(t: TaxiTarget | null): string | null;
  setAutoTaxi(on: boolean): string | null;
  /** Calls the tug and pushes back with the tail toward a bearing. */
  pushback(tailToward: number): { err?: string; tail?: number };
  /** Pushes back with the tail ending up to the pilot's left or right. */
  pushbackSide(side: 'left' | 'right'): { err?: string; tail?: number };
  stopPushback(): void;
  readonly pushState: 'waiting' | 'pushing' | null;
  /** Parked at a stand with a tug available and no push under way. */
  readonly atStand: boolean;
  readonly doorsOpen: boolean;
  toggleDoors(): void;
  bindings: KeyBindings;
  saveSession(): void;
  setAircraft(id: string): Promise<void>;
  /** Starts a landing challenge; resolves to an error message, or null once it is flying. */
  startChallenge(id: string): Promise<string | null>;
  placeAt(p: Placement): Promise<void>;
  settings: {
    quality: Quality; lights: 'auto' | 'on' | 'off'; buildings: boolean; traffic: boolean; labels: boolean;
    hour: number; camera: 'chase' | 'cockpit'; hud: 'compact' | 'full' | 'off'; weather: 'live' | 'clear';
    volume: number; stickHold: boolean; turbulence: boolean; landingPath: boolean;
  };
}

type PanelName = 'aircraft' | 'location' | 'challenges' | 'map' | 'taxi' | 'atc' | 'autopilot' | 'settings' | 'help';
/** Panels that stay open alongside the others. */
const FLOATING: PanelName[] = ['map', 'taxi', 'atc'];

const h = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, any> = {}, ...kids: (Node | string)[]) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids);
  return el;
};

export class TopBar {
  private bar: HTMLElement;
  private panels = new Map<PanelName, HTMLElement>();
  private buttons = new Map<PanelName, HTMLElement>();
  private status: HTMLElement;
  private map: NavMap | null = null;
  private diagram: AirportDiagram | null = null;
  private busy: HTMLElement;
  private pauseBtn!: HTMLElement;
  private ground: HTMLElement;
  private groundKey = '';
  private groundMsg = '';

  constructor(private app: App) {
    this.bar = h('nav', { id: 'topbar' });
    const brand = h('div', { class: 'brand' }, h('span', { class: 'logo' }, '✈'), 'FlightSim');
    this.bar.append(brand);
    const items: [PanelName, string][] = [['aircraft', 'Aircraft'], ['location', 'Location'], ['challenges', 'Challenges'], ['map', 'Map'], ['taxi', 'Taxi'], ['atc', 'ATC'], ['autopilot', 'Autopilot'], ['settings', 'Settings'], ['help', 'Controls']];
    for (const [name, label] of items) {
      const b = h('button', { class: 'tb', onclick: () => this.toggle(name) }, label);
      this.buttons.set(name, b);
      this.bar.append(b);
    }
    this.status = h('div', { class: 'status' });
    this.busy = h('div', { id: 'busy', hidden: true }, 'Loading…');
    this.bar.append(h('div', { class: 'spacer' }), this.status,
      this.pauseBtn = h('button', { class: 'tb icon', title: 'Pause (P)', onclick: () => this.app.setPaused(!this.app.paused) }, '❚❚'));
    document.body.append(this.bar, this.busy);
    this.panels.set('aircraft', this.aircraftPanel());
    this.panels.set('location', this.locationPanel());
    this.panels.set('challenges', this.challengesPanel());
    this.panels.set('map', this.mapPanel());
    this.panels.set('taxi', this.taxiPanel());
    this.panels.set('atc', this.atcPanel());
    this.panels.set('autopilot', this.autopilotPanel());
    this.panels.set('settings', this.settingsPanel());
    this.panels.set('help', this.helpPanel());
    for (const [name, p] of this.panels) {
      p.hidden = true; document.body.append(p);
      // Every panel gets the same close button in its top-right corner.
      if (!p.querySelector(':scope > .x')) p.prepend(h('button', { class: 'x', title: 'Close', onclick: () => this.toggle(name) }, '×'));
    }
    this.ground = h('div', { id: 'ground-strip', hidden: true });
    document.body.append(this.ground);
  }

  /** Bottom strip with gate actions while parked, and a stop button while pushing back. */
  private drawGround() {
    const a = this.app, st = a.pushState;
    const key = `${a.atStand}|${st}|${a.doorsOpen}|${this.groundMsg}|${a.placement.label}`;
    if (key === this.groundKey) return;
    this.groundKey = key;
    const k = (id: string) => { const ks = a.bindings.keys(id); return ks.length ? h('kbd', {}, keyName(ks[0])) : ''; };
    const act = (label: string, id: string, f: () => void, cls = '') => h('button', { class: 'gs-btn ' + cls, onclick: f }, label, k(id));
    const push = (side: 'left' | 'right') => () => { const r = a.pushbackSide(side); this.groundMsg = r.err ?? ''; this.drawGround(); };
    if (st) {
      this.ground.replaceChildren(h('span', { class: 'gs-t' }, st === 'waiting' ? 'Tug connecting…' : 'Pushing back'), act('Stop', 'pushStop', () => a.stopPushback(), 'warn'));
    } else if (a.atStand) {
      this.ground.replaceChildren(
        h('span', { class: 'gs-t' }, 'At the gate'),
        act(a.doorsOpen ? 'Close doors' : 'Open doors', 'doors', () => { a.toggleDoors(); this.drawGround(); }),
        h('span', { class: 'gs-sep' }),
        h('span', { class: 'gs-l' }, 'Push back'),
        act('↶ Tail left', 'pushLeft', push('left')),
        act('Tail right ↷', 'pushRight', push('right')),
        this.groundMsg ? h('span', { class: 'gs-err' }, this.groundMsg) : '');
    }
    this.ground.hidden = !st && !a.atStand;
    if (this.ground.hidden) this.groundMsg = '';
  }

  toggle(name: PanelName) {
    const p = this.panels.get(name)!;
    const open = p.hidden;
    if (!FLOATING.includes(name)) this.closeAll();
    p.hidden = !open;
    this.buttons.get(name)!.classList.toggle('on', !!open);
    if (name === 'map' && open) this.map?.show();
    p.dispatchEvent(new Event(open ? 'open' : 'close'));
  }

  closeAll() {
    for (const [n, p] of this.panels) {
      if (FLOATING.includes(n) || p.hidden) continue;
      p.hidden = true; this.buttons.get(n)!.classList.remove('on');
      p.dispatchEvent(new Event('close'));
    }
  }

  private async run(label: string, f: () => Promise<void>) {
    this.busy.textContent = label; this.busy.hidden = false;
    try { await f(); } catch (e: any) { console.error(e); alert(e.message ?? e); }
    finally { this.busy.hidden = true; }
  }

  private statusT = 0;
  frame(dt: number) {
    if ((this.statusT -= dt) > 0) return;
    this.statusT = 0.25;
    const p = this.app.placement, ac = this.app.aircraft;
    this.status.textContent = `${ac.name} · ${p.airport} ${p.kind === 'gate' ? 'Gate ' : ''}${p.label}`;
    this.pauseBtn.textContent = this.app.paused ? '▶' : '❚❚';
    this.pauseBtn.classList.toggle('on', this.app.paused);
    this.pauseBtn.title = this.app.paused ? 'Resume (P)' : 'Pause (P)';
    this.map?.frame();
    this.diagram?.frame();
    this.drawGround();
  }

  // ---------- Aircraft ----------
  private aircraftPanel() {
    const list = h('div', { class: 'cards' });
    const render = () => {
      list.replaceChildren(...this.app.aircraftList.map((a) => h('button', {
        class: 'card' + (a.id === this.app.aircraft.id ? ' sel' : ''),
        onclick: () => this.run(`Loading ${a.name}…`, async () => { await this.app.setAircraft(a.id); render(); this.closeAll(); }),
      },
      h('div', { class: 'card-t' }, a.name),
      h('div', { class: 'card-s' }, `${a.engines} × ${a.kind === 'jet' ? 'turbofan' : 'piston'} · Vr ${a.vr} kt · Vref ${a.vref} kt`),
      h('div', { class: 'card-c' }, a.credit))));
    };
    render();
    return h('section', { class: 'panel', id: 'p-aircraft' }, h('h3', {}, 'Choose aircraft'), list);
  }

  // ---------- Location ----------
  private locationPanel() {
    const input = h('input', { type: 'search', placeholder: 'Airport: ICAO, IATA, name or city (e.g. KJFK, LHR, Tokyo)', autocomplete: 'off' }) as HTMLInputElement;
    const results = h('div', { class: 'results' });
    const detail = h('div', { class: 'detail' });
    let all: AirportInfo[] = [];
    airportIndex().then((x) => (all = x));
    const search = () => {
      const q = input.value.trim().toLowerCase();
      if (q.length < 2) { results.replaceChildren(); return; }
      const scored = all.map((a) => {
        let s = 0;
        if (a.icao.toLowerCase() === q || a.iata.toLowerCase() === q) s = 100;
        else if (a.icao.toLowerCase().startsWith(q)) s = 60;
        else if (a.name.toLowerCase().includes(q) || a.city.toLowerCase().includes(q)) s = 30;
        return [s ? s + Math.min(20, a.longestFt / 700) : 0, a] as const;
      }).filter(([s]) => s > 0).sort((x, y) => y[0] - x[0]).slice(0, 12);
      results.replaceChildren(...scored.map(([, a]) => h('button', { class: 'row', onclick: () => this.showAirport(a, detail) },
        h('b', {}, a.icao), a.iata ? ` ${a.iata}` : '', h('span', { class: 'dim' }, ` ${a.name}${a.city ? ', ' + a.city : ''}`))));
    };
    input.addEventListener('input', search);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') (results.firstChild as HTMLElement | null)?.click(); });
    const panel = h('section', { class: 'panel wide', id: 'p-location' }, h('h3', {}, 'Location'), input, results, detail);
    panel.addEventListener('open', () => { input.focus(); input.select(); if (!detail.childElementCount) this.showCurrent(detail, all); });
    return panel;
  }

  private async showCurrent(detail: HTMLElement, all: AirportInfo[]) {
    const idx = all.length ? all : await airportIndex();
    const a = idx.find((x) => x.icao === this.app.placement.airport);
    if (a) this.showAirport(a, detail);
  }

  async showAirport(a: AirportInfo, detail: HTMLElement) {
    const rw = h('div', { class: 'chips' }, ...a.runways.map((r) => h('button', {
      class: 'chip', onclick: () => this.run(`Moving to ${a.icao} ${r}…`, async () => {
        const s = await runwayStart(a.icao, r);
        await this.app.placeAt({ kind: 'runway', airport: a.icao, label: r, lat: s.lat, lon: s.lon, heading: s.heading });
        this.closeAll();
      }),
    }, r)));
    const gates = h('div', { class: 'chips gates' }, h('span', { class: 'dim' }, 'Loading gates from OpenStreetMap…'));
    const pos = this.app.position();
    const air = h('div', { class: 'chips' }, ...[[10, 3000], [15, 5000], [0, 10000]].map(([nm, ft]) => h('button', {
      class: 'chip', onclick: () => this.run('Moving…', async () => {
        // In the air on a long final to the longest runway, or overhead for the high option.
        const s = await runwayStart(a.icao, '');
        const back = (s.heading + 180) * Math.PI / 180, d = nm * 1852;
        const lat = s.lat + (d * Math.cos(back)) / 6378137 * 180 / Math.PI;
        const lon = s.lon + (d * Math.sin(back)) / (6378137 * Math.cos(s.lat * Math.PI / 180)) * 180 / Math.PI;
        await this.app.placeAt({ kind: 'air', airport: a.icao, label: nm ? `${nm} nm final ${s.runway}` : 'overhead', lat, lon, heading: s.heading, altFt: ft, kts: nm ? undefined : 250 });
        this.closeAll();
      }),
    }, nm ? `${nm} nm final, ${ft} ft` : `Overhead, ${ft} ft`)));
    detail.replaceChildren(
      h('h4', {}, `${a.icao}${a.iata ? ' / ' + a.iata : ''} — ${a.name}`),
      h('div', { class: 'lbl' }, 'Runway'), rw,
      h('div', { class: 'lbl' }, 'Gate / stand'), gates,
      h('div', { class: 'lbl' }, 'In the air'), air);
    void pos;
    const L = await airportLayout(a.icao);
    if (!L || !L.stands.length) { gates.replaceChildren(h('span', { class: 'dim' }, 'No gates mapped in OpenStreetMap for this airport.')); return; }
    gates.replaceChildren(...L.stands.slice(0, 400).map((s) => h('button', {
      class: 'chip', title: s.terminal ? `Terminal ${s.terminal}` : '', onclick: () => this.run(`Moving to gate ${s.ref}…`, async () => {
        // The stand point marks the nose; park the reference point a bit behind it.
        const back = (s.heading + 180) * Math.PI / 180, d = this.app.aircraft.eye[0] * 0.75;
        const lat = s.lat + (d * Math.cos(back)) / 6378137 * 180 / Math.PI;
        const lon = s.lon + (d * Math.sin(back)) / (6378137 * Math.cos(s.lat * Math.PI / 180)) * 180 / Math.PI;
        await this.app.placeAt({ kind: 'gate', airport: a.icao, label: s.ref, lat, lon, heading: s.heading });
        this.closeAll();
      }),
    }, s.ref)));
  }

  // ---------- Map ----------
  private mapPanel() {
    const el = h('section', { class: 'panel map', id: 'p-map' });
    const close = h('button', { class: 'x', onclick: () => this.toggle('map') }, '×');
    const holder = h('div', { class: 'map-holder' });
    el.append(close, holder);
    el.addEventListener('open', () => {
      this.map ??= new NavMap(holder, this.app, (a) => {
        this.toggle('location');
        this.showAirport(a, this.panels.get('location')!.querySelector('.detail') as HTMLElement);
      }, (p) => this.run('Moving…', () => this.app.placeAt(p)));
      this.map.show();
    });
    return el;
  }

  // ---------- Airport diagram ----------
  private taxiPanel() {
    const el = h('section', { class: 'panel map diagram', id: 'p-taxi' });
    const close = h('button', { class: 'x', onclick: () => this.toggle('taxi') }, '×');
    const holder = h('div', { class: 'map-holder' });
    el.append(close, holder);
    el.addEventListener('open', () => { (this.diagram ??= new AirportDiagram(holder, this.app)).show(); });
    return el;
  }

  // ---------- ATC ----------
  private atcPanel() {
    const atc = this.app.atc;
    const logEl = h('div', { class: 'atc-log' });
    const opts = h('div', { class: 'atc-opts' });
    const cs = h('input', { value: atc.callsign, class: 'atc-cs', title: 'Callsign', onchange: () => { atc.callsign = cs.value.trim() || atc.callsign; this.app.saveSession(); } }) as HTMLInputElement;
    const tog = (label: string, get: () => boolean, set: (v: boolean) => void) => {
      const b = h('button', { class: 'map-btn' + (get() ? ' on' : ''), onclick: () => { set(!get()); b.classList.toggle('on', get()); this.app.saveSession(); } }, label);
      return b;
    };
    const el = h('section', { class: 'panel atc', id: 'p-atc' },
      h('button', { class: 'x', onclick: () => this.toggle('atc') }, '×'),
      h('h3', {}, 'ATC'),
      h('div', { class: 'atc-top' }, cs, tog('Voice', () => atc.voices.enabled, (v) => { atc.voices.enabled = v; if (!v) speechSynthesis.cancel(); }),
        tog('A/P follows', () => atc.apFollows, (v) => (atc.apFollows = v))),
      logEl, opts);
    let shown = -1;
    const draw = () => {
      if (el.hidden) return;
      if (atc.log.length !== shown) {
        shown = atc.log.length;
        logEl.replaceChildren(...atc.log.slice(-30).map((l) => h('div', { class: 'atc-' + l.from }, h('span', {}, l.from === 'atc' ? l.station : 'You'), l.text)));
        logEl.scrollTop = logEl.scrollHeight;
      }
      opts.replaceChildren(...atc.options().map((o, i) => h('button', { class: 'apbtn', onclick: () => atc.request(o.id) }, `${i + 1}  ${o.label}`)));
      if (!atc.options().length) opts.append(h('span', { class: 'dim' }, 'Frequency busy…'));
    };
    atc.onChange = draw;
    el.addEventListener('open', () => { shown = -1; draw(); });
    // Requests change with the aircraft's state, not only with radio calls.
    setInterval(() => { if (!el.hidden) { const n = atc.options().map((o) => o.id).join(); if (n !== opts.dataset.ids) { opts.dataset.ids = n; draw(); } } }, 1000);
    return el;
  }

  // ---------- Autopilot ----------
  private autopilotPanel() {
    const ap = this.app.autopilot, tuner = this.app.ilsTuner;
    const btn = (label: string, on: () => boolean, click: () => void) => {
      const b = h('button', { class: 'apbtn', onclick: () => { click(); draw(); } }, label);
      return [b, on] as const;
    };
    const buttons = [
      btn('A/P', () => ap.engaged, () => ap.engage()),
      btn('A/THR', () => ap.athr, () => ap.setAthr()),
      btn('HDG', () => ap.engaged && ap.lat === 'HDG', () => { ap.lat = 'HDG'; ap.locArmed = false; }),
      btn('ALT', () => ap.engaged && ap.vert === 'ALT', () => { ap.vert = 'ALT'; ap.vs = 0; ap.gsArmed = false; }),
      btn('V/S', () => ap.engaged && ap.vert === 'VS', () => { ap.vert = 'VS'; ap.gsArmed = false; }),
      btn('LOC', () => ap.locArmed || (ap.engaged && ap.lat === 'LOC'), () => { ap.locArmed = !!ap.ils; }),
      btn('APP', () => ap.gsArmed || (ap.engaged && ap.vert === 'GS'), () => ap.armApproach()),
    ];
    const knob = (label: string, get: () => number, set: (v: number) => void, step: number, big: number, fmt = (v: number) => String(v)) => {
      const val = h('span', { class: 'apval' });
      const bump = (d: number) => { set(get() + d); draw(); };
      const row = h('div', { class: 'apknob' }, h('span', { class: 'dim' }, label),
        h('button', { onclick: () => bump(-big) }, '«'), h('button', { onclick: () => bump(-step) }, '‹'), val,
        h('button', { onclick: () => bump(step) }, '›'), h('button', { onclick: () => bump(big) }, '»'));
      return [row, () => (val.textContent = fmt(get()))] as const;
    };
    const knobs = [
      knob('SPD', () => ap.spd, (v) => (ap.spd = Math.max(40, Math.min(400, v))), 1, 10, (v) => `${v} kt`),
      knob('HDG', () => ap.hdg, (v) => (ap.hdg = ((v % 360) + 360) % 360), 1, 10, (v) => String(v).padStart(3, '0') + '°'),
      knob('ALT', () => ap.alt, (v) => (ap.alt = Math.max(0, Math.min(45000, v))), 100, 1000, (v) => `${v} ft`),
      knob('V/S', () => ap.vs, (v) => { ap.vs = Math.max(-6000, Math.min(6000, v)); }, 100, 500, (v) => `${v > 0 ? '+' : ''}${v} fpm`),
    ];
    const ils = h('select', {}) as HTMLSelectElement;
    const ilsInfo = h('div', { class: 'dim' });
    ils.addEventListener('change', () => {
      const [icao, ident] = ils.value.split(' ');
      tuner.manual = ils.value === 'auto' ? null : tuner.runwaysAt(icao).find((r) => r.ident === ident) ?? null;
      draw();
    });
    const fillIls = () => {
      const opts = [h('option', { value: 'auto' }, 'Auto (nearest aligned runway)')];
      const here = this.app.placement.airport;
      for (const r of tuner.runwaysAt(here)) opts.push(h('option', { value: `${here} ${r.ident}` }, `${here} ${r.ident}  ·  course ${Math.round(r.course)}°`));
      ils.replaceChildren(...opts);
      ils.value = tuner.manual ? `${tuner.manual.airport} ${tuner.manual.ident}` : 'auto';
    };
    const draw = () => {
      for (const [b, on] of buttons) b.classList.toggle('on', on());
      for (const [, show] of knobs) show();
      const t = tuner.current, d = ap.dev;
      ilsInfo.textContent = t ? `Tuned ${t.airport} ${t.ident}, course ${Math.round(t.course)}°` + (d?.valid ? `, ${d.distNm.toFixed(1)} nm` : ', out of range') : 'No ILS in range';
      msg.textContent = ap.message;
    };
    const msg = h('div', { class: 'warn' });
    const el = h('section', { class: 'panel', id: 'p-autopilot' }, h('h3', {}, 'Autopilot'),
      h('div', { class: 'aprow' }, ...buttons.map(([b]) => b)),
      ...knobs.map(([r]) => r),
      h('div', { class: 'set' }, h('span', {}, 'ILS'), h('div', { class: 'col' }, ils, ilsInfo)),
      msg,
      h('p', { class: 'dim small' }, 'A: autopilot · Shift+A: autothrottle · N: arm approach. Moving the stick disconnects the autopilot; the throttle keys disconnect the autothrottle.'));
    let timer = 0;
    el.addEventListener('open', () => { fillIls(); draw(); timer = window.setInterval(draw, 500); });
    el.addEventListener('close', () => clearInterval(timer));
    return el;
  }

  // ---------- Challenges ----------
  private challengesPanel() {
    const list = h('div', { class: 'ch-list' });
    const msg = h('div', { class: 'dim ch-msg' });
    const draw = () => {
      const best = bestScores();
      list.replaceChildren(...CHALLENGES.map((c) => {
        const acName = this.app.aircraftList.find((a) => a.id === c.aircraft)?.name ?? c.aircraft;
        const [dir, spd, gst] = c.wind;
        const fly = h('button', { class: 'ch-fly', onclick: async () => {
          fly.textContent = 'Loading…'; msg.textContent = '';
          const err = await this.app.startChallenge(c.id);
          fly.textContent = 'Fly';
          if (err) msg.textContent = err; else this.closeAll();
        } }, 'Fly');
        return h('div', { class: 'ch' },
          h('div', { class: 'ch-main' },
            h('b', {}, c.name),
            h('div', { class: 'dim' }, `${acName} · ${c.startNm} nm final · wind ${String(dir).padStart(3, '0')}° ${spd}${gst > spd ? 'G' + gst : ''} kt`),
            h('div', { class: 'ch-blurb' }, c.blurb)),
          h('div', { class: 'ch-side' }, h('span', { class: 'ch-best' }, best[c.id] != null ? `Best ${best[c.id]}` : 'Not flown'), fly));
      }));
    };
    draw();
    const panel = h('section', { class: 'panel', id: 'p-challenges' }, h('h3', {}, 'Landing challenges'),
      h('div', { class: 'dim' }, 'Start on a short final with the gear and flaps out and land by hand. The touchdown is scored out of 1000 for sink rate, touchdown point, centreline and speed. Magenta gates show the glidepath.'),
      msg, list);
    panel.addEventListener('open', draw);
    return panel;
  }

  /** Card in the middle of the screen with a challenge's score. */
  showChallengeResult(c: Challenge, score: Score, newBest: boolean, retry: () => void) {
    document.getElementById('ch-result')?.remove();
    const close = () => card.remove();
    const card = h('div', { id: 'ch-result' },
      h('div', { class: 'chr-head' }, h('span', { class: 'dim' }, c.name), h('b', {}, score.verdict)),
      h('div', { class: 'chr-total' }, String(score.total), h('small', {}, ' / 1000'), newBest && score.total > 0 ? h('span', { class: 'chr-best' }, 'New best') : ''),
      h('div', { class: 'chr-parts' }, ...score.parts.map((p) => h('div', { class: 'chr-part' },
        h('span', {}, p.label), h('span', { class: 'dim' }, p.value),
        h('span', { class: 'chr-bar' }, h('i', { style: `width:${(p.points / p.max) * 100}%` })), h('b', {}, `${p.points}`)))),
      h('div', { class: 'chr-btns' }, h('button', { onclick: () => { close(); retry(); } }, 'Try again'), h('button', { onclick: close }, 'Close')));
    document.body.append(card);
  }

  // ---------- Settings ----------
  private settingsPanel() {
    const s = this.app.settings;
    const seg = <T extends string>(label: string, opts: [T, string][], get: () => T, set: (v: T) => void) => {
      const row = h('div', { class: 'seg' });
      const draw = () => row.replaceChildren(...opts.map(([v, l]) => h('button', { class: get() === v ? 'on' : '', onclick: () => { set(v); draw(); } }, l)));
      draw();
      return h('div', { class: 'set' }, h('span', {}, label), row);
    };
    const tog = (label: string, get: () => boolean, set: (v: boolean) => void) =>
      seg(label, [['on', 'On'], ['off', 'Off']], () => (get() ? 'on' : 'off'), (v) => set(v === 'on'));
    const hour = h('input', { type: 'range', min: 0, max: 23, step: 1 }) as HTMLInputElement;
    const hourLbl = h('span', { class: 'dim' });
    const showHour = () => {
      const d = new Date(Date.now() + s.hour * 3600e3);
      hourLbl.textContent = `+${s.hour} h (UTC ${d.toISOString().slice(11, 16)})`;
    };
    hour.value = String(s.hour); showHour();
    const metarLine = h('div', { class: 'set dim metar' });
    const showMetar = () => { metarLine.textContent = this.app.metar()?.raw ?? (API ? 'No METAR yet' : 'Live weather and live traffic need the proxy in vite.config.ts, which this site does not have.'); };
    showMetar(); setInterval(showMetar, 5000);
    hour.addEventListener('input', () => { s.hour = +hour.value; showHour(); });
    const vol = h('input', { type: 'range', min: 0, max: 100, step: 5 }) as HTMLInputElement;
    const volLbl = h('span', { class: 'dim' });
    const showVol = () => { volLbl.textContent = s.volume ? `${Math.round(s.volume * 100)}%` : 'Off'; };
    vol.value = String(Math.round(s.volume * 100)); showVol();
    vol.addEventListener('input', () => { s.volume = +vol.value / 100; showVol(); });
    // The mute key changes the volume behind the panel's back.
    setInterval(() => { const v = Math.round(s.volume * 100); if (+vol.value !== v) { vol.value = String(v); showVol(); } }, 500);
    return h('section', { class: 'panel', id: 'p-settings' }, h('h3', {}, 'Settings'),
      seg('Graphics', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']], () => s.quality, (v) => (s.quality = v)),
      seg('Camera', [['chase', 'Chase'], ['cockpit', 'Cockpit']], () => s.camera, (v) => (s.camera = v)),
      seg('Airport lights', [['auto', 'Auto'], ['on', 'On'], ['off', 'Off']], () => s.lights, (v) => (s.lights = v)),
      tog('3D buildings', () => s.buildings, (v) => (s.buildings = v)),
      tog('Traffic', () => s.traffic, (v) => (s.traffic = v)),
      tog('Traffic labels', () => s.labels, (v) => (s.labels = v)),
      tog('Landing path gates', () => s.landingPath, (v) => (s.landingPath = v)),
      seg('Keyboard stick', [['hold', 'Stays put'], ['spring', 'Springs back']], () => (s.stickHold ? 'hold' : 'spring'), (v) => (s.stickHold = v === 'hold')),
      seg('Flight data', [['compact', 'Compact'], ['full', 'Full'], ['off', 'Off']], () => s.hud, (v) => (s.hud = v)),
      seg('Weather', [['live', 'Live METAR'], ['clear', 'Clear']], () => s.weather, (v) => (s.weather = v)),
      tog('Turbulence', () => s.turbulence, (v) => (s.turbulence = v)),
      metarLine,
      h('div', { class: 'set' }, h('span', {}, 'Time of day'), h('div', { class: 'col' }, hour, hourLbl)),
      h('div', { class: 'set' }, h('span', {}, 'Sound'), h('div', { class: 'col' }, vol, volLbl)));
  }

  private helpPanel() {
    const B = this.app.bindings;
    const list = h('div', { class: 'keys' });
    const note = h('div', { class: 'keys-note dim' }, 'Click a key to change it, then press the new key. Esc cancels, Backspace removes it.');
    let stopCapture: (() => void) | null = null;
    const capture = (btn: HTMLElement, id: string, slot: number) => {
      stopCapture?.();
      btn.textContent = 'Press a key…'; btn.classList.add('cap');
      B.capturing = true;
      const onKey = (e: KeyboardEvent) => {
        if (['ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(e.code)) return;
        e.preventDefault(); e.stopPropagation();
        done();
        if (e.code === 'Escape') { draw(); return; }
        const label = ACTIONS.find((x) => x.id === id)!.label;
        if (e.code === 'Backspace' || e.code === 'Delete') { B.bind(id, slot, null); note.textContent = `Removed a key from "${label}".`; draw(); return; }
        const combo = comboOf(e);
        const taken = B.bind(id, slot, combo);
        note.textContent = taken.length ? `${keyName(combo)} now does "${label}". It was taken off "${taken.join('", "')}".` : `${keyName(combo)} now does "${label}".`;
        draw();
      };
      const done = () => { removeEventListener('keydown', onKey, true); setTimeout(() => (B.capturing = false)); stopCapture = null; };
      stopCapture = () => { done(); draw(); };
      addEventListener('keydown', onKey, true);
    };
    const draw = () => {
      const rows: HTMLElement[] = [];
      let group = '';
      for (const a of ACTIONS) {
        if (a.group !== group) { group = a.group; rows.push(h('div', { class: 'keys-g' }, group)); }
        const ks = B.keys(a.id);
        const slots = ks.map((k, i) => { const b = h('button', { class: 'kchip', onclick: () => capture(b, a.id, i) }, keyName(k)); return b; });
        const add = h('button', { class: 'kchip add', title: 'Add a key', onclick: () => capture(add, a.id, ks.length) }, ks.length ? '+' : 'Set key');
        if (ks.length < 3) slots.push(add);
        rows.push(h('div', { class: 'keys-r' }, h('span', {}, a.label), h('span', { class: 'kslots' }, ...slots)));
      }
      list.replaceChildren(...rows);
    };
    draw();
    const el = h('section', { class: 'panel wide', id: 'p-help' },
      h('div', { class: 'keys-head' }, h('h3', {}, 'Controls'),
        h('button', { class: 'map-btn', onclick: () => { if (confirm('Put every key back to its default?')) { B.reset(); note.textContent = 'All keys are back to their defaults.'; draw(); } } }, 'Reset to defaults')),
      note, list,
      h('p', { class: 'dim small' }, 'Mouse drag looks around, and the wheel zooms the chase camera. A gamepad uses the left stick for pitch and roll, the right stick X for rudder and the right stick Y for throttle.'));
    el.addEventListener('close', () => stopCapture?.());
    el.addEventListener('open', () => draw());
    return el;
  }
}
