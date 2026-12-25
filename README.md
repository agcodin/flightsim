# FlightSim

A flight simulator that runs in the browser. [Fly it here](https://agcodin.github.io/flightsim/) on a computer with a keyboard, with nothing to install.

[![A Boeing 737-800 crossing the shoreline on an automatic approach to runway 28R at San Francisco](docs/autoland.jpg)](https://agcodin.github.io/flightsim/)

JSBSim, an open source flight dynamics model written in C++, is compiled to WebAssembly and stepped at 120 Hz. CesiumJS
draws the globe from open imagery and terrain, with no key or account. You can fly a Boeing 777-300ER, a 737-800, an A320 or a Cessna 172P from any
runway, gate or air start, with a 3D cockpit for each of them. The start screen also has an automatic landing to watch.

![The 737-800 flight deck on the same approach, with the flight and navigation displays drawn by the simulator](docs/cockpit.jpg)

*Imagery and terrain from USGS The National Map. Any distant ground the USGS doesn't cover is EOxCloudless https://cloudless.eox.at by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2024), CC BY-NC-SA 4.0. Airports and buildings © OpenStreetMap contributors and Overture Maps.*

## The hard parts

- The physics runs in fixed 1/120 s steps whatever the frame rate, and the autopilot runs at least every fourth step, so a slow computer flies the same aircraft as a fast one. The C++ side is a small wrapper in `wasm/jsbsim_wrapper.cpp`.
- The autopilot captures the localizer and glideslope, flares, lands and brakes on the centreline. The same TypeScript controller runs in Node against the same WebAssembly file, so `npm test` flies 15 takeoffs and automatic landings without a browser. GitHub Actions runs them before every deploy.
- The open terrain data was not made for landing on. It includes the sea floor, runways drop into the road tunnels under them, and outside the US and parts of Europe it is radar data that puts bumps of several metres on a runway. `src/terrain.ts` measures each runway's profile, smooths it or replaces it with the published elevations, and blends the ground around it to match.
- The open imagery is too coarse for runway markings, so the runways, taxiways and aprons are painted onto the ground at run time by `src/pavement.ts`. The runways come from the same table the autopilot lands on, so the paint and the ILS agree.
- The ground under the wheels is sampled from the most detailed terrain tile twice a second. The height Cesium has on screen can be hundreds of metres off while tiles load, and an aircraft standing on it would jump.
- Each tile of buildings becomes one mesh and one draw call, with the windows drawn in the shader. A tile can hold thousands of buildings.
- AI traffic and the taxi planner find their routes with A* on a graph built from OpenStreetMap's taxiways.
- The cockpits are FlightGear models. A converter in `tools/` reads their XML animations and turns them into glTF nodes that the simulator moves.

## Run

```bash
npm install
npm run dev        # http://localhost:5190
npm test           # headless flight tests, no network needed
npm run build      # static site in dist/, works from any path
```

Press H in the sim for the controls.

## What's in it

- **Physics:** JSBSim models for all four aircraft, running at a fixed 120 Hz.
- **Cockpits:** each aircraft has its FlightGear flight deck. The yoke or sidestick, pedals, throttles, flap, speedbrake and gear levers move with the controls. The airliners' PFD, ND, EICAS and lower displays are drawn live by the sim (`src/cockpit/displays.ts`), and the C172's steam gauges are driven from the FDM.
- **UI:** a top bar with aircraft select, location search (ICAO, IATA, name or city) with runway, gate and air starts, a Leaflet nav map showing traffic and airports, and settings. The session is saved in localStorage.
- **Lighting:** airport lights, taxiway signs and street lights built from OpenStreetMap. The ground-lighting pass also takes the aircraft's landing and taxi beams.
- **Imagery:** in the US the ground is aerial photography from the USGS National Map at about 2 m a pixel. Everywhere else it is EOX's Sentinel-2 mosaic at about 10 m a pixel, so ground outside the US looks blurred below a few thousand feet. The painted runways stay sharp everywhere. Runways shorter than 4,000 ft are left unpainted, because the runway table doesn't say which ones are grass.
- **3D buildings:** footprints are built into one mesh per tile, with gabled roofs on houses. The shader draws windows, which light up at night. Around the airports in `tools/overture_regions.json` the buildings come from prebuilt Overture Maps tiles. Overture merges OSM with Microsoft's and Google's machine-learning footprints and carries a real height for most buildings (measured, mapped or estimated). Towers split into parts keep their setbacks. Footprints with no height, floor count or type take the average building height of their ~90 m cell from the EU's GHSL built-height grid, so suburbs come out low and city centres tall. Everywhere else the buildings come live from OSM, and buildings with no height get one from their floor count or their type.
- **Live traffic:** ADS-B from adsb.lol (adsb.fi as a fallback). Positions are dead-reckoned between reports and blended so they never jump. Altitudes are corrected with the METAR altimeter.
- **AI traffic:** parked aircraft at OSM stands, pushback, taxi along the OSM taxiway graph, takeoff, arrivals that exit and taxi to a free gate. Traffic is drawn with a 777, 737, A320 or GA model picked by type, painted in the livery of the airline in its callsign (about 60 airlines in `src/traffic/livery.ts`, with a house livery for the rest). Cabin windows glow at night.
- **Autopilot and ILS:** every runway in the database has an ILS. The autopilot flies heading, altitude, vertical speed, LOC and G/S, with autothrottle and autoland through flare and rollout. Each airframe has its own flare gains in `src/aircraft.ts`, tuned with `tools/aptest.ts`, which prints the landing report. In those tests all four touch down at under 250 fpm in calm air and in light turbulence, and so do the three jets in a 15 kt wind 30° off the runway. The C172 drifts too far off the centreline in that wind. The A320's full-flap lift in `public/fdm/aircraft/A320/A320.xml` was raised by about 0.4 (see the comment there), so it flies the approach at about 2.5° nose up as the real aircraft does, instead of 7°.
- **ATC:** ground, tower, departure and approach controllers speak their clearances (Web Speech). They pick the runway from the METAR wind, issue taxi routes, give vectors to the ILS, clear you to land and send you to a gate. Open the panel with the backtick key and answer with 1 to 6.
- **Airport diagram:** press J for a diagram of the airport you are at, drawn from OSM, with taxiway names, hold lines, terminals and stands. Click a gate or a runway end and a route is drawn on the map and on the ground. Press U to let the aircraft taxi itself along it.
- **Ground services:** terminals come from OSM, jet bridges swing out to dock with parked aircraft, and a tug, fuel truck, belt loader and baggage carts drive up at the gate. AI aircraft get a tug when they push back. Control towers mapped in OSM are drawn at their real height.
- **Sound:** engine, wind, gear rumble, touchdown and gear motor sounds are made in Web Audio from filtered noise and oscillators, with no recorded samples. Jets follow N1 for the roar and N2 for the whine, so an engine start spools up audibly. The C172 buzz follows RPM. The cockpit view muffles the engines. Volume is in Settings, and S mutes.
- **Callouts and warnings:** the jets call out the radio altitude on final (2500, 1000, 500, 100, 50, 40, 30, 20, 10, and "retard" on the A320 if the thrust is still up at 20 ft). They also warn "sink rate", "pull up", "too low, gear" and "bank angle", with a stick shaker near the stall and an overspeed clacker above Vmo. The C172 has a stall horn. Words use Web Speech, tones are synthesized, and both follow the volume setting. The logic is in `src/callouts.ts`.
- **Turbulence:** with live weather, JSBSim's MIL-F-8785C turbulence runs at a strength set from the METAR wind, gusts and thunderstorms. It switches off below 50 kt, where the model's gusts grow without limit, and Settings can turn it off. Every reposition switches it off first, because JSBSim's reset runs the turbulence filter with a zero time step, which fills the whole model with NaN. `TURB=<1-4> npx tsx tools/aptest.ts ...` tests an autoland in it.
- **Effects:** tyre smoke puffs from the main wheels at touchdown, and the jets leave contrails above about 26,000 ft when the air is colder than -40 °C. Emitters sit at the gear and engine positions JSBSim reports (`src/effects.ts`).
- **Landing report:** about a second after touchdown the flight data line shows the sink rate, peak g and speed at touchdown, with a rating from Butter to Very hard.
- **Pushback:** while parked, a strip at the bottom of the screen has buttons to open or close the doors and to push back with the tail left or right (Y and Shift+Y). You can also ask ATC for pushback.
- **Models made in Blender:** the gate vehicles, jet bridges and control tower are built by `tools/blender/gse_models.py`, and the 737, A320 and widebody traffic airliners by `tools/blender/airliner.py`, all from scratch with no third-party licence. Each traffic airliner is one mesh, so it costs one draw call. Its body, belly, cheatlines, tail and engines carry marker vertex colours that a shader swaps for the airline's colours.
- **Keyboard stick:** by default the arrow keys move the stick and it stays where you leave it, as in GeoFS. Enter or Num 5 centres it. A small box beside the flight data shows the stick and rudder position. Settings can switch back to a stick that springs to neutral. The stick rests centred while the autopilot flies, so it doesn't jump when the AP disconnects.
- **Sim rate:** the ' key speeds the sim up to 2x, 4x or 8x and the ; key slows it back down, as MSFS does. The physics runs more fixed steps per frame, and the rate drops back to 1x whenever you reposition.
- **Landing path:** with an ILS tuned, magenta boxes hang down the 3° glidepath every half mile out to 8 nm, following the MSFS landing path assist. They use the same aim point as the autopilot, and boxes you have flown through disappear. Settings can turn them off.
- **Landing challenges:** the Challenges button lists short finals at San Francisco, St. Maarten, Gibraltar, Newark, Innsbruck, Aspen and London City, each with a set aircraft and wind. The aircraft starts on the glidepath with gear and landing flaps down, trimmed, and you have control. The touchdown is scored out of 1000 for sink rate, touchdown point, centreline and speed, and the best score per challenge is kept in the browser (`src/challenges.ts`).
- **Controls:** every key can be changed in the Controls panel. Click a key, press the new one, and it is saved in the browser. The flight data box has compact, full and off modes in Settings.
- **Performance:** quality presets (Q) plus dynamic resolution that aims for 60 fps. Overpass responses are cached in the browser for 30 days (buildings for 90).

## The hosted version

`.github/workflows/pages.yml` typechecks, tests and builds the project, then publishes `dist/` to GitHub Pages. Two things differ from a local run.

- The ADS-B and weather APIs don't send CORS headers, so the dev server proxies them under `/api/*` (see `vite.config.ts`). GitHub Pages can't do that, so the hosted version has AI traffic and clear weather, without live flights or METARs. To host it with live data, run the same proxy somewhere and build with `VITE_API_BASE` set to its address.
- `public/data/demo/` holds the buildings and OpenStreetMap data around Newark and San Francisco, made by `tools/demo_data.ts`. Everywhere else the hosted version asks the public Overpass servers, which are often slow or busy, so buildings and gates can take a while to appear.

Open the app with `?profile` to record a 20-second JS profile into `window.__prof` (dev server only).

## Layout

- `src/boot.ts` runs the start screen in `index.html` and loads the simulator behind it.
- `src/main.ts` sets up the viewer, the aircraft and the frame loop, and maps FlightGear cockpit properties to sim state.
- `src/aircraft.ts` lists the aircraft (files, eye point, lights, flap detents). `src/fdm.ts` loads JSBSim and steps it at a fixed rate.
- `src/controls.ts` handles keyboard and gamepad input. `src/camera.ts` has the chase and cockpit cameras. `src/hud.ts` draws the HUD.
- `src/cockpit/` has the 3D cockpit loader and animator (`cockpit.ts`) and the glass display drawing (`displays.ts`).
- `src/ui/` has the top bar and panels (`topbar.ts`) and the nav map (`map.ts`). `src/session.ts` saves the session.
- `src/airports.ts` finds runway start positions in `public/data/runways.json`. `src/airportData.ts` builds the OSM taxiway graph and stands.
- `src/terrain.ts` decodes the ground heights and levels the runways. `src/imagery.ts` has the imagery and map sources with their credits, and `src/pavement.ts` paints the runways and taxiways.
- `src/buildings.ts` builds the buildings from prebuilt Overture tiles or OSM. `src/osm.ts` is the cached Overpass client.
- `src/traffic/` holds the traffic code. `live.ts` handles ADS-B, `ai.ts` the AI ground and air traffic, and `renderer.ts` draws the models, lights and labels.
- `src/autopilot.ts` has the autopilot and autoland. `src/atc.ts` runs the controllers.
- `src/taxi.ts` plans taxi routes and drives auto taxi, `src/taxiLine.ts` draws the route on the ground, and `src/ui/diagram.ts` is the airport diagram.
- `src/pushback.ts` drives the pushback. `src/jetbridges.ts`, `src/services.ts` and `src/towers.ts` hold the jet bridges, the gate vehicles and the control towers.
- `src/keys.ts` lists every key action and stores the player's bindings.
- `src/quality.ts` has the quality presets and dynamic resolution. `src/aircraftLights.ts` has the exterior lights and beams.
- `src/lighting/airportLights.js` holds the airport lights, taxiway signs and street lights, ported from GeoFS Plus.
- `public/fdm/` holds the JSBSim files. `public/models/<id>/` holds each aircraft's `model.gltf` and `cockpit.gltf`.
- `wasm/` has the JSBSim wrapper and its build script. `tools/` has the converters and headless tests.

## Rebuilding generated files

```bash
# JSBSim library (once): emcmake cmake + emmake make libJSBSim in vendor/jsbsim/build-wasm
npm run wasm       # relink the wrapper -> src/wasm/jsbsim.mjs + public/wasm/jsbsim.wasm
npm run fdm        # regenerate the 777-300ER JSBSim model from the 787-8
.venv/bin/python tools/make_fleet.py          # the 737, A320 and C172 JSBSim files, fitted to their models
node tools/testflight.mjs <model> <aglFt> <rotateKias> <engines>   # scripted takeoff and climb in Node
npx tsx tools/aisim.ts KSFO 28R 3000          # headless AI ground traffic run

# FlightGear models: fetch parts and animations, then convert (configs in tools/*.json)
.venv/bin/python tools/fg_fetch.py <owner/repo> Aircraft/<Name> <root.xml> vendor/fg-models/<dir> [skip regex]
.venv/bin/python tools/ac2gltf.py tools/aircraft_models.json <id>     # exterior
.venv/bin/python tools/cockpit2gltf.py tools/cockpits.json <id>       # cockpit, moving parts and screen quads
blender -b -P tools/decimate.py -- public/models/c172p/model.gltf public/models/traffic/ga.glb <tris> align   # GA traffic only
.venv/bin/python tools/make_runways.py <runways.csv> <airports.csv> public/data/runways.json
```

Prebuilt buildings (needs the DuckDB CLI, `brew install duckdb`, and `.venv/bin/pip install numpy tifffile imagecodecs`). Only the tiles
around Newark and San Francisco are in git, so run this once after cloning, or the sim falls back to live OSM everywhere else. Each airport takes about 20 to 60 seconds, plus a 10 to 60 MB GHSL tile the first time a region needs it (kept in `vendor/ghsl/`):

```bash
.venv/bin/python tools/overture_buildings.py              # every airport in tools/overture_regions.json
.venv/bin/python tools/overture_buildings.py KSFO EGLL    # just these
```

`npx tsx tools/demo_data.ts` then copies the tiles for the hosted version and fetches its OSM data.

Add an airport to `tools/overture_regions.json` with its radius in km. Changing `release` there to a newer
Overture release rebuilds the index from scratch.

`tools/fetch_cockpits.sh` fetches and converts all four cockpits. The exteriors come from the same repos: 777
`franck-vmd/Boeing-777-Flightgear`, 737 `YV3399/737-800YV`, A320 `legoboyvdlp/A320-family` and C172 `c172p-team/c172p`.

Gate vehicles, jet bridges and the control tower (tested with Blender 5.3):

```bash
blender -b --factory-startup -P tools/blender/gse_models.py
blender -b --factory-startup -P tools/blender/airliner.py -- b737 a320 airliner
```

## Credits and licences

- All four 3D models, exteriors and cockpits, come from FlightGear under GPL-2.0: the 777 by franck-vmd, the 737-800 by
  YV3399, the A320 family by legoboyvdlp and the C172P by the c172p-team. Any public release of this project has to be
  GPL-2.0 compatible.
- This project is released under GPL-2.0 (see `LICENSE`).
- JSBSim is LGPL-2.1. `vendor/jsbsim` points at the exact commit the WebAssembly file is built from. The 777 flight model is adapted from JSBSim's 787-8. The others are JSBSim's own 737, A320 and C172P.
- The runway data comes from OurAirports, which is public domain. Airport layouts and buildings are © OpenStreetMap contributors (ODbL).
- The prebuilt buildings come from Overture Maps Foundation (overturemaps.org), which includes OpenStreetMap (ODbL), Microsoft Global ML Building Footprints (ODbL) and Google Open Buildings (CC BY 4.0). Estimated heights come from GHS-BUILT-H R2023A, © European Union 1995-2026, CC BY 4.0 (Pesaresi and Politis, 2023).
- Imagery in the US is from [USGS The National Map](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) and is public domain. Map services and data available from U.S. Geological Survey, National Geospatial Program.
- Imagery elsewhere is [EOxCloudless https://cloudless.eox.at](https://cloudless.eox.at) by [EOX IT Services GmbH](https://eox.at) (Contains modified Copernicus Sentinel data 2024), under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). That licence allows [non-commercial use only](https://cloudless.eox.at/license-non-commercial), so a commercial copy of this project needs another source there. `SENTINEL` in `src/imagery.ts` sets the address, and EOX's 2016 mosaic is CC BY 4.0. The simulator softens the colours.
- Terrain is the [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) data set on AWS, which asks for [these credits](https://github.com/tilezen/joerd/blob/master/docs/attribution.md). The simulator changes the heights around runways.
  - ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and funded under National Science Foundation awards 1043681, 1559691, and 1542736
  - Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017
  - Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM) Österreich
  - Canada terrain data contains information licensed under the Open Government Licence – Canada
  - Europe terrain data produced using Copernicus data and information funded by the European Union - EU-DEM layers
  - Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration
  - Mexico terrain data source: INEGI, Continental relief, 2016
  - New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New Zealand and the New Zealand Government (All rights reserved)
  - Norway terrain data © Kartverket
  - United Kingdom terrain data © Environment Agency copyright and/or database right 2015. All rights reserved
  - United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey
- The nav map uses [OpenStreetMap's tiles](https://operations.osmfoundation.org/policies/tiles/), © OpenStreetMap contributors.
