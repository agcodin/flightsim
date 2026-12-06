# FlightSim

A browser flight sim. JSBSim runs the physics (compiled to WebAssembly, stepped at 120 Hz) and CesiumJS draws
the globe with Esri imagery and terrain. The first aircraft is a Boeing 777-300ER starting on KEWR runway 22R.

## Run

```bash
npm install
npm run dev        # http://localhost:5190
```

Press H in the sim for the controls.

## What's in it

- **Physics:** JSBSim's 777-300ER model, running at a fixed 120 Hz.
- **Lighting:** airport lights, taxiway signs and street lights built from OpenStreetMap. The ground-lighting pass also takes the aircraft's landing and taxi beams.
- **3D buildings:** extruded from OpenStreetMap footprints in tiles around the camera, with one draw call per tile.
- **Live traffic:** ADS-B from adsb.lol (adsb.fi as a fallback). Positions are dead-reckoned between reports and blended so they never jump. Altitudes are corrected with the METAR altimeter.
- **AI traffic:** arrivals and departures at the start airport. They use the player's runway direction and split parallels (EWR lands 22L and departs 22R). They also keep spacing with live, AI and player aircraft, hold short or go around when a runway is occupied, and fade out after vacating.
- **Performance:** quality presets (Q) plus dynamic resolution that holds about 60 fps. Overpass responses are cached in the browser for 30 days (buildings for 90).

The ADS-B and weather APIs don't send CORS headers, so `vite.config.ts` proxies them under `/api/*`. A production deploy needs the same proxy.

Open the app with `?profile` to record a 20-second JS profile into `window.__prof` (dev server only).

## Layout

- `src/main.ts` sets up the viewer, the aircraft and the frame loop.
- `src/fdm.ts` loads JSBSim and steps it at a fixed rate, separate from the frame rate.
- `src/controls.ts` handles keyboard and gamepad input. `src/camera.ts` has the chase and cockpit cameras. `src/hud.ts` draws the HUD.
- `src/airports.ts` finds runway start positions in `public/data/runways.json`.
- `src/buildings.ts` builds the OSM buildings. `src/osm.ts` is the cached Overpass client.
- `src/traffic/` holds the traffic code. `live.ts` handles ADS-B, `ai.ts` the AI arrivals and departures, and `renderer.ts` draws the models, lights and labels.
- `src/quality.ts` has the quality presets and dynamic resolution. `src/aircraftLights.ts` has the 777's exterior lights and beams.
- `src/lighting/airportLights.js` holds the airport lights, taxiway signs and street lights, ported from GeoFS Plus.
- `public/fdm/` holds the JSBSim aircraft and engine files. `public/models/777-300ER/` holds the glTF model.
- `wasm/` has the JSBSim wrapper and its build script. `tools/` has the converters and a headless test flight.

## Rebuilding generated files

```bash
# JSBSim library (once): emcmake cmake + emmake make libJSBSim in vendor/jsbsim/build-wasm
npm run wasm       # relink the wrapper -> src/wasm/jsbsim.mjs + public/wasm/jsbsim.wasm
npm run fdm        # regenerate the 777-300ER JSBSim model from the 787-8
npm run testflight # scripted takeoff and climb in Node, for tuning the flight model
.venv/bin/python tools/ac2gltf.py <777-300.ac> <texture dir> public/models/777-300ER
blender -b -P tools/decimate.py -- public/models/777-300ER/model.gltf public/models/traffic/airliner.glb 6000
.venv/bin/python tools/make_runways.py <runways.csv> <airports.csv> public/data/runways.json
```

## Credits and licences

- The 777-300ER 3D model and livery come from the FlightGear Boeing 777 by franck-vmd
  (github.com/franck-vmd/Boeing-777-Flightgear) under GPL-2.0. Any public release of this project has to be GPL-2.0 compatible.
- JSBSim is LGPL-2.1. The 777 flight model is adapted from JSBSim's 787-8.
- The runway data comes from OurAirports, which is public domain. Airport layouts are © OpenStreetMap contributors (ODbL).
- Imagery and terrain are © Esri, Maxar and Earthstar Geographics, free for non-commercial use with attribution.
