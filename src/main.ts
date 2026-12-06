import * as Cesium from 'cesium';
import { FDM } from './fdm';
import { Controls, HELP } from './controls';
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
import { loadSession, saveSession } from './session';

const FT = 0.3048;

async function main() {
  maybeProfile();
  const loading = document.getElementById('loading')!;
  const session = loadSession();
  const viewer = new Cesium.Viewer('globe', {
    baseLayer: Cesium.ImageryLayer.fromProviderAsync(
      Cesium.ArcGisMapServerImageryProvider.fromUrl(
        'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer', { enablePickFeatures: false })),
    terrainProvider: await Cesium.ArcGISTiledElevationTerrainProvider.fromUrl(
      'https://elevation3d.arcgis.com/arcgis/rest/services/WorldElevation3D/Terrain3D/ImageServer'),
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
  (viewer.cesiumWidget.creditContainer as HTMLElement).style.display = 'block';
  if (session.hourOffset) viewer.clock.currentTime = Cesium.JulianDate.addHours(viewer.clock.currentTime, session.hourOffset, new Cesium.JulianDate());

  const terrainAt = async (lat: number, lon: number) => {
    const [c] = await Cesium.sampleTerrainMostDetailed(scene.terrainProvider, [Cesium.Cartographic.fromDegrees(lon, lat)]);
    return c.height ?? 0;
  };

  let ac: AircraftDef = aircraftById(session.aircraft);
  const fdm = new FDM();
  const rs = await runwayStart(session.airport, session.runway).catch(() => runwayStart('KEWR', '22R'));
  let place: Placement = { kind: 'runway', airport: rs.airport, label: rs.runway, lat: rs.lat, lon: rs.lon, heading: rs.heading };
  await fdm.load(ac);
  let groundM = await terrainAt(place.lat, place.lon);
  fdm.placeOnGround(place.lat, place.lon, place.heading, groundM);

  const loadModel = (a: AircraftDef) => Cesium.Model.fromGltfAsync({ url: `/models/${a.id}/model.gltf`, scene, backFaceCulling: false });
  let model = scene.primitives.add(await loadModel(ac)) as Cesium.Model;
  const acLights = new AircraftLights(scene, model, viewer.clock, ac);

  const controls = new Controls(ac);
  const cam = new ChaseCamera(scene);
  cam.setAircraft(ac.eye, ac.chaseRange);
  const hud = new Hud(document.getElementById('hud')!);
  const help = document.getElementById('help')!;
  help.textContent = HELP;
  let paused = false;

  // Runway, taxiway, approach and street lights plus taxiway signs from OpenStreetMap around the aircraft.
  const lights = startAirportLights({
    viewer, Cesium,
    getLLA: () => [fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'), fdm.get('position/h-sl-ft') * FT],
    getGroundElevation: () => groundM,
  });
  if (session.lights) { lights.settings.lights = session.lights; lights.refresh(); }

  const buildings = new Buildings(scene);
  buildings.enabled = session.buildings ?? true;
  const traffic = new TrafficManager(scene, place.airport);
  traffic.enabled = session.traffic ?? true;
  const setTrafficAirport = (icao: string, runway?: string) =>
    runwayEnds(icao).then((ends) => traffic.setAirport(icao, ends, runway ?? longest(ends), { lat: place.lat, lon: place.lon }));
  const longest = (ends: { ident: string; lengthM: number }[]) => [...ends].sort((a, b) => b.lengthM - a.lengthM)[0]?.ident ?? '';
  setTrafficAirport(place.airport, place.kind === 'runway' ? place.label : undefined);

  const persist = () => saveSession({
    aircraft: ac.id, airport: place.airport, runway: place.kind === 'runway' ? place.label : '',
    lights: lights.settings.lights, buildings: buildings.enabled, traffic: traffic.enabled, hourOffset: session.hourOffset,
  });

  const app: App = {
    viewer, aircraftList: AIRCRAFT,
    get aircraft() { return ac; },
    get placement() { return place; },
    get paused() { return paused; },
    setPaused(p) { paused = p; },
    position: () => ({ lat: fdm.get('position/lat-geod-deg'), lon: fdm.get('position/long-gc-deg'), heading: (fdm.get('attitude/psi-deg') + 360) % 360, altFt: fdm.get('position/h-sl-ft'), kts: fdm.get('velocities/vc-kts') }),
    traffic: () => traffic.list(),
    async setAircraft(id) {
      const next = aircraftById(id);
      if (next.id === ac.id) return;
      paused = true;
      const m = await loadModel(next);
      await fdm.load(next);
      scene.primitives.remove(model);
      model = scene.primitives.add(m) as Cesium.Model;
      ac = next;
      acLights.setAircraft(model, ac);
      controls.setAircraft(ac);
      cam.setAircraft(ac.eye, ac.chaseRange);
      await app.placeAt(place);
      paused = false;
      persist();
    },
    async placeAt(p) {
      place = p;
      if (p.kind === 'air') {
        groundM = await terrainAt(p.lat, p.lon).catch(() => groundM);
        fdm.placeInAir(p.lat, p.lon, p.heading, Math.max(p.altFt ?? 3000, groundM / FT + 1000), p.kts ?? ac.vref + 60, groundM);
        controls.setAircraft(ac);
        Object.assign(controls, { gearDown: false, parkingBrake: false, throttle: ac.kind === 'piston' ? 0.75 : 0.6, flapIndex: 0 });
      } else {
        groundM = await terrainAt(p.lat, p.lon);
        fdm.placeOnGround(p.lat, p.lon, p.heading, groundM);
        controls.setAircraft(ac);
        if (p.kind === 'gate') controls.flapIndex = 0;
      }
      setTrafficAirport(p.airport, p.kind === 'runway' ? p.label : undefined);
      persist();
    },
    settings: {
      get quality() { return quality.quality; }, set quality(v) { quality.set(v); },
      get lights() { return lights.settings.lights; }, set lights(v) { lights.settings.lights = v; lights.refresh(); persist(); },
      get buildings() { return buildings.enabled; }, set buildings(v) { buildings.enabled = v; persist(); },
      get traffic() { return traffic.enabled; }, set traffic(v) { traffic.enabled = v; persist(); },
      get labels() { return traffic.renderer.showLabels; }, set labels(v) { traffic.renderer.showLabels = v; },
      get hour() { return session.hourOffset ?? 0; },
      set hour(v) {
        const d = v - (session.hourOffset ?? 0); session.hourOffset = v;
        viewer.clock.currentTime = Cesium.JulianDate.addHours(viewer.clock.currentTime, d, new Cesium.JulianDate()); persist();
      },
      get camera() { return cam.mode; }, set camera(v) { cam.mode = v; },
      get hud() { return !hudEl.hidden; }, set hud(v) { hudEl.hidden = !v; },
    },
  };
  const hudEl = document.getElementById('hud')!;
  const topbar = new TopBar(app);

  controls.onAction = (a) => {
    if (a === 'c') cam.cycle();
    else if (a === 'p') paused = !paused;
    else if (a === 'q') quality.cycle();
    else if (a === 'o') app.settings.buildings = !buildings.enabled;
    else if (a === 'i') app.settings.traffic = !traffic.enabled;
    else if (a === 'k') traffic.renderer.showLabels = !traffic.renderer.showLabels;
    else if (a === 'h') help.hidden = !help.hidden;
    else if (a === 'm') topbar.toggle('map');
    else if (a === 'l') { const order = ['auto', 'on', 'off'] as const; app.settings.lights = order[(order.indexOf(lights.settings.lights) + 1) % 3]; }
    else if (a === 't') app.settings.hour = (app.settings.hour + 1) % 24;
    else if (a === 'Escape') topbar.closeAll();
    else if (a === 'reset') app.placeAt(place);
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
    if (!paused) {
      controls.update(dt, fdm);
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
      fdm.advance(dt);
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
    // The glTF origin sits at an offset from JSBSim's reference point (model frame: forward, left, up).
    const mo = ac.modelOffset;
    Cesium.Matrix4.multiplyByTranslation(frame, Cesium.Cartesian3.fromElements(mo[2], mo[0], mo[1], offset), model.modelMatrix);
    const gear = model.ready ? model.getNode('gear') : undefined;
    if (gear) gear.show = fdm.get('gear/gear-pos-norm') > 0.02;
    const onGround = fdm.get('gear/unit[1]/WOW') > 0 || fdm.get('gear/unit[2]/WOW') > 0;
    acLights.update(dt, pos, {
      ias: fdm.get('velocities/vc-kts'), onGround,
      gearDown: fdm.get('gear/gear-pos-norm') > 0.9,
      enginesOn: ac.kind === 'piston' ? fdm.get('propulsion/engine[0]/engine-rpm') > 400 : fdm.get('propulsion/engine[0]/n1') > 15,
    });
    lights.setSpots(acLights.spots());
    traffic.update(paused ? 0 : dt, {
      id: 'player', lat: fdm.get('position/lat-geod-deg'), lon: fdm.get('position/long-gc-deg'),
      alt: fdm.get('position/h-sl-ft') * FT, onGround,
    }, scene.camera.positionWC, acLights.day);
    if ((slowTimer -= dt) <= 0) {
      slowTimer = 0.5;
      const cc = scene.camera.positionCartographic;
      buildings.update(cc, cc.height - groundM);
    }
    cam.update(dt, pos, model.modelMatrix, fdm.get('attitude/psi-rad'), groundM);
    frameTimes.push(dt * 1000);
    quality.frame(dt * 1000);
    if (frameTimes.length > 60) frameTimes.shift();
    hud.update(ac, fdm, controls, place, frameTimes, paused, quality, `${traffic.status}   buildings ${buildings.count}`);
    topbar.frame(dt);
  });

  loading.remove();
  Object.assign(window, { viewer, fdm, controls, get model() { return model; }, Cesium, lights, traffic, buildings, app });
}

main().catch((e) => {
  console.error(e);
  document.getElementById('loading')!.textContent = 'Failed to start: ' + e.message;
});
