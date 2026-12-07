// Airline liveries for the traffic airliners. The models (tools/blender/airliner.py) paint their
// livery regions with marker colours; a custom shader swaps each marker for the airline's colour
// and draws the tail pattern from the fragment's position on the fin. One model per type serves
// every airline, and each aircraft is still one draw call.
//
// Colours are rough schemes chosen by eye (no logos or artwork), keyed by ICAO airline code.
import * as Cesium from 'cesium';

/** Tail patterns: solid, a horizontal band, the top part, a diagonal sweep, the bottom part, a fin-tip stripe. */
type Style = 'solid' | 'band' | 'top' | 'diag' | 'bottom' | 'tip';
interface Livery { body: string; belly: string; cheat1: string; cheat2: string; tail: string; accent: string; engine: string; style: Style }

const W = '#f3f4f6', G = '#c3c8ce';
const L = (body: string, belly: string, cheat1: string, cheat2: string, tail: string, accent: string, engine: string, style: Style): Livery =>
  ({ body, belly, cheat1, cheat2, tail, accent, engine, style });

export const LIVERIES: Record<string, Livery> = {
  // North America
  UAL: L(W, '#0f2a5c', W, W, '#0f2a5c', '#2f6db5', '#0f2a5c', 'diag'),
  AAL: L('#cdd2d7', '#b9bfc5', '#cdd2d7', '#cdd2d7', '#0a6fd0', '#c8102e', '#b9bfc5', 'diag'),
  DAL: L(W, '#0b2343', W, W, '#c8102e', '#7a0a1f', '#0b2343', 'diag'),
  SWA: L('#304cb2', '#e3eaf0', '#ffbf27', '#e51d23', '#304cb2', '#ffbf27', '#304cb2', 'bottom'),
  ASA: L(W, W, '#01426a', '#48a9c5', '#01426a', '#48a9c5', '#01426a', 'band'),
  JBU: L(W, '#0f2d6b', W, W, '#0f2d6b', '#2f6fd6', '#0f2d6b', 'diag'),
  NKS: L('#ffe600', '#ffe600', '#ffe600', '#ffe600', '#ffe600', '#111111', '#111111', 'tip'),
  FFT: L(W, W, '#00703c', W, '#00703c', '#8bc53f', W, 'top'),
  AAY: L(W, W, '#003b70', '#f6a01a', '#003b70', '#f6a01a', '#003b70', 'band'),
  HAL: L(W, W, '#413691', '#d5006d', '#413691', '#d5006d', '#413691', 'diag'),
  SKW: L(W, G, '#1f4e8c', W, '#1f4e8c', '#9bb7d9', G, 'band'),
  ENY: L('#cdd2d7', '#b9bfc5', '#cdd2d7', '#cdd2d7', '#0a6fd0', '#c8102e', '#b9bfc5', 'diag'),
  RPA: L(W, '#0f2a5c', W, W, '#0f2a5c', '#2f6db5', '#0f2a5c', 'diag'),
  ACA: L(W, '#1a1a1a', W, W, '#1a1a1a', '#e31837', '#1a1a1a', 'tip'),
  WJA: L(W, W, '#00aaa5', '#1d3d6b', '#00aaa5', '#1d3d6b', '#1d3d6b', 'bottom'),
  AMX: L(W, '#0b2240', W, W, '#0b2240', '#7a8ca4', '#0b2240', 'diag'),
  VOI: L(W, W, '#a3005e', W, '#a3005e', '#ff6ec7', W, 'top'),
  FDX: L(W, G, W, W, '#4d148c', '#ff6200', G, 'bottom'),
  UPS: L('#351c15', '#351c15', '#ffb500', '#351c15', '#351c15', '#ffb500', '#351c15', 'tip'),
  // Europe
  BAW: L(W, '#0b1f4b', W, W, '#0b1f4b', '#c8102e', '#0b1f4b', 'diag'),
  VIR: L('#d8dce0', '#d8dce0', '#da0530', '#d8dce0', '#da0530', '#5a0c2a', '#da0530', 'top'),
  AFR: L(W, W, W, W, W, '#002157', '#002157', 'diag'),
  DLH: L(W, W, W, W, '#05164d', '#f6b500', '#05164d', 'solid'),
  KLM: L('#00a1de', W, '#00a1de', W, '#00a1de', '#ffffff', '#00a1de', 'top'),
  IBE: L(W, W, '#d7192d', '#f8b800', '#d7192d', '#f8b800', '#d7192d', 'diag'),
  THY: L(W, W, W, W, '#c90019', '#ffffff', W, 'tip'),
  SWR: L(W, W, W, W, '#e2001a', '#e2001a', W, 'solid'),
  AUA: L(W, W, W, W, '#e2001a', '#ffffff', W, 'band'),
  SAS: L(W, W, W, W, '#00205b', '#5b7fbf', '#00205b', 'solid'),
  FIN: L(W, W, '#0b1560', W, W, '#0b1560', W, 'diag'),
  TAP: L(W, W, '#00a14b', '#e30613', '#00a14b', '#e30613', W, 'diag'),
  EIN: L(W, '#00715c', W, W, '#00715c', '#7fbf4d', '#00715c', 'top'),
  RYR: L(W, '#073590', W, W, '#073590', '#f1c933', '#073590', 'band'),
  EZY: L(W, W, '#ff6600', W, '#ff6600', '#ffffff', '#ff6600', 'solid'),
  WZZ: L(W, W, '#c6007e', '#25368f', '#25368f', '#c6007e', '#25368f', 'diag'),
  LOT: L(W, W, '#123e7f', W, '#123e7f', '#ffffff', W, 'solid'),
  // Middle East, Asia, Pacific
  UAE: L(W, W, W, W, W, '#d71921', W, 'band'),
  QTR: L(W, W, W, W, '#5c0632', '#8a1645', '#5c0632', 'solid'),
  ETD: L('#e8dcc2', '#d7c7a3', '#e8dcc2', '#e8dcc2', '#bd8b13', '#6b4d10', '#bd8b13', 'diag'),
  SIA: L(W, W, '#00266b', '#f99f1c', '#00266b', '#f99f1c', '#00266b', 'band'),
  CPA: L(W, W, '#006564', W, '#006564', '#c9c3a9', '#006564', 'diag'),
  ANA: L(W, W, '#13448f', '#00a0e9', '#13448f', '#00a0e9', '#13448f', 'tip'),
  JAL: L(W, W, W, W, W, '#c4001a', W, 'top'),
  KAL: L('#90c9e8', G, '#90c9e8', '#90c9e8', W, '#003f8a', G, 'band'),
  EVA: L(W, W, '#00703c', '#ff8c00', '#00703c', '#ff8c00', '#00703c', 'band'),
  CAL: L(W, W, '#1c3f94', W, W, '#ed1c64', W, 'diag'),
  CCA: L(W, W, W, W, W, '#d7000f', W, 'tip'),
  CES: L(W, W, '#0b2b6a', W, W, '#b3002d', W, 'top'),
  CSN: L(W, W, '#0a4ba2', W, '#0a4ba2', '#e3172d', W, 'diag'),
  QFA: L(W, W, W, W, '#e40000', '#ffffff', W, 'solid'),
  ANZ: L(W, W, W, W, '#111111', '#ffffff', '#111111', 'solid'),
  VOZ: L(W, W, W, W, '#e10a0a', '#5a0505', W, 'diag'),
  ETH: L(W, W, '#00843d', '#fcdd09', '#00843d', '#ef3340', W, 'diag'),
  SAA: L(W, W, W, W, '#00205b', '#e03c31', W, 'diag'),
  LAN: L(W, W, '#1b0088', '#e8114b', '#1b0088', '#e8114b', '#1b0088', 'diag'),
  AVA: L(W, W, '#da291c', W, '#da291c', '#ffffff', W, 'solid'),
  CMP: L(W, '#1d3f8a', W, W, '#1d3f8a', '#e2e2e2', '#1d3f8a', 'diag'),
  AZU: L(W, '#0d2c6c', W, W, '#0d2c6c', '#2ab0e6', '#0d2c6c', 'diag'),
  GLO: L(W, W, '#ff6c00', W, '#ff6c00', '#ffffff', W, 'diag'),
};
/** The sim's own house colours, for callsigns with no known airline (private and unknown). */
const HOUSE = L(W, G, '#1d3765', '#4f8fd6', '#1d3765', '#4f8fd6', W, 'band');
const STYLES: Style[] = ['solid', 'band', 'top', 'diag', 'bottom', 'tip'];

/** Fin box per model in glTF axes (y up, z forward): base and top heights, root leading and trailing edge. */
const FIN: Record<string, [number, number, number, number]> = {
  b737: [4.09, 16.19, -27.74, -47.93],
  a320: [5.99, 17.71, -26.77, -46.61],
  wide: [3.35, 12.85, -28.35, -46.42],
};

export function liveryFor(callsign: string): Livery {
  const code = /^[A-Z]{3}(?=\d)/.exec(callsign.trim().toUpperCase())?.[0];
  return (code && LIVERIES[code]) || HOUSE;
}

const lin = (hex: string) => {
  const c = Cesium.Color.fromCssColorString(hex);
  const f = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return new Cesium.Cartesian3(f(c.red), f(c.green), f(c.blue));
};

const SHADER = /* glsl */ `
bool slot(vec3 m, vec3 k) { return all(lessThan(abs(m - k), vec3(0.03))); }
void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
  vec3 m = fsInput.attributes.color_0.rgb;
  if (slot(m, vec3(1.0, 0.0, 0.0))) material.diffuse = u_body;
  else if (slot(m, vec3(0.0, 1.0, 0.0))) material.diffuse = u_belly;
  else if (slot(m, vec3(0.0, 0.0, 1.0))) material.diffuse = u_cheat1;
  else if (slot(m, vec3(1.0, 0.0, 1.0))) material.diffuse = u_cheat2;
  else if (slot(m, vec3(0.0, 1.0, 1.0))) material.diffuse = u_engine;
  else if (slot(m, vec3(0.5, 0.5, 0.0))) {
    // Cabin windows: dark glass by day, warm cabin light at night.
    material.diffuse = vec3(0.015, 0.018, 0.022);
    material.specular = vec3(0.3);
    material.roughness = 0.1;
    material.emissive = u_night * vec3(1.0, 0.78, 0.45) * 0.55;
  } else if (slot(m, vec3(1.0, 1.0, 0.0))) {
    vec3 p = fsInput.attributes.positionMC;
    float h = clamp((p.y - u_fin.x) / (u_fin.y - u_fin.x), 0.0, 1.0);
    float a = clamp((p.z - u_fin.w) / (u_fin.z - u_fin.w), 0.0, 1.0);   // 1 at the leading edge, 0 at the trailing edge
    float s = 0.0;
    if (u_style == 1.0) s = step(0.28, h) * step(h, 0.5);
    else if (u_style == 2.0) s = step(0.58, h);
    else if (u_style == 3.0) s = step(0.55, h + (1.0 - a) * 0.7 - 0.2);
    else if (u_style == 4.0) s = step(h, 0.3);
    else if (u_style == 5.0) s = step(0.86, h);
    material.diffuse = mix(u_tail, u_accent, s);
  }
}`;

/** A shader for one aircraft; the source is shared, so Cesium compiles it once per model type. */
export function liveryShader(callsign: string, shape: string) {
  const l = liveryFor(callsign);
  const fin = FIN[shape] ?? FIN.b737;
  const u = (type: Cesium.UniformType, value: number | Cesium.Cartesian3 | Cesium.Cartesian4) => ({ type, value });
  const V3 = Cesium.UniformType.VEC3;
  return new Cesium.CustomShader({
    uniforms: {
      u_body: u(V3, lin(l.body)), u_belly: u(V3, lin(l.belly)), u_cheat1: u(V3, lin(l.cheat1)), u_cheat2: u(V3, lin(l.cheat2)),
      u_tail: u(V3, lin(l.tail)), u_accent: u(V3, lin(l.accent)), u_engine: u(V3, lin(l.engine)),
      u_style: u(Cesium.UniformType.FLOAT, STYLES.indexOf(l.style)),
      u_fin: u(Cesium.UniformType.VEC4, new Cesium.Cartesian4(...fin)),
      u_night: u(Cesium.UniformType.FLOAT, 0),
    },
    fragmentShaderText: SHADER,
  });
}
