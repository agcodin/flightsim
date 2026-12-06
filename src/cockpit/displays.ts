// Glass cockpit displays drawn on 2D canvas tiles: PFD, navigation display, engine display (EICAS)
// and a lower multifunction display. Drawn in our own style, Boeing-like colours.

export interface FlightData {
  ias: number; mach: number; gs: number; tas: number; alt: number; vs: number;
  pitch: number; roll: number; heading: number; track: number; slip: number;
  agl: number; onGround: boolean;
  n1: number[]; egt: number[]; ff: number[]; rpm: number; piston: boolean;
  flapLabel: string; flapNorm: number; flapCmd: number; gearPos: number; speedbrake: number;
  throttle: number; parkingBrake: boolean; reverse: boolean; trim: number; fuelKg: number;
  vref: number; vr: number; stallWarn: boolean;
  traffic: { brg: number; distNm: number; relAltFt: number; vs: number }[];
  airports: { brg: number; distNm: number; id: string }[];
  ndRangeNm: number;
  /** Autopilot annunciations (empty strings when off) and selected values. */
  fma: { athr: string; lat: string; latArmed: string; vert: string; vertArmed: string; ap: string };
  sel: { spd: number; hdg: number; alt: number };
  /** Tuned ILS, with needle deflections in dots (+ = fly right / fly up), or null. */
  ils: { ident: string; course: number; distNm: number; loc: number | null; gs: number | null } | null;
}

const GREEN = '#3cff6e', MAG = '#ff5cf4', CYAN = '#33e7ff', WHITE = '#f4f6f8', AMBER = '#ffbf2e', RED = '#ff3b30';
const SKY = '#2a73d8', GND = '#8a5a2c';
const FONT = (px: number, bold = false) => `${bold ? '600 ' : ''}${px}px "Helvetica Neue", Arial, sans-serif`;
const rad = (d: number) => d * Math.PI / 180;

export function drawPFD(g: CanvasRenderingContext2D, d: FlightData) {
  const W = 512;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, W);
  // ---- attitude ----
  const cx = 250, cy = 230, ppd = 6.2; // pixels per degree of pitch
  g.save();
  g.beginPath(); g.rect(110, 70, 280, 300); g.clip();
  g.translate(cx, cy); g.rotate(-rad(d.roll));
  const off = d.pitch * ppd;
  g.fillStyle = SKY; g.fillRect(-400, -600 + off, 800, 600);
  g.fillStyle = GND; g.fillRect(-400, off, 800, 600);
  g.strokeStyle = WHITE; g.lineWidth = 2;
  g.beginPath(); g.moveTo(-400, off); g.lineTo(400, off); g.stroke();
  g.fillStyle = WHITE; g.font = FONT(15); g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let p = -30; p <= 30; p += 2.5) {
    if (p === 0) continue;
    const y = off - p * ppd;
    if (Math.abs(y) > 140) continue;
    const major = p % 10 === 0, half = p % 5 === 0;
    const w = major ? 56 : half ? 32 : 14;
    g.beginPath(); g.moveTo(-w, y); g.lineTo(w, y); g.stroke();
    if (major) { g.fillText(String(Math.abs(p)), -w - 18, y); g.fillText(String(Math.abs(p)), w + 18, y); }
  }
  g.restore();
  // bank scale
  g.save(); g.translate(cx, cy);
  g.strokeStyle = WHITE; g.lineWidth = 2;
  g.beginPath(); g.arc(0, 0, 130, rad(-150), rad(-30)); g.stroke();
  for (const a of [-60, -45, -30, -20, -10, 10, 20, 30, 45, 60]) {
    const r1 = 130, r2 = Math.abs(a) % 30 === 0 ? 148 : 140;
    const t = rad(a - 90);
    g.beginPath(); g.moveTo(Math.cos(t) * r1, Math.sin(t) * r1); g.lineTo(Math.cos(t) * r2, Math.sin(t) * r2); g.stroke();
  }
  g.fillStyle = WHITE; g.beginPath(); g.moveTo(0, -131); g.lineTo(-9, -146); g.lineTo(9, -146); g.closePath(); g.fill();
  g.rotate(-rad(d.roll));
  g.fillStyle = Math.abs(d.roll) > 35 ? AMBER : WHITE;
  g.beginPath(); g.moveTo(0, -128); g.lineTo(-10, -112); g.lineTo(10, -112); g.closePath(); g.fill();
  // slip indicator under the pointer
  g.fillRect(-10 + Math.max(-20, Math.min(20, d.slip * 40)), -108, 20, 5);
  g.restore();
  // aircraft symbol
  g.lineWidth = 3; g.strokeStyle = WHITE; g.fillStyle = '#000';
  for (const s of [-1, 1]) {
    g.beginPath(); g.moveTo(cx + s * 95, cy - 4); g.lineTo(cx + s * 40, cy - 4); g.lineTo(cx + s * 40, cy + 14); g.lineTo(cx + s * 30, cy + 14); g.lineTo(cx + s * 30, cy + 6); g.lineTo(cx + s * 95, cy + 6); g.closePath(); g.fill(); g.stroke();
  }
  g.fillRect(cx - 6, cy - 6, 12, 12); g.strokeRect(cx - 6, cy - 6, 12, 12);

  // ---- speed tape ----
  tape(g, 18, 70, 78, 300, d.ias, 10, 20, 4.2, false, d);
  // ---- altitude tape ----
  tape(g, 404, 70, 82, 300, d.alt, 100, 200, 0.42, true, d);
  // ---- vertical speed ----
  g.fillStyle = '#3a3d44'; g.fillRect(488, 110, 22, 220);
  const vsy = (v: number) => 220 - Math.sign(v) * Math.min(105, Math.sqrt(Math.abs(v) / 6000) * 105);
  g.strokeStyle = WHITE; g.lineWidth = 1.5;
  for (const v of [-6000, -2000, -1000, 0, 1000, 2000, 6000]) { const y = vsy(v); g.beginPath(); g.moveTo(488, y); g.lineTo(496, y); g.stroke(); }
  g.strokeStyle = WHITE; g.lineWidth = 3;
  g.beginPath(); g.moveTo(512, 220); g.lineTo(490, vsy(d.vs)); g.stroke();
  if (Math.abs(d.vs) > 400) { g.fillStyle = WHITE; g.font = FONT(13); g.textAlign = 'right'; g.fillText(String(Math.round(d.vs / 50) * 50), 510, d.vs > 0 ? 100 : 344); }
  // ---- heading ----
  g.save();
  g.beginPath(); g.rect(100, 395, 300, 117); g.clip();
  g.translate(cx, 560);
  g.fillStyle = '#3a3d44'; g.beginPath(); g.arc(0, 0, 160, 0, Math.PI * 2); g.fill();
  g.strokeStyle = WHITE; g.fillStyle = WHITE; g.lineWidth = 2; g.font = FONT(16); g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let h = 0; h < 360; h += 5) {
    const a = rad(h - d.heading);
    const r2 = h % 10 === 0 ? 144 : 150;
    g.beginPath(); g.moveTo(Math.sin(a) * 160, -Math.cos(a) * 160); g.lineTo(Math.sin(a) * r2, -Math.cos(a) * r2); g.stroke();
    if (h % 30 === 0) {
      g.save(); g.rotate(a); g.fillText(h === 0 ? 'N' : h === 90 ? 'E' : h === 180 ? 'S' : h === 270 ? 'W' : String(h / 10), 0, -128); g.restore();
    }
  }
  g.restore();
  g.fillStyle = '#000'; g.strokeStyle = WHITE; g.lineWidth = 2;
  g.fillRect(cx - 34, 382, 68, 28); g.strokeRect(cx - 34, 382, 68, 28);
  g.fillStyle = WHITE; g.font = FONT(20, true); g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(String(Math.round(d.heading) % 360 || 360).padStart(3, '0'), cx, 397);
  g.font = FONT(13); g.fillStyle = GREEN; g.fillText('MAG', cx + 60, 397);
  // ---- mode annunciations and ground speed ----
  g.font = FONT(15, true); g.textAlign = 'center';
  // Flight mode annunciator: active modes in green, armed modes in white below.
  const f = d.fma;
  const latName: Record<string, string> = { HDG: 'HDG SEL', LOC: 'LOC', ROLLOUT: 'ROLLOUT' };
  const vertName: Record<string, string> = { ALT: 'ALT', 'ALT*': 'ALT*', VS: 'V/S', GS: 'G/S', FLARE: 'FLARE', ROLLOUT: 'ROLLOUT' };
  [f.athr, latName[f.lat] ?? '', vertName[f.vert] ?? ''].forEach((m, i) => { g.fillStyle = GREEN; g.fillText(m, 160 + i * 95, 18); });
  g.font = FONT(12); g.fillStyle = WHITE;
  [ '', f.latArmed, f.vertArmed].forEach((m, i) => g.fillText(m, 160 + i * 95, 34));
  if (f.ap) { g.font = FONT(16, true); g.fillStyle = GREEN; g.fillText('A/P', cx, 58); }
  // Selected speed and altitude above the tapes, in magenta.
  g.font = FONT(15, true); g.fillStyle = MAG;
  if (f.athr || f.ap) { g.textAlign = 'center'; g.fillText(String(d.sel.spd), 55, 58); g.fillText(String(d.sel.alt), 445, 58); }
  // ILS deviation: localizer diamond under the attitude, glideslope beside it.
  if (d.ils) {
    g.font = FONT(13, true); g.fillStyle = MAG; g.textAlign = 'left';
    g.fillText(d.ils.ident, 112, 82);
    g.fillStyle = WHITE; g.fillText(`DME ${d.ils.distNm.toFixed(1)}`, 112, 98);
    const dots = (x: number, y: number, horiz: boolean) => {
      g.strokeStyle = WHITE; g.lineWidth = 2;
      for (const k of [-2, -1, 1, 2]) { g.beginPath(); g.arc(horiz ? x + k * 30 : x, horiz ? y : y + k * 30, 4, 0, Math.PI * 2); g.stroke(); }
    };
    const diamond = (x: number, y: number) => {
      g.fillStyle = MAG; g.beginPath(); g.moveTo(x, y - 9); g.lineTo(x + 7, y); g.lineTo(x, y + 9); g.lineTo(x - 7, y); g.closePath(); g.fill();
    };
    dots(cx, 360, true);
    if (d.ils.loc !== null) diamond(cx + d.ils.loc * 30, 360);
    dots(382, cy, false);
    if (d.ils.gs !== null) diamond(382, cy - d.ils.gs * 30);
  }
  g.strokeStyle = '#666'; g.lineWidth = 1; g.beginPath(); g.moveTo(208, 8); g.lineTo(208, 36); g.moveTo(303, 8); g.lineTo(303, 36); g.stroke();
  g.fillStyle = WHITE; g.font = FONT(14); g.textAlign = 'left';
  g.fillText(`GS ${Math.round(d.gs)}`, 20, 400);
  if (d.agl < 2500 && !d.onGround) { g.font = FONT(22, true); g.textAlign = 'center'; g.fillText(String(Math.round(d.agl / 10) * 10), cx, 345); }
  if (d.stallWarn) { g.fillStyle = RED; g.font = FONT(20, true); g.textAlign = 'center'; g.fillText('STALL', cx, 110); }
}

function tape(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, v: number, minor: number, major: number,
  ppu: number, right: boolean, d: FlightData) {
  g.save();
  g.fillStyle = '#3a3d44'; g.fillRect(x, y, w, h);
  g.beginPath(); g.rect(x, y, w, h); g.clip();
  const mid = y + h / 2;
  g.strokeStyle = WHITE; g.fillStyle = WHITE; g.lineWidth = 2; g.font = FONT(17); g.textBaseline = 'middle';
  const start = Math.floor((v - h / 2 / ppu) / minor) * minor;
  for (let t = start; t <= v + h / 2 / ppu; t += minor) {
    if (!right && t < 30) continue;
    const ty = mid - (t - v) * ppu;
    g.beginPath();
    if (right) { g.moveTo(x, ty); g.lineTo(x + 12, ty); } else { g.moveTo(x + w - 12, ty); g.lineTo(x + w, ty); }
    g.stroke();
    if (t % major === 0) {
      g.textAlign = right ? 'left' : 'right';
      g.fillText(right ? String(t) : String(t), right ? x + 16 : x + w - 16, ty);
    }
  }
  if (!right) {
    // Low speed band and the reference speed bug.
    const lowY = mid - (d.vref * 0.85 - v) * ppu;
    if (lowY < y + h) { g.fillStyle = '#d6332b'; g.fillRect(x + w - 6, Math.max(y, lowY), 6, y + h - Math.max(y, lowY)); }
    const by = mid - (d.vref - v) * ppu;
    g.fillStyle = GREEN; g.font = FONT(13, true); g.textAlign = 'right'; g.fillText('REF', x + w - 2, by);
  }
  g.restore();
  // readout box
  g.fillStyle = '#000'; g.strokeStyle = WHITE; g.lineWidth = 2;
  const bw = right ? w + 6 : w, bx = right ? x - 6 : x;
  g.fillRect(bx, mid - 18, bw, 36); g.strokeRect(bx, mid - 18, bw, 36);
  g.fillStyle = WHITE; g.font = FONT(24, true); g.textAlign = 'center';
  g.fillText(String(right ? Math.round(v / 10) * 10 : Math.max(30, Math.round(v))), bx + bw / 2, mid + 1);
  if (!right) { g.font = FONT(15); g.fillText(`.${Math.round(d.mach * 1000).toString().padStart(3, '0')}`, x + w / 2, y + h + 14); }
}

export function drawND(g: CanvasRenderingContext2D, d: FlightData) {
  const W = 512, cx = 256, cy = 430, R = 360;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, W);
  g.save();
  g.beginPath(); g.rect(0, 40, W, 472); g.clip();
  // compass arc and range rings
  g.strokeStyle = WHITE; g.lineWidth = 2;
  g.beginPath(); g.arc(cx, cy, R, rad(-150), rad(-30)); g.stroke();
  g.setLineDash([6, 8]); g.strokeStyle = '#9aa';
  g.beginPath(); g.arc(cx, cy, R / 2, rad(-150), rad(-30)); g.stroke(); g.setLineDash([]);
  g.fillStyle = WHITE; g.font = FONT(16); g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let h = 0; h < 360; h += 5) {
    const rel = ((h - d.heading + 540) % 360) - 180;
    if (Math.abs(rel) > 62) continue;
    const a = rad(rel);
    const r2 = h % 10 === 0 ? R - 16 : R - 9;
    g.beginPath(); g.moveTo(cx + Math.sin(a) * R, cy - Math.cos(a) * R); g.lineTo(cx + Math.sin(a) * r2, cy - Math.cos(a) * r2); g.stroke();
    if (h % 30 === 0) g.fillText(String(h / 10), cx + Math.sin(a) * (R - 32), cy - Math.cos(a) * (R - 32));
  }
  const ppn = R / d.ndRangeNm;
  // airports
  g.font = FONT(14); g.strokeStyle = CYAN; g.fillStyle = CYAN; g.textAlign = 'left';
  for (const a of d.airports) {
    const rel = rad(a.brg - d.heading), r = a.distNm * ppn;
    if (r > R) continue;
    const x = cx + Math.sin(rel) * r, y = cy - Math.cos(rel) * r;
    g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.stroke(); g.fillText(a.id, x + 10, y);
  }
  // traffic (TCAS style)
  for (const t of d.traffic) {
    const rel = rad(t.brg - d.heading), r = t.distNm * ppn;
    if (r > R) continue;
    const x = cx + Math.sin(rel) * r, y = cy - Math.cos(rel) * r;
    const close = t.distNm < 3 && Math.abs(t.relAltFt) < 1200;
    g.fillStyle = g.strokeStyle = close ? AMBER : WHITE;
    g.beginPath(); g.moveTo(x, y - 8); g.lineTo(x + 8, y); g.lineTo(x, y + 8); g.lineTo(x - 8, y); g.closePath();
    close ? g.fill() : g.stroke();
    const ra = Math.round(t.relAltFt / 100);
    g.font = FONT(12); g.textAlign = 'center';
    g.fillText(`${ra > 0 ? '+' : ra < 0 ? '−' : ''}${String(Math.abs(ra)).padStart(2, '0')}`, x, ra >= 0 ? y - 16 : y + 16);
    if (Math.abs(t.vs) > 500) g.fillText(t.vs > 0 ? '↑' : '↓', x + 13, y);
  }
  g.restore();
  // track line and aircraft symbol
  g.strokeStyle = WHITE; g.lineWidth = 2; g.setLineDash([10, 8]);
  const tr = rad(d.track - d.heading);
  g.beginPath(); g.moveTo(cx, cy - 20); g.lineTo(cx + Math.sin(tr) * R, cy - Math.cos(tr) * R); g.stroke(); g.setLineDash([]);
  g.strokeStyle = WHITE; g.lineWidth = 3;
  g.beginPath(); g.moveTo(cx, cy - 22); g.lineTo(cx, cy + 20); g.moveTo(cx - 18, cy - 4); g.lineTo(cx + 18, cy - 4); g.moveTo(cx - 8, cy + 16); g.lineTo(cx + 8, cy + 16); g.stroke();
  // header
  g.fillStyle = '#000'; g.fillRect(0, 0, W, 40);
  g.fillStyle = WHITE; g.font = FONT(16); g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillText(`GS ${Math.round(d.gs)}  TAS ${Math.round(d.tas)}`, 12, 20);
  g.strokeStyle = WHITE; g.lineWidth = 2; g.strokeRect(cx - 36, 6, 72, 28);
  g.font = FONT(20, true); g.textAlign = 'center';
  g.fillText(String(Math.round(d.heading) % 360 || 360).padStart(3, '0'), cx, 21);
  g.font = FONT(14); g.fillStyle = GREEN; g.fillText('HDG', cx - 60, 21); g.fillText('MAG', cx + 60, 21);
  g.fillStyle = CYAN; g.textAlign = 'right'; g.fillText(`${d.ndRangeNm} NM`, W - 12, 20);
  g.fillStyle = WHITE; g.textAlign = 'left'; g.font = FONT(13);
  g.fillText(`${d.traffic.length} TFC`, 12, 495);
}

function dial(g: CanvasRenderingContext2D, x: number, y: number, r: number, v: number, max: number, label: string, text: string, redline: number) {
  const a0 = rad(180), span = rad(210);
  g.strokeStyle = WHITE; g.lineWidth = 3;
  g.beginPath(); g.arc(x, y, r, a0, a0 + span * redline); g.stroke();
  g.strokeStyle = RED; g.beginPath(); g.arc(x, y, r, a0 + span * redline, a0 + span); g.stroke();
  const f = Math.max(0, Math.min(1.05, v / max));
  g.fillStyle = 'rgba(255,255,255,0.22)';
  g.beginPath(); g.moveTo(x, y); g.arc(x, y, r - 2, a0, a0 + span * f); g.closePath(); g.fill();
  const a = a0 + span * f;
  g.strokeStyle = f > redline ? RED : WHITE; g.lineWidth = 3;
  g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); g.stroke();
  g.fillStyle = '#000'; g.strokeStyle = WHITE; g.lineWidth = 1.5;
  g.fillRect(x + 4, y - r - 6, 64, 26); g.strokeRect(x + 4, y - r - 6, 64, 26);
  g.fillStyle = WHITE; g.font = FONT(20, true); g.textAlign = 'right'; g.textBaseline = 'middle';
  g.fillText(text, x + 64, y - r + 7);
  g.font = FONT(13); g.textAlign = 'center'; g.fillStyle = CYAN; g.fillText(label, x, y + 24);
}

export function drawEICAS(g: CanvasRenderingContext2D, d: FlightData) {
  const W = 512;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, W);
  const n = d.n1.length;
  for (let e = 0; e < n; e++) {
    const x = n === 1 ? 140 : 80 + e * 150;
    if (d.piston) dial(g, x, 110, 58, d.rpm, 2800, 'RPM', String(Math.round(d.rpm)), 0.9);
    else dial(g, x, 110, 58, d.n1[e], 110, 'N1', d.n1[e].toFixed(1), 0.93);
    dial(g, x, 270, 50, d.egt[e], 1100, 'EGT', String(Math.round(d.egt[e])), 0.9);
  }
  if (d.reverse) { g.fillStyle = GREEN; g.font = FONT(18, true); g.textAlign = 'center'; g.fillText('REV', 155, 30); }
  // right column: gear, flaps, fuel
  const gx = 360;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = FONT(15); g.fillStyle = WHITE; g.fillText('GEAR', gx + 70, 40);
  const gearTxt = d.gearPos > 0.99 ? 'DOWN' : d.gearPos < 0.01 ? 'UP' : '';
  if (gearTxt) {
    g.strokeStyle = gearTxt === 'DOWN' ? GREEN : WHITE; g.lineWidth = 2; g.strokeRect(gx + 25, 56, 90, 30);
    g.fillStyle = gearTxt === 'DOWN' ? GREEN : WHITE; g.font = FONT(20, true); g.fillText(gearTxt, gx + 70, 72);
  } else { g.strokeStyle = WHITE; g.setLineDash([5, 4]); g.strokeRect(gx + 25, 56, 90, 30); g.setLineDash([]); }
  // flap gauge
  g.font = FONT(15); g.fillStyle = WHITE; g.fillText('FLAPS', gx + 70, 120);
  g.strokeStyle = WHITE; g.lineWidth = 2; g.strokeRect(gx + 55, 135, 30, 170);
  g.fillStyle = WHITE; g.fillRect(gx + 57, 137, 26, 166 * d.flapNorm);
  g.strokeStyle = MAG; g.lineWidth = 3;
  const cy = 137 + 166 * d.flapCmd; g.beginPath(); g.moveTo(gx + 45, cy); g.lineTo(gx + 95, cy); g.stroke();
  g.fillStyle = MAG; g.font = FONT(20, true); g.fillText(d.flapLabel, gx + 120, cy);
  // fuel and other
  g.fillStyle = WHITE; g.font = FONT(15); g.textAlign = 'left';
  g.fillText('TOTAL FUEL', 30, 380);
  g.font = FONT(22, true); g.fillText(d.piston ? `${(d.fuelKg / 2.72).toFixed(0)} GAL` : `${(d.fuelKg / 1000).toFixed(1)}`, 30, 408);
  g.font = FONT(13); if (!d.piston) g.fillText('KGS X 1000', 30, 430);
  g.font = FONT(15); g.fillText(`STAB ${(5 - d.trim * 5).toFixed(1)}`, 200, 380);
  if (d.speedbrake > 0.1) { g.fillStyle = AMBER; g.fillText('SPEEDBRAKE EXT', 200, 408); }
  if (d.parkingBrake) { g.fillStyle = AMBER; g.fillText('PARKING BRAKE', 200, 430); }
  if (d.stallWarn) { g.fillStyle = RED; g.font = FONT(18, true); g.fillText('STALL', 200, 460); }
}

export function drawMFD(g: CanvasRenderingContext2D, d: FlightData) {
  const W = 512;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, W);
  g.fillStyle = WHITE; g.font = FONT(18, true); g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('SECONDARY ENGINE', W / 2, 30);
  g.font = FONT(16); g.textAlign = 'left';
  const rows: [string, (e: number) => string][] = [
    ['FF  KG/H', (e) => String(Math.round(d.ff[e] * 0.4536 * 3600))],
    ['N1  %', (e) => d.n1[e].toFixed(1)],
    ['EGT °C', (e) => String(Math.round(d.egt[e]))],
  ];
  rows.forEach(([label, f], i) => {
    const y = 90 + i * 60;
    g.fillStyle = CYAN; g.fillText(label, 30, y);
    d.n1.forEach((_, e) => { g.fillStyle = WHITE; g.font = FONT(22, true); g.fillText(f(e), 220 + e * 140, y); g.font = FONT(16); });
  });
  g.fillStyle = CYAN; g.fillText('THRUST LEVER', 30, 300);
  g.fillStyle = WHITE; g.font = FONT(22, true); g.fillText(`${Math.round(d.throttle * 100)} %`, 220, 300);
  g.fillStyle = CYAN; g.fillText('V/S', 30, 420); g.fillStyle = WHITE; g.font = FONT(22, true); g.fillText(`${Math.round(d.vs)} FPM`, 220, 420);
}
