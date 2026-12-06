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

const START = { airport: 'KEWR', runway: '22R' };
const FT = 0.3048;

async function main() {
  maybeProfile();
  const loading = document.getElementById('loading')!;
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

  const fdm = new FDM();
  const [, start] = await Promise.all([fdm.init('777-300ER'), runwayStart(START.airport, START.runway)]);

  // Terrain height at the start point, at full detail, before the aircraft is placed.
  const terrainAt = async (lat: number, lon: number) => {
    const [c] = await Cesium.sampleTerrainMostDetailed(scene.terrainProvider, [Cesium.Cartographic.fromDegrees(lon, lat)]);
    return c.height ?? 0;
  };
  let groundM = await terrainAt(start.lat, start.lon);
  fdm.placeOnGround(start.lat, start.lon, start.heading, groundM);

  const model = await Cesium.Model.fromGltfAsync({ url: '/models/777-300ER/model.gltf', scene, backFaceCulling: false });
  scene.primitives.add(model);
  const acLights = new AircraftLights(scene, model, viewer.clock);

  const controls = new Controls();
  const cam = new ChaseCamera(scene);
  const hud = new Hud(document.getElementById('hud')!);
  const help = document.getElementById('help')!;
  help.textContent = HELP;
  let paused = false;
  controls.onAction = (a) => {
    if (a === 'c') cam.cycle();
    else if (a === 'p') paused = !paused;
    else if (a === 'q') quality.cycle();
    else if (a === 'o') buildings.enabled = !buildings.enabled;
    else if (a === 'i') traffic.enabled = !traffic.enabled;
    else if (a === 'k') traffic.renderer.showLabels = !traffic.renderer.showLabels;
    else if (a === 'h') help.hidden = !help.hidden;
    else if (a === 'l') { const order = ['auto', 'on', 'off'] as const; lights.settings.lights = order[(order.indexOf(lights.settings.lights) + 1) % 3]; lights.refresh(); }
    else if (a === 't') viewer.clock.currentTime = Cesium.JulianDate.addHours(viewer.clock.currentTime, 1, new Cesium.JulianDate());
    else if (a === 'reset') {
      fdm.placeOnGround(start.lat, start.lon, start.heading, groundM);
      Object.assign(controls, { throttle: 0, trim: 0, parkingBrake: true, gearDown: true, reverse: false, speedbrake: 0 });
    }
  };

  // Runway, taxiway, approach and street lights plus taxiway signs from OpenStreetMap around the aircraft.
  const lights = startAirportLights({
    viewer, Cesium,
    getLLA: () => [fdm.get('position/lat-geod-deg'), fdm.get('position/long-gc-deg'), fdm.get('position/h-sl-ft') * FT],
    getGroundElevation: () => groundM,
  });


  const buildings = new Buildings(scene);
  const traffic = new TrafficManager(scene, START.airport);
  runwayEnds(START.airport).then((ends) => traffic.setRunways(ends, START.runway));
  let slowTimer = 0;

  // Aircraft pose, reused every frame.
  const pos = new Cesium.Cartesian3();
  const hpr = new Cesium.HeadingPitchRoll();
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
    Cesium.Transforms.headingPitchRollToFixedFrame(pos, hpr, Cesium.Ellipsoid.WGS84, Cesium.Transforms.eastNorthUpToFixedFrame, model.modelMatrix);
    const gear = model.ready ? model.getNode('gear') : undefined;
    if (gear) gear.show = fdm.get('gear/gear-pos-norm') > 0.02;
    acLights.update(dt, pos, {
      ias: fdm.get('velocities/vc-kts'), onGround: fdm.get('gear/unit[1]/WOW') > 0 || fdm.get('gear/unit[2]/WOW') > 0,
      gearDown: fdm.get('gear/gear-pos-norm') > 0.9, enginesOn: fdm.get('propulsion/engine[0]/n1') > 15,
    });
    lights.setSpots(acLights.spots());
    traffic.update(paused ? 0 : dt, {
      id: 'player', lat: fdm.get('position/lat-geod-deg'), lon: fdm.get('position/long-gc-deg'),
      alt: fdm.get('position/h-sl-ft') * FT, onGround: fdm.get('gear/unit[1]/WOW') > 0,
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
    hud.update(fdm, controls, start, frameTimes, paused, quality, `${traffic.status}   buildings ${buildings.count}`);
  });

  loading.remove();
  Object.assign(window, { viewer, fdm, controls, model, Cesium, lights, traffic, buildings });
}

main().catch((e) => {
  console.error(e);
  document.getElementById('loading')!.textContent = 'Failed to start: ' + e.message;
});
