import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { asset } from './asset';
import { FDM } from './fdm';
import { Controls } from './controls';
import { KeyBindings } from './keys';
import { runwayStart, runwayEnds } from './airports';
import { Buildings } from './buildings';
import { TrafficManager } from './traffic';
import { ChaseCamera } from './camera';
import { Hud } from './hud';
import { maybeProfile } from './profiler';
import { QualityManager } from './quality';
import { AircraftLights } from './aircraftLights';
import { startAirportLights } from './lighting/airportLights.js';
import { AIRCRAFT, aircraftById, type AircraftDef } from './aircraft';
import { TopBar, type App, type Placement } from './ui/topbar';
import { daylightOffset, loadSession, saveSession } from './session';
import { Cockpit } from './cockpit/cockpit';
import { Exterior } from './exterior';
import { Engines } from './engines';
import { Weather } from './weather';
import { Autopilot } from './autopilot';
import { IlsTuner, locDots, gsDots } from './nav';
import { TaxiRoute, planTaxi } from './taxi';
import { TaxiLine } from './taxiLine';
import { Atc } from './atc';
import { JetBridges, type Dock } from './jetbridges';
import { GroundServices, AiTugs } from './services';
import { GEAR_M } from './traffic/ai';
import { Towers } from './towers';
import { Pushback } from './pushback';
import { airportLayout, airportDecor, airportTowers, distM } from './airportData';
import type { FlightData } from './cockpit/displays';
import { airportIndex, type AirportInfo } from './airports';
import { Sound } from './sound';
import { LandingReport } from './landing';
import { Callouts } from './callouts';
import { Effects } from './effects';
import { LandingPath } from './landingPath';
import { OpenTerrain } from './terrain';
import { OpenImagery, OSM_CREDIT, SENTINEL_CREDIT, TERRAIN_CREDIT, USGS_CREDIT } from './imagery';
import { Pavement } from './pavement';
import { AUTOLAND, CHALLENGES, ChallengeRun, challengeMetar, scoreTouchdown, saveScore } from './challenges';

const FT = 0.3048;

/** Starts the simulator. `progress` is told what is loading. */
export async function main(progress: (step: string) => void): Promise<App> {
  maybeProfile();
  const session = loadSession();
  let ac: AircraftDef = aircraftById(session.aircraft);
  const fdm = new FDM();
  progress('Loading the globe and the flight model…');
  // Neither needs the viewer, so they download while Cesium starts.
  const fdmLoad = fdm.load(ac);
  const startAt = runwayStart(session.airport, session.runway).catch(() => runwayStart('KEWR', '22R'));
  fdmLoad.catch(() => {}); startAt.catch(() => {}); // reported where they are awaited
  const viewer = new Cesium.Viewer('globe', {
    baseLayer: new Cesium.ImageryLayer(new OpenImagery()),
    terrainProvider: new OpenTerrain(),
    animation: false, timeline: false, baseLayerPicker: false, geocoder: false, homeButton: false,
    sceneModePicker: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false,
    selectionIndicator: false, shouldAnimate: true, msaaSamples: 4,
    useBrowserRecommendedResolution: false,
  });
  const scene = viewer.scene;
  const quality = new QualityManager(viewer);
  scene.globe.enableLighting = true;
  scene.globe.depthTestAgainstTerrain = true;
  scene.globe.tileCacheSize = 400;
  scene.globe.preloadSiblings = true;
  scene.fog.enabled = true;
  scene.screenSpaceCameraController.enableInputs = false;
  viewer.creditDisplay.addStaticCredit(new Cesium.Credit(`${USGS_CREDIT} · ${SENTINEL_CREDIT} · ${TERRAIN_CREDIT} · Airports and buildings ${OSM_CREDIT}, Overture Maps`, true));
  // The flight data sits above the credits however many lines they take.
  new ResizeObserver(([e]) => document.documentElement.style.setProperty('--credits', `${e.contentRect.height}px`)).observe(viewer.bottomContainer);
  const pavement = new Pavement(viewer.imageryLayers);

  const terrainAt = async (lat: number, lon: number) => {
    const [c] = await Cesium.sampleTerrainMostDetailed(scene.terrainProvider, [Cesium.Cartographic.fromDegrees(lon, lat)]);
    // A failed tile must not read as sea level, which would drop the ground from under the aircraft.
    if (c.height === undefined) throw new Error('no terrain data');
    return c.height;
  };

  const rs = await startAt;
  let hourOffset = session.hourOffset ?? daylightOffset(rs.lon);
  viewer.clock.currentTime = Cesium.JulianDate.addHours(viewer.clock.currentTime, hourOffset, new Cesium.JulianDate());
  let place: Placement = { kind: 'runway', airport: rs.airport, label: rs.runway, lat: rs.lat, lon: rs.lon, heading: rs.heading };
  const loadModel = (a: AircraftDef) => Cesium.Model.fromGltfAsync({ url: asset(`models/${a.id}/model.gltf`), scene, backFaceCulling: false });
  progress(`Loading the ${ac.name} and the terrain at ${place.airport}…`);
  const [firstModel, firstGround] = await Promise.all([loadModel(ac), terrainAt(place.lat, place.lon), fdmLoad]);
  let groundM = firstGround;
  fdm.placeOnGround(place.lat, place.lon, place.heading, groundM);
  let model = scene.primitives.add(firstModel) as Cesium.Model;
  let exterior = new Exterior(ac.id);
  const acLights = new AircraftLights(scene, model, viewer.clock, ac);

  let cockpit = new Cockpit(scene, ac.id);
  const bindings = new KeyBindings();
  const controls = new Controls(ac, bindings);
  controls.stickHold = session.stickHold ?? true;
  const engines = new Engines(fdm, ac);
  const weather = new Weather(scene, fdm);
  weather.setMode(session.weather ?? 'live');
  weather.turbulence = session.turbulence ?? true;
  const ap = new Autopilot(fdm);
  ap.setKind(ac.kind, ac.flare);
  let airportList: AirportInfo[] = [];
  const layouts = new Map<string, NonNullable<Awaited<ReturnType<typeof airportLayout>>>>();
  const preloadLayout = (icao: string) => airportLayout(icao).then((x) => { if (x) layouts.set(icao, x); });
  airportIndex().then((a) => (airportList = a));
  const ilsTuner = new IlsTuner(runwayEnds, (lat, lon) => airportList
    .filter((a) => Math.abs(a.lat - lat) < 0.5 && Math.abs(a.lon - lon) < 0.6 && a.longestFt >= 3000).map((a) => a.icao));
  const taxi = new TaxiRoute();
  const taxiLine = new TaxiLine(viewer);
  let taxiMsg = '', taxiMsgT = 0;
  const atc = new Atc({
    get: (p) => fdm.get(p),
    airport: () => app.currentAirport(),
    nearbyAirports: (lat, lon) => airportList
      .filter((a) => a.longestFt >= (ac.kind === 'piston' ? 2500 : 5500))
      .map((a) => ({ a, d: distM(lat, lon, a.lat, a.lon) })).filter((x) => x.d < 150 * 1852)
      .sort((x, y) => x.d - y.d).slice(0, 8).map(({ a }) => ({ icao: a.icao, name: a.name, city: a.city })),
    ends: runwayEnds,
    layout: (icao) => layouts.get(icao),
    metar: () => (weather.mode === 'live' ? weather.metar : null),
    traffic: () => traffic.list(),
    activeRunway: (icao) => (traffic.activeAirport === icao ? traffic.ai.departureRwy?.ident ?? null : null),
    taxi, taxiTo: (t) => app.taxiTo(t),
    tuneIls: (t) => { ilsTuner.manual = t; },
    ap, piston: () => ac.kind === 'piston', gearAglFt: () => ac.startAglFt,
    atStand: () => atStand && !!DOORS[ac.id],
    pushing: () => pushback.active || pushWaiting > 0,
    pushback: (tail) => app.pushback(tail),
  });
  atc.callsign = session.callsign ?? (ac.kind === 'piston' ? 'N172SP' : 'Skyline 214');
  atc.voices.enabled = session.atcVoice ?? true;
  const cam = new ChaseCamera(scene);
  cam.setAircraft(ac.eye, ac.chaseRange);
  const hud = new Hud(document.getElementById('hud')!);
  hud.full = session.hud === 'full';
  document.getElementById('hud')!.hidden = session.hud === 'off';
  const help = document.getElementById('help')!;
  help.textContent = bindings.text();
  bindings.onChange = () => { help.textContent = bindings.text(); };
  let paused = false;

  // Runway, taxiway, approach and street lights plus taxiway signs from OpenStreetMap around the aircraft.
  const lights = startAirportLights({
    viewer, Cesium,
    getLLA: () => [fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'), fdm.get('position/h-sl-ft') * FT],
    getGroundElevation: () => groundM,
  });
  if (session.lights) { lights.settings.lights = session.lights; lights.refresh(); }

  const buildings = new Buildings(scene);
  const bridges = new JetBridges(scene);
  // Door position on the left of the fuselage (forward of the reference point, half-width, sill height).
  const DOORS: Record<string, [number, number, number]> = { '777-300ER': [24.5, 3.1, 5.3], '737-800': [13.5, 1.9, 2.7], A320: [12.7, 2.0, 3.4] };
  let bridgeApt = '', bridgeRetry = 0;
  const services = new GroundServices(scene);
  const aiTugs = new AiTugs(scene);
  const towers = new Towers(scene);
  let towerApt = '', towerRetry = 0;
  const pushback = new Pushback();
  let pushWaiting = 0; // seconds the tug has been attached before the push starts
  const AC_LEN: Record<string, number> = { '777-300ER': 74, '737-800': 40, A320: 38 };
  let atStand = false;
  buildings.enabled = session.buildings ?? true;
  const traffic = new TrafficManager(scene, place.airport);
  traffic.enabled = session.traffic ?? true;
  const sound = new Sound(session.volume ?? 0.6);
  const landing = new LandingReport();
  const callouts = new Callouts();
  const effects = new Effects(scene);
  const landingPath = new LandingPath(scene);
  landingPath.enabled = session.landingPath ?? true;
  /** The landing challenge being flown, if any. */
  let run: ChallengeRun | null = null;
  let startingChallenge = false;
  const endChallenge = () => { if (!run) return; run = null; weather.force(null); ilsTuner.manual = null; };
  let mutedVol = 0;
  /** Sim rate (time acceleration), as in MSFS: physics, AI traffic and the clock run this much faster. */
  let simRate = 1;
  const RATES = [1, 2, 4, 8];
  const setRate = (r: number) => { simRate = r; viewer.clock.multiplier = r; taxiMsg = `Sim rate ${r}x`; taxiMsgT = 9; };
  let gearPos = fdm.get('gear/gear-pos-norm');
  const setTrafficAirport = (icao: string, runway?: string) =>
    runwayEnds(icao).then((ends) => traffic.setAirport(icao, ends, runway ?? longest(ends), { lat: place.lat, lon: place.lon }));
  const longest = (ends: { ident: string; lengthM: number }[]) => [...ends].sort((a, b) => b.lengthM - a.lengthM)[0]?.ident ?? '';
  setTrafficAirport(place.airport, place.kind === 'runway' ? place.label : undefined);
  preloadLayout(place.airport);
  atc.reset(place.kind, place.airport, place.label);

  const persist = () => saveSession({
    aircraft: ac.id, airport: place.airport, runway: place.kind === 'runway' ? place.label : '',
    lights: lights.settings.lights, buildings: buildings.enabled, traffic: traffic.enabled, hourOffset: session.hourOffset, weather: weather.mode,
    callsign: atc.callsign, atcVoice: atc.voices.enabled, hud: session.hud, volume: sound.volume, stickHold: controls.stickHold, turbulence: weather.turbulence, landingPath: landingPath.enabled,
  });

  const app: App = {
    viewer, aircraftList: AIRCRAFT,
    get aircraft() { return ac; },
    get placement() { return place; },
    get paused() { return paused; },
    setPaused(p) { paused = p; },
    position: () => ({ lat: fdm.get('position/lat-geod-deg'), lon: fdm.get('position/long-gc-deg'), heading: (fdm.get('attitude/psi-deg') + 360) % 360, altFt: fdm.get('position/h-sl-ft'), kts: fdm.get('velocities/vc-kts') }),
    traffic: () => traffic.list(),
    metar: () => weather.metar,
    autopilot: ap, ilsTuner, taxi, atc, saveSession: () => persist(),
    currentAirport() {
      const { lat, lon } = app.position();
      let best = place.airport, bd = 8000;
      for (const a of airportList) { const d = distM(lat, lon, a.lat, a.lon); if (d < bd) { bd = d; best = a.icao; } }
      return best;
    },
    taxiTo(t) {
      if (!t) { taxi.set(null); return null; }
      const icao = app.currentAirport();
      const L = layouts.get(icao);
      if (!L) { preloadLayout(icao); return 'Taxiway data is still loading, try again in a moment.'; }
      const p = app.position();
      // The stand mark is where the nose stops; the reference point stops a little behind it.
      const plan = planTaxi(L, p.lat, p.lon, p.heading, t.kind === 'stand' ? { ...t, stopBackM: ac.eye[0] * 0.75 } : t);
      if (!plan) return 'No taxi route found from here.';
      taxi.set(plan);
      return null;
    },
    pushback(tailToward) {
      if (!DOORS[ac.id]) return { err: 'No tug for this aircraft.' };
      if (pushback.active || pushWaiting > 0) return { err: 'Already pushing back.' };
      if (!(fdm.get('gear/unit[1]/WOW') > 0) || fdm.get('velocities/vg-fps') > 2) return { err: 'Stop on the ground before pushing back.' };
      const p = app.position();
      const L = layouts.get(app.currentAirport());
      if (!L) return { err: 'Taxiway data is still loading.' };
      if (!pushback.plan(L, p.lat, p.lon, p.heading, tailToward, AC_LEN[ac.id] ?? 40)) return { err: 'No taxilane behind the aircraft.' };
      // Start once the tug is on and the bridge has pulled back.
      pushback.active = false; pushWaiting = 0.001;
      taxi.set(null);
      exterior.state.doors = exterior.state.cargo = false;
      services.callTug();
      return { tail: pushback.tailBearing };
    },
    pushbackSide(side) {
      const h = app.position().heading;
      return app.pushback((h + (side === 'left' ? -90 : 90) + 360) % 360);
    },
    stopPushback() {
      if (!app.pushState) return;
      pushback.stop(fdm); pushWaiting = 0; services.releaseTug();
      controls.parkingBrake = true; taxiMsg = 'Pushback stopped';
    },
    get pushState() { return pushback.active ? 'pushing' : pushWaiting > 0 ? 'waiting' : null; },
    get atStand() { return atStand && !!DOORS[ac.id] && !pushback.active && pushWaiting === 0; },
    get doorsOpen() { return exterior.state.doors; },
    toggleDoors() { const st = exterior.state; st.doors = st.cargo = !st.doors; },
    bindings,
    setAutoTaxi(on) {
      if (!on) { taxi.auto = false; return null; }
      if (!taxi.plan) return 'Plan a route first.';
      if (!(fdm.get('gear/unit[1]/WOW') > 0)) return 'Auto taxi works on the ground only.';
      if (!engines.anyRunning) return 'Start the engines first (E).';
      ap.disconnect(''); ap.setAthr(false);
      Object.assign(controls, { parkingBrake: false, reverse: false, speedbrake: 0 });
      taxi.auto = true; taxiMsg = '';
      return null;
    },
    async setAircraft(id) {
      const next = aircraftById(id);
      if (next.id === ac.id) return;
      paused = true;
      const m = await loadModel(next);
      await fdm.load(next);
      scene.primitives.remove(model);
      model = scene.primitives.add(m) as Cesium.Model;
      ac = next;
      cockpit.destroy(); cockpit = new Cockpit(scene, ac.id);
      exterior = new Exterior(ac.id);
      ap.disconnect(''); ap.setAthr(false); ap.setKind(ac.kind, ac.flare);
      acLights.setAircraft(model, ac);
      controls.setAircraft(ac);
      cam.setAircraft(ac.eye, ac.chaseRange);
      await app.placeAt(place);
      paused = false;
      persist();
    },
    async startChallenge(id) {
      const c = [AUTOLAND, ...CHALLENGES].find((x) => x.id === id);
      if (!c) return 'Unknown challenge.';
      const rwy = (await runwayEnds(c.airport)).find((r) => r.ident === c.runway);
      if (!rwy) return `No runway ${c.runway} at ${c.airport} in the database.`;
      startingChallenge = true;
      try {
        endChallenge();
        ap.disconnect(''); // or it would still be rolling out from the last landing
        await app.setAircraft(c.aircraft);
        const kts = ac.vref + (ac.kind === 'piston' ? 10 : 5);
        // Start far enough out that the autopilot can fly the glidepath for SETTLE seconds and hand
        // over at the challenge distance.
        const SETTLE = 25;
        const startM = c.startNm * 1852 + SETTLE * kts * 0.5144;
        const b = (rwy.heading + 180) * Math.PI / 180, R = 6371000;
        const lat = rwy.lat + startM * Math.cos(b) / R * 180 / Math.PI;
        const lon = rwy.lon + startM * Math.sin(b) / (R * Math.cos(rwy.lat * Math.PI / 180)) * 180 / Math.PI;
        const glideFt = rwy.elevFt + (startM + 300) * Math.tan(3 * Math.PI / 180) / 0.3048;
        const ils = { airport: c.airport, ident: c.runway, lat: rwy.lat, lon: rwy.lon, course: rwy.heading, lengthM: rwy.lengthM, elevFt: rwy.elevFt };
        weather.force(challengeMetar(c, rwy.lat, rwy.lon, rwy.elevFt * 0.3048));
        await app.placeAt({ kind: 'air', airport: c.airport, label: c === AUTOLAND ? c.name : `Challenge: ${c.name}`, lat, lon, heading: rwy.heading, altFt: glideFt, kts });
        ilsTuner.manual = ils; ap.ils = ils;
        // The wind has to be set before the settle so the autopilot flies the approach in it.
        weather.update(0, lat, lon, glideFt - rwy.elevFt, acLights.day);
        ap.engage(true); ap.setAthr(true); ap.spd = kts; ap.armApproach();
        let thr = 0.5;
        const flaps = ac.flaps.length - 1;
        fdm.placeOnApproach(lat, lon, rwy.heading, glideFt, kts, groundM, ac.flaps[flaps].norm, SETTLE, (tdt) => {
          const t = ap.update(tdt, fdm.get('position/h-agl-ft') - ac.startAglFt);
          if (t !== null) { thr = t; for (let e = 0; e < ac.engines; e++) fdm.set(`fcs/throttle-cmd-norm[${e}]`, t); }
        });
        // The settle leaves the pitch and thrust right but not always the line, so slide it sideways
        // onto the centreline, wings level, holding its crab. Its height and distance out stay as flown.
        const cosLat = Math.cos(rwy.lat * Math.PI / 180);
        const eM = (fdm.get('position/long-gc-deg') - rwy.lon) * Math.PI / 180 * R * cosLat;
        const nM = (fdm.get('position/lat-geod-deg') - rwy.lat) * Math.PI / 180 * R;
        const alongM = eM * Math.sin(b) + nM * Math.cos(b);
        const track = Math.atan2(fdm.get('velocities/v-east-fps'), fdm.get('velocities/v-north-fps')) * 180 / Math.PI;
        const crab = ((fdm.get('attitude/psi-deg') - track + 540) % 360) - 180;
        fdm.reposition(rwy.lat + alongM * Math.cos(b) / R * 180 / Math.PI,
          rwy.lon + alongM * Math.sin(b) / (R * cosLat) * 180 / Math.PI,
          fdm.get('position/h-sl-ft'), rwy.heading, Math.max(-15, Math.min(15, crab)));
        // Hand over: the stick centred with the autopilot's pitch moved into the trim (every model
        // sums the two), its thrust on the levers, gear down and landing flaps.
        const auto = c === AUTOLAND;
        const pitch = fdm.get('fcs/pitch-trim-cmd-norm') + (auto ? 0 : fdm.get('fcs/elevator-cmd-norm'));
        if (!auto) { ap.disconnect(''); ap.setAthr(false); }
        Object.assign(controls, { elevator: 0, aileron: 0, rudder: 0, trim: Math.max(-1, Math.min(1, pitch)), throttle: thr,
          gearDown: true, flapIndex: flaps, parkingBrake: false, speedbrake: 0, reverse: false });
        engines.sync(ac);
        run = new ChallengeRun(c, rwy.lengthM, rwy.widthM || 45, ac.vref);
        if (!auto) { taxiMsg = `${c.name}: you have control`; taxiMsgT = 4; }
        return null;
      } finally { startingChallenge = false; }
    },
    async placeAt(p) {
      sound.reset(); landing.reset(); callouts.reset(); if (simRate !== 1) setRate(1);
      if (!startingChallenge) endChallenge();
      place = p;
      taxi.set(null); taxiMsg = '';
      pushback.stop(fdm); pushWaiting = 0; services.releaseTug();
      preloadLayout(p.airport);
      atc.reset(p.kind, p.airport, p.label);
      if (p.kind === 'air') {
        groundM = await terrainAt(p.lat, p.lon).catch(() => groundM);
        fdm.placeInAir(p.lat, p.lon, p.heading, Math.max(p.altFt ?? 3000, groundM / FT + 1000), p.kts ?? ac.vref + 60, groundM);
        controls.setAircraft(ac);
        Object.assign(controls, { gearDown: false, parkingBrake: false, throttle: ac.kind === 'piston' ? 0.75 : 0.6, flapIndex: 0 });
      } else {
        groundM = await terrainAt(p.lat, p.lon).catch(() => 0); // corrected by the next good sample
        fdm.placeOnGround(p.lat, p.lon, p.heading, groundM);
        controls.setAircraft(ac);
        // At a gate the aircraft is cold and dark with its doors open, ready for boarding.
        if (p.kind === 'gate') { controls.flapIndex = 0; controls.throttle = 0; engines.sync(ac); engines.coldStart(); exterior.state.doors = exterior.state.cargo = true; }
      }
      if (p.kind !== 'gate') { engines.sync(ac); exterior.state.doors = exterior.state.cargo = false; }
      setTrafficAirport(p.airport, p.kind === 'runway' ? p.label : undefined);
      persist();
    },
    settings: {
      get quality() { return quality.quality; }, set quality(v) { quality.set(v); },
      get lights() { return lights.settings.lights; }, set lights(v) { lights.settings.lights = v; lights.refresh(); persist(); },
      get buildings() { return buildings.enabled; }, set buildings(v) { buildings.enabled = v; persist(); },
      get traffic() { return traffic.enabled; }, set traffic(v) { traffic.enabled = v; persist(); },
      get labels() { return traffic.renderer.showLabels; }, set labels(v) { traffic.renderer.showLabels = v; },
      get hour() { return hourOffset; },
      set hour(v) {
        const d = v - hourOffset; hourOffset = session.hourOffset = v;
        viewer.clock.currentTime = Cesium.JulianDate.addHours(viewer.clock.currentTime, d, new Cesium.JulianDate()); persist();
      },
      get camera() { return cam.mode; }, set camera(v) { cam.mode = v; },
      get hud() { return hudEl.hidden ? 'off' : hud.full ? 'full' : 'compact'; },
      set hud(v) { hudEl.hidden = v === 'off'; hud.full = v === 'full'; session.hud = v; persist(); },
      get weather() { return weather.mode; }, set weather(v) { weather.setMode(v); persist(); },
      get landingPath() { return landingPath.enabled; }, set landingPath(v) { landingPath.enabled = v; persist(); },
      get turbulence() { return weather.turbulence; }, set turbulence(v) { weather.turbulence = v; persist(); },
      get volume() { return sound.volume; }, set volume(v) { sound.volume = v; persist(); },
      get stickHold() { return controls.stickHold; }, set stickHold(v) { controls.stickHold = v; if (!v) controls.elevator = controls.aileron = 0; persist(); },
    },
  };
  const hudEl = document.getElementById('hud')!;
  // Stick position: a dot in a box for pitch and roll, and a bar under it for the rudder.
  const stickEl = document.createElement('div');
  stickEl.id = 'stick';
  stickEl.title = 'Stick position (Enter centres it)';
  stickEl.innerHTML = '<i></i><b></b><u></u>';
  document.body.append(stickEl);
  let stickLayoutT = 0;
  const [stickDot, rudderMark] = [stickEl.querySelector('b')!, stickEl.querySelector('u')!];
  const topbar = new TopBar(app);

  controls.onAction = (a) => {
    const say = (r: { err?: string }) => { if (r.err) taxiMsg = r.err; };
    switch (a) {
      case 'camera': cam.cycle(); break;
      case 'pause': paused = !paused; break;
      case 'simFaster': setRate(RATES[Math.min(RATES.length - 1, RATES.indexOf(simRate) + 1)]); break;
      case 'simSlower': setRate(RATES[Math.max(0, RATES.indexOf(simRate) - 1)]); break;
      case 'mute': if (sound.volume) { mutedVol = sound.volume; app.settings.volume = 0; } else app.settings.volume = mutedVol || 0.6; taxiMsg = sound.volume ? 'Sound on' : 'Sound off'; taxiMsgT = 9; break;
      case 'quality': quality.cycle(); break;
      case 'buildings': app.settings.buildings = !buildings.enabled; break;
      case 'traffic': app.settings.traffic = !traffic.enabled; break;
      case 'labels': traffic.renderer.showLabels = !traffic.renderer.showLabels; break;
      case 'help': help.hidden = !help.hidden; break;
      case 'map': topbar.toggle('map'); break;
      case 'lights': { const order = ['auto', 'on', 'off'] as const; app.settings.lights = order[(order.indexOf(lights.settings.lights) + 1) % 3]; break; }
      case 'time': app.settings.hour = (app.settings.hour + 1) % 24; break;
      case 'ap': if (fdm.get('position/h-agl-ft') - ac.startAglFt > 100 || ap.engaged) ap.engage(); break;
      case 'athr': ap.setAthr(); break;
      case 'app': if (!ap.engaged && fdm.get('position/h-agl-ft') - ac.startAglFt > 100) ap.engage(true); ap.armApproach(); break;
      case 'start': engines.startAll(); break;
      case 'cutoff': engines.cutoffAll(); break;
      case 'autoTaxi': { const err = app.setAutoTaxi(!taxi.auto); if (err) taxiMsg = err; break; }
      case 'diagram': topbar.toggle('taxi'); break;
      case 'atc': topbar.toggle('atc'); break;
      case 'pushLeft': say(app.pushbackSide('left')); break;
      case 'pushRight': say(app.pushbackSide('right')); break;
      case 'pushStop': app.stopPushback(); break;
      case 'doors': app.toggleDoors(); break;
      case 'close': topbar.closeAll(); break;
      case 'reset': app.placeAt(place); break;
      default: {
        const n = /^atc([1-6])$/.exec(a);
        if (n) { const o = atc.options()[+n[1] - 1]; if (o) atc.request(o.id); }
      }
    }
  };


  let slowTimer = 0;
  // Aircraft pose, reused every frame.
  const pos = new Cesium.Cartesian3();
  const hpr = new Cesium.HeadingPitchRoll();
  const frame = new Cesium.Matrix4();
  const offset = new Cesium.Cartesian3();
  let terrainTimer = 0;
  let sampling = false;
  let last = performance.now();
  const frameTimes: number[] = [];

  scene.preUpdate.addEventListener(() => {
    const now = performance.now();
    const dt = (now - last) / 1000;
    last = now;
    if (taxiMsg && (taxiMsgT += dt) > 12) { taxiMsg = ''; taxiMsgT = 0; }
    if (!paused) {
      controls.update(dt, fdm);
      engines.update(dt);
      atc.update(dt);
      const aglFt = fdm.get('position/h-agl-ft') - ac.startAglFt;
      weather.update(dt, fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'), aglFt, acLights.day);
      const report = landing.update(dt, [0, 1, 2].some((i) => fdm.get(`gear/unit[${i}]/WOW`) > 0), aglFt,
        -fdm.get('velocities/h-dot-fps'), fdm.get('accelerations/Nz'), fdm.get('velocities/vc-kts'));
      if (report) { taxiMsg = report; taxiMsgT = 0; }
      if (run) {
        const d = ap.ils === ilsTuner.manual ? ap.dev : null;
        const td = d && run.update([1, 2].some((i) => fdm.get(`gear/unit[${i}]/WOW`) > 0), -fdm.get('velocities/h-dot-fps') * 60, d.alongM, d.crossM, fdm.get('velocities/vc-kts'));
        if (td) {
          const c = run.c, score = scoreTouchdown(td);
          topbar.showChallengeResult(c, score, saveScore(c.id, score.total), () => app.startChallenge(c.id));
        }
      }
      sound.warnings(callouts.update(dt, {
        kind: ac.kind, airbus: ac.maker === 'Airbus', raFt: aglFt, vsFpm: fdm.get('velocities/h-dot-fps') * 60,
        ias: fdm.get('velocities/vc-kts'), vmo: ac.vmo, alphaDeg: fdm.get('aero/alpha-deg'), bankDeg: fdm.get('attitude/phi-deg'),
        onGround: [0, 1, 2].some((i) => fdm.get(`gear/unit[${i}]/WOW`) > 0), gearDown: fdm.get('gear/gear-pos-norm') > 0.99,
        throttle: controls.throttle, volume: sound.volume,
      }));
      // Autopilot: the pilot taking the stick or throttle disconnects it; otherwise its commands
      // replace the ones the controls just wrote.
      if (ap.engaged && controls.pilotInput) ap.disconnect('AP DISCONNECT');
      if (ap.athr && controls.throttleInput) ap.setAthr(false);
      // A held stick would jump back in when the autopilot lets go, so it rests centred under the AP.
      if (ap.engaged) controls.elevator = controls.aileron = 0;
      ilsTuner.update(dt, fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'), fdm.get('position/h-sl-ft'), fdm.get('attitude/psi-deg'));
      if (ap.ils !== ilsTuner.current && !(ap.engaged && (ap.lat === 'LOC' || ap.vert === 'GS'))) ap.ils = ilsTuner.current;
      // Keep JSBSim's ground at full-detail terrain height. globe.getHeight() reads whatever tile level
      // happens to be loaded and can be hundreds of metres off, so sample the most detailed level instead.
      if ((terrainTimer -= dt) <= 0 && !sampling) {
        terrainTimer = 0.5;
        sampling = true;
        terrainAt(fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'))
          .then((h) => { groundM = h; fdm.set('position/terrain-elevation-asl-ft', h / FT); })
          .catch(() => {})
          .finally(() => (sampling = false));
      }
      // Steering, brakes or throttle from the pilot hand control back.
      if (taxi.auto && (controls.groundInput || controls.throttleInput)) taxi.auto = false;
      if (pushWaiting > 0 && services.tugReady && (pushWaiting += dt) > 6) {
        pushWaiting = 0; pushback.active = true; Object.assign(controls, { parkingBrake: false, throttle: Math.min(controls.throttle, 0.05) });
      }
      if (taxi.plan) taxi.update(fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'));
      fdm.advance(dt, undefined, (tdt) => {
        if (pushback.active) {
          if (!pushback.drive(tdt, fdm, ac.id)) { services.releaseTug(); controls.parkingBrake = true; taxiMsg = 'Pushback complete, set parking brake'; }
          return;
        }
        if (taxi.auto) {
          const thr = taxi.drive(tdt, fdm, ac.id, ac.kind === 'piston', ac.engines);
          if (thr !== null) controls.throttle = thr;
          // Arrived: set the parking brake and hand back.
          else { controls.throttle = 0; controls.parkingBrake = true; taxiMsg = taxi.guidance; }
          return;
        }
        if (!ap.engaged && !ap.athr) return;
        const thr = ap.update(tdt, fdm.get('position/h-agl-ft') - ac.startAglFt);
        if (thr !== null) {
          controls.throttle = thr;
          for (let e = 0; e < ac.engines; e++) fdm.set(`fcs/throttle-cmd-norm[${e}]`, thr);
        }
      }, simRate);
      // A diverged solution (seen once after a gate placement) would otherwise leave the sim broken.
      const agl = fdm.get('position/h-agl-ft');
      if (!Number.isFinite(agl) || agl > 2e5 || !Number.isFinite(fdm.get('velocities/vg-fps'))) {
        console.warn('FDM diverged, resetting', { agl, vg: fdm.get('velocities/vg-fps') });
        app.placeAt(place);
      }
      // Deviation for the displays even with the autopilot off.
      if (!ap.engaged && !ap.athr) ap.update(0, aglFt);
    }
    // VRP position from geocentric latitude and radius gives exact ECEF without a geodetic conversion.
    const latc = fdm.get('position/vrp-gc-latitude_deg') * Math.PI / 180;
    const lon = fdm.get('position/vrp-longitude_deg') * Math.PI / 180;
    const r = fdm.get('position/vrp-radius-ft') * FT;
    pos.x = r * Math.cos(latc) * Math.cos(lon); pos.y = r * Math.cos(latc) * Math.sin(lon); pos.z = r * Math.sin(latc);
    hpr.heading = fdm.get('attitude/psi-rad') - Math.PI / 2;
    hpr.pitch = fdm.get('attitude/theta-rad');
    hpr.roll = fdm.get('attitude/phi-rad');
    Cesium.Transforms.headingPitchRollToFixedFrame(pos, hpr, Cesium.Ellipsoid.WGS84, Cesium.Transforms.eastNorthUpToFixedFrame, frame);
    effects.update(paused ? 0 : dt, fdm, frame, ac, true);
    // The glTF origin sits at an offset from JSBSim's reference point (model frame: forward, left, up).
    const mo = ac.modelOffset;
    Cesium.Matrix4.multiplyByTranslation(frame, Cesium.Cartesian3.fromElements(mo[2], mo[0], mo[1], offset), model.modelMatrix);
    // Models without gear animations hide their gear once it is up.
    const gear = model.ready ? model.getNode('gear') : undefined;
    if (gear) gear.show = exterior.hasGearAnims || fdm.get('gear/gear-pos-norm') > 0.02;
    if (model.show) exterior.update(paused ? 0 : dt, model, fdm, controls, ac);
    const onGround = fdm.get('gear/unit[1]/WOW') > 0 || fdm.get('gear/unit[2]/WOW') > 0;
    acLights.update(dt, pos, {
      ias: fdm.get('velocities/vc-kts'), onGround,
      gearDown: fdm.get('gear/gear-pos-norm') > 0.9,
      enginesOn: ac.kind === 'piston' ? fdm.get('propulsion/engine[0]/engine-rpm') > 400 : fdm.get('propulsion/engine[0]/n1') > 15,
    });
    lights.setSpots(acLights.spots());
    traffic.update(paused ? 0 : dt * simRate, {
      id: 'player', lat: fdm.get('position/lat-geod-deg'), lon: fdm.get('position/long-gc-deg'),
      alt: fdm.get('position/h-sl-ft') * FT, onGround,
    }, scene.camera.positionWC, acLights.day);
    if ((slowTimer -= dt) <= 0) {
      slowTimer = 0.5;
      const apt = app.currentAirport();
      {
        // At a stand: the nose is on a stand mark.
        const L = layouts.get(apt), p = app.position(), d = ac.eye[0] * 0.75, r = p.heading * Math.PI / 180;
        const nl = p.lat + d * Math.cos(r) / 111320, no = p.lon + d * Math.sin(r) / (111320 * Math.cos(p.lat * Math.PI / 180));
        atStand = !!L?.stands.some((st) => distM(nl, no, st.lat, st.lon) < 15);
      }
      if (apt !== towerApt && performance.now() > towerRetry) {
        towerApt = apt;
        // A failed query (Overpass is often busy) is retried after 30 s.
        airportTowers(apt).then((t) => { if (towerApt === apt) { towers.setAirport(apt, t); buildings.setAvoid(t); } })
          .catch(() => { if (towerApt === apt) { towerApt = ''; towerRetry = performance.now() + 30000; } });
      }
      if (apt !== bridgeApt && performance.now() > bridgeRetry) {
        bridgeApt = apt;
        Promise.all([airportDecor(apt), airportLayout(apt)]).then(([d, L]) => {
          if (bridgeApt !== apt) return;
          // An empty answer is usually a failed (rate-limited) query: try again later.
          if (!d.terminals.length && !d.bridges.length) { bridgeApt = ''; bridgeRetry = performance.now() + 30000; return; }
          bridges.setAirport(apt, d, L?.stands ?? []);
        });
      }
      const cc = scene.camera.positionCartographic;
      buildings.update(cc, cc.height - groundM);
    }
    taxiLine.update(dt, taxi);
    pavement.update(dt, fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'), app.currentAirport());
    bridges.update(paused ? 0 : dt, scene.camera.positionCartographic, docks());
    {
      const gs = fdm.get('velocities/vg-fps');
      const parked = atStand && gs < 1 && fdm.get('gear/unit[1]/WOW') > 0 && !pushback.active && pushWaiting === 0;
      aiTugs.update(traffic.enabled ? [...traffic.ai.aircraft.values()].filter((a) => a.phase === 'pushback').map((a) => ({ id: a.id, lat: a.lat, lon: a.lon, heading: a.heading, scale: a.scale, ground: a.alt - GEAR_M * a.scale })) : []);
      services.update(paused ? 0 : dt, ac.id, fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'), (fdm.get('attitude/psi-deg') + 360) % 360, groundM, exterior.state.doors, exterior.state.cargo, parked);
    }
    cam.update(dt, pos, model.modelMatrix, fdm.get('attitude/psi-rad'), groundM);
    // Light cockpits (the C172's) stay loaded so the cabin is furnished from outside too.
    const inCockpit = cam.mode === 'cockpit' || ac.kind === 'piston';
    if (cockpit.visible !== inCockpit) cockpit.setVisible(inCockpit);
    // Airliner exteriors have opaque window glass and nothing useful to see from the seat, so the
    // flight deck replaces them once it has loaded. The C172 keeps its exterior for the wings.
    model.show = !(cam.mode === 'cockpit' && ac.kind === 'jet' && cockpit.model?.ready);
    cockpit.update(dt, model.modelMatrix, cockpitProp, flightData);
    frameTimes.push(dt * 1000);
    quality.frame(dt * 1000);
    if (frameTimes.length > 60) frameTimes.shift();
    hud.update(ac, fdm, controls, engines.label, place, frameTimes, paused, quality, `${traffic.status}   buildings ${buildings.count}`, weather.metar && weather.mode === 'live' ? weather.metar.raw : 'clear skies (weather off)', apSummary(), atcSummary(), simRate);
    const gp = fdm.get('gear/gear-pos-norm');
    const avg = (p: string) => { let t = 0; for (let e = 0; e < ac.engines; e++) t += fdm.get(`propulsion/engine[${e}]/${p}`); return t / ac.engines; };
    sound.update(dt, {
      kind: ac.kind, n1: ac.kind === 'jet' ? avg('n1') : 0, n2: ac.kind === 'jet' ? avg('n2') : 0,
      rpm: ac.kind === 'piston' ? fdm.get('propulsion/engine[0]/engine-rpm') : 0,
      kts: fdm.get('velocities/vc-kts'), gsKts: fdm.get('velocities/vg-fps') * 0.5925,
      onGround: [0, 1, 2].some((i) => fdm.get(`gear/unit[${i}]/WOW`) > 0), sinkFps: -fdm.get('velocities/h-dot-fps'),
      gearMoving: Math.abs(gp - gearPos) > 1e-4, reverse: controls.reverse, cockpit: cam.mode === 'cockpit', paused,
    });
    gearPos = gp;
    const dev = ap.dev;
    landingPath.update(ap.ils, dev?.alongM ?? 0, !!dev?.valid && dev.alongM < 0 && dev.distNm < 12 && Math.abs(dev.locDeg) < 15);
    stickEl.hidden = hudEl.hidden;
    // Sits just right of the flight data panel, whose width changes with its mode.
    if (!hudEl.hidden && (stickLayoutT -= dt) <= 0) { stickLayoutT = 0.5; stickEl.style.left = `${hudEl.offsetLeft + hudEl.offsetWidth + 8}px`; }
    stickDot.style.transform = `translate(${controls.aileron * 22}px, ${-controls.elevator * 22}px)`;
    rudderMark.style.transform = `translateX(${controls.rudder * 22}px)`;
    stickEl.classList.toggle('off', Math.abs(controls.elevator) + Math.abs(controls.aileron) > 0.02);
    topbar.frame(dt);
  });

  /** Parked aircraft with their doors open, for the jet bridges. */
  const docks = (): Dock[] => {
    const out: Dock[] = [];
    const door = DOORS[ac.id];
    if (door && exterior.state.doors && fdm.get('velocities/vg-fps') < 1 && fdm.get('gear/unit[1]/WOW') > 0) {
      const h = (fdm.get('attitude/psi-deg') + 360) % 360, r = h * Math.PI / 180, l = (h - 90) * Math.PI / 180;
      const lat = fdm.get('position/lat-geod-deg'), lon = fdm.get('position/long-gc-deg'), k = Math.cos(lat * Math.PI / 180);
      const n = door[0] * Math.cos(r) + door[1] * Math.cos(l), e = door[0] * Math.sin(r) + door[1] * Math.sin(l);
      out.push({ id: 'player', lat: lat + n / 111320, lon: lon + e / (111320 * k), heading: h, sill: door[2] });
    }
    // Parked AI, until shortly before their pushback.
    const ai = traffic.ai;
    for (const a of ai.aircraft.values()) {
      if (a.phase !== 'parked' || (a.departAt ?? Infinity) - ai.clock < 40) continue;
      const r = a.heading * Math.PI / 180, l = (a.heading - 90) * Math.PI / 180, k = Math.cos(a.lat * Math.PI / 180);
      const f = 14.5 * a.scale, w = 3.1 * a.scale;
      out.push({ id: a.id, lat: a.lat + (f * Math.cos(r) + w * Math.cos(l)) / 111320, lon: a.lon + (f * Math.sin(r) + w * Math.sin(l)) / (111320 * k), heading: a.heading, sill: 5.3 * Math.pow(a.scale, 0.7) });
    }
    return out;
  };
  const atcSummary = () => {
    const l = atc.lastLine;
    const opts = atc.options().filter((o) => o.id !== 'weather');
    const hint = opts.length ? `   [1] ${opts[0].label}` : '';
    return l ? `${l.from === 'atc' ? l.station + ': ' : ''}${l.text}${hint}` : hint.trim();
  };
  const apSummary = () => {
    if (taxi.plan) return `${taxi.auto ? 'AUTO TAXI  ' : 'TAXI  '}${taxi.guidance}`;
    if (pushWaiting > 0) return services.tugReady ? 'PUSHBACK  tug connected, brakes released shortly' : 'PUSHBACK  tug on its way, doors closing';
    if (pushback.active) return `PUSHBACK  ${Math.round(pushback.remaining)} m to go`;
    if (taxiMsg) return taxiMsg;
    const f = ap.fma;
    if (!f.ap && !f.athr) return ap.message;
    return [f.ap, f.athr && `${f.athr} ${ap.spd}`, f.lat && (f.lat === 'HDG' ? `HDG ${String(ap.hdg).padStart(3, '0')}` : f.lat),
      f.vert && (f.vert.startsWith('ALT') ? `${f.vert} ${ap.alt}` : f.vert === 'VS' ? `V/S ${ap.vs}` : f.vert),
      (f.latArmed || f.vertArmed) && `arm ${[f.latArmed, f.vertArmed].filter(Boolean).join('+')}`,
      ap.ils && ap.dev?.valid && `ILS ${ap.ils.ident} ${ap.dev.distNm.toFixed(1)}nm`].filter(Boolean).join('  ');
  };

  // FlightGear property names used by cockpit animations, mapped to this sim's state.
  const cockpitProp = (p: string): number | undefined => {
    // The C172 RPM gauge reads engine[2], the c172p's slot for its active engine.
    const eng = ac.engines === 1 ? '0' : /engine\[(\d)\]/.exec(p)?.[1] ?? '0';
    switch (p.replace(/\[\d\]/, '[n]')) {
      case 'fcs/fbw/yoke-elevator': case 'controls/flight/elevator': return controls.elevator;
      case 'fcs/fbw/yoke-aileron': case 'controls/flight/aileron': return controls.aileron;
      case 'fcs/fbw/pedals': case 'controls/flight/rudder': return controls.rudder;
      case 'controls/gear/nosegear-steering-cmd': return controls.rudder * 0.2;
      case 'controls/engines/engine[n]/throttle-lever': case 'controls/engines/engine[n]/throttle': return controls.reverse ? 0 : controls.throttle;
      case 'sim/multiplay/generic/float[n]': return p.endsWith('[76]') ? (controls.reverse ? controls.throttle : 0) : undefined;
      case 'controls/flight/flaps': return ac.flaps[controls.flapIndex].norm;
      case 'controls/flight/speedbrake-lever': case 'controls/flight/speedbrake': return controls.speedbrake;
      case 'controls/gear/brake-parking': return controls.parkingBrake ? 1 : 0;
      case 'controls/gear/gear-down': return controls.gearDown ? 1 : 0;
      case 'controls/flight/elevator-trim': return controls.trim;
      case 'engines/engine[n]/rpm': return fdm.get(`propulsion/engine[${eng}]/engine-rpm`);
      case 'instrumentation/airspeed-indicator/indicated-speed-kt': return fdm.get('velocities/vc-kts');
      case 'instrumentation/altimeter/indicated-altitude-ft': return fdm.get('position/h-sl-ft');
      case 'instrumentation/attitude-indicator/indicated-pitch-deg': case 'orientation/pitch-deg': return fdm.get('attitude/theta-deg');
      case 'instrumentation/attitude-indicator/indicated-roll-deg': case 'orientation/roll-deg': return fdm.get('attitude/phi-deg');
      case 'instrumentation/heading-indicator/indicated-heading-deg': case 'orientation/heading-deg': return fdm.get('attitude/psi-deg');
      case 'instrumentation/vertical-speed-indicator/indicated-speed-fpm': return fdm.get('velocities/h-dot-fps') * 60;
      case 'velocities/vertical-speed-fps': return fdm.get('velocities/h-dot-fps');
      case 'instrumentation/turn-indicator/indicated-turn-rate': return fdm.get('velocities/r-rad_sec') * 57.3 / 3;
      case 'instrumentation/slip-skid-ball/indicated-slip-skid': return -fdm.get('accelerations/Ny') * 3;
      // Boeing 737-800 flight deck (YV3399 model)
      case 'systems/hydraulic/elevator-manual': return controls.elevator;
      case 'systems/hydraulic/aileron-manual': return controls.aileron;
      case 'engines/engine[n]/reverser-pos-norm': return controls.reverse ? 1 : 0;
      case 'b737/controls/gear/lever': return controls.gearDown ? 0 : 1;
      case 'surface-positions/flap-pos-norm[n]': return fdm.get('fcs/flap-pos-norm');
      // Airbus A320 flight deck (legoboyvdlp model)
      case 'controls/cockpit/elevator-sidestick-capt': return controls.elevator;
      case 'controls/cockpit/aileron-sidestick-capt': return -controls.aileron; // this model's roll axis line points the other way
      case 'controls/cockpit/rudder-pedal': return controls.rudder;
      case 'controls/cockpit/throttle-lever[n]': return controls.reverse ? 0 : controls.throttle;
      case 'controls/cockpit/reverse-lever[n]': return controls.reverse ? 0.1 + controls.throttle * 0.9 : 0;
      case 'controls/cockpit/flaps-lever-rotate': return controls.flapIndex;
      case 'controls/cockpit/spoilers-lever-rotate': return controls.speedbrake;
      case 'controls/cockpit/gear-lever': return controls.gearDown ? 1 : 2;
      // Cessna 172P panel (c172p-team model)
      case 'sim/model/c172p/cockpit/yoke-elevator': return controls.elevator;
      case 'sim/model/c172p/cockpit/yoke-aileron': return controls.aileron;
      case 'sim/model/c172p/cockpit/yoke-aileron-abs': return Math.abs(controls.aileron);
      case 'sim/model/c172p/cockpit/pedals-rudder': return controls.rudder;
      case 'sim/model/c172p/cockpit/flaps-lever': return ac.flaps[controls.flapIndex].norm;
      case 'surface-positions/flap-pos-norm': return fdm.get('fcs/flap-pos-norm');
      case 'controls/engines/current-engine/throttle': return controls.throttle;
      case 'controls/engines/current-engine/mixture': return 1;
      case 'fdm/jsbsim/velocities/vias-kts': return fdm.get('velocities/vc-kts');
      case 'instrumentation/vertical-speed-indicator/indicated-speed-fpm-final': return fdm.get('velocities/h-dot-fps') * 60;
      case 'instrumentation/magnetic-compass/indicated-heading-deg-final': return fdm.get('attitude/psi-deg');
      case 'consumables/fuel/tank[n]/indicated-level-gal_us': return fdm.get(`propulsion/tank[${/tank\[(\d)\]/.exec(p)![1]}]/contents-lbs`) / 6;
      case 'engines/active-engine/indicated-oil-final-temperature-degf': return fdm.get('propulsion/engine[0]/engine-rpm') > 400 ? 185 : 70;
      case 'engines/active-engine/indicated-oil-pressure-psi': return fdm.get('propulsion/engine[0]/engine-rpm') > 400 ? 60 : 0;
      case 'systems/vacuum/suction-inhg': return fdm.get('propulsion/engine[0]/engine-rpm') > 400 ? 5 : 0;
      case 'environment/temperature-degc': return (fdm.get('atmosphere/T-R') - 491.67) / 1.8;
      case 'sim/model/c172p/local-time-seconds': { const d = new Date(); return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds(); }
      case 'controls/gear/brake-left': case 'controls/gear/brake-right': return 0;
    }
    return undefined;
  };

  // Data for the glass displays, gathered when they redraw.
  let airports: AirportInfo[] = [];
  airportIndex().then((a) => (airports = a.filter((x) => x.longestFt >= 5000)));
  const flightData = (): FlightData => {
    const g = (p: string) => fdm.get(p);
    const lat = g('position/lat-geod-deg'), lon = g('position/long-gc-deg'), altFt = g('position/h-sl-ft');
    const brgDist = (la: number, lo: number) => {
      const x = (lo - lon) * Math.cos(lat * Math.PI / 180), y = la - lat;
      return [(Math.atan2(x, y) * 180 / Math.PI + 360) % 360, Math.hypot(x, y) * 60] as const;
    };
    const range = 40;
    const traffic = app.traffic().filter((t) => t.opacity > 0.5).map((t) => {
      const [brg, distNm] = brgDist(t.lat, t.lon);
      return { brg, distNm, relAltFt: t.alt / FT - altFt, vs: 0 };
    }).filter((t) => t.distNm < range * 1.1);
    const aps = airports.map((a) => { const [brg, distNm] = brgDist(a.lat, a.lon); return { brg, distNm, id: a.icao }; })
      .filter((a) => a.distNm < range).sort((a, b) => a.distNm - b.distNm).slice(0, 12);
    const n = ac.engines;
    const vel = Math.hypot(g('velocities/v-north-fps'), g('velocities/v-east-fps'));
    return {
      ias: g('velocities/vc-kts'), mach: g('velocities/mach'), gs: g('velocities/vg-fps') * 0.5925, tas: g('velocities/vtrue-kts'),
      alt: altFt, vs: g('velocities/h-dot-fps') * 60, pitch: g('attitude/theta-deg'), roll: g('attitude/phi-deg'),
      heading: (g('attitude/psi-deg') + 360) % 360,
      track: vel > 5 ? (Math.atan2(g('velocities/v-east-fps'), g('velocities/v-north-fps')) * 180 / Math.PI + 360) % 360 : (g('attitude/psi-deg') + 360) % 360,
      slip: -g('accelerations/Ny'), agl: g('position/h-agl-ft') - ac.startAglFt, onGround: g('gear/unit[1]/WOW') > 0,
      n1: Array.from({ length: n }, (_, e) => g(`propulsion/engine[${e}]/n1`) || 0),
      egt: Array.from({ length: n }, (_, e) => ac.kind === 'piston' ? (g(`propulsion/engine[${e}]/egt-degF`) - 32) / 1.8 : 400 + (g(`propulsion/engine[${e}]/n1`) || 0) * 5.5),
      ff: Array.from({ length: n }, (_, e) => g(`propulsion/engine[${e}]/fuel-flow-rate-pps`) || 0),
      rpm: g('propulsion/engine[0]/engine-rpm') || 0, piston: ac.kind === 'piston',
      flapLabel: ac.flaps[controls.flapIndex].label, flapNorm: g('fcs/flap-pos-norm'), flapCmd: ac.flaps[controls.flapIndex].norm,
      gearPos: g('gear/gear-pos-norm'), speedbrake: controls.speedbrake, throttle: controls.throttle,
      parkingBrake: controls.parkingBrake, reverse: controls.reverse, trim: controls.trim,
      fuelKg: g('propulsion/total-fuel-lbs') * 0.4536, vref: ac.vref, vr: ac.vr,
      stallWarn: g('velocities/vc-kts') < ac.vref * 0.8 && g('position/h-agl-ft') > 50 && g('aero/alpha-deg') > 12,
      traffic, airports: aps, ndRangeNm: range,
      fma: ap.fma, sel: { spd: ap.spd, hdg: ap.hdg, alt: ap.alt },
      ils: ap.ils && ap.dev?.valid ? { ident: `${ap.ils.airport} ${ap.ils.ident}`, course: ap.ils.course, distNm: ap.dev.distNm,
        loc: -locDots(ap.dev), gs: ap.dev.gsValid ? -gsDots(ap.dev) : null } : null,
    };
  };

  Object.assign(window, { viewer, fdm, controls, cam, Cesium, lights, traffic, buildings, app, bridges });
  // Live getters (Object.assign would copy the values once).
  Object.defineProperties(window, { model: { get: () => model, configurable: true }, cockpit: { get: () => cockpit, configurable: true }, exterior: { get: () => exterior, configurable: true }, weather: { get: () => weather, configurable: true }, engines: { get: () => engines, configurable: true }, ap: { get: () => ap, configurable: true }, ilsTuner: { get: () => ilsTuner, configurable: true } });
  return app;
}
