// Landing path assist, as MSFS draws it: rectangles in the sky down the 3° glidepath of the tuned
// runway, every half mile out to 8 nm. Fly through them and you are on the localizer and glideslope.
// The path matches the autopilot's: 3° from an aim point 300 m past the threshold, with heights in
// the flight model's frame (runway elevation from the runway database).
import * as Cesium from 'cesium';
import { GS_DEG, type IlsTarget } from './nav';

const R = 6371000;
const HALF_W = 30, HALF_H = 18;
const COLOR = Cesium.Color.fromCssColorString('#ff4fd8').withAlpha(0.85);

export class LandingPath {
  enabled = true;
  private lines: Cesium.PolylineCollection;
  /** Distance before the threshold (m) of each gate, with its polyline. */
  private gates: { before: number; line: Cesium.Polyline }[] = [];
  private builtFor: IlsTarget | null = null;

  constructor(scene: Cesium.Scene) {
    this.lines = scene.primitives.add(new Cesium.PolylineCollection());
  }

  private build(t: IlsTarget) {
    this.lines.removeAll();
    this.gates = [];
    this.builtFor = t;
    const c = t.course * Math.PI / 180;
    const ux = Math.sin(c), uy = Math.cos(c); // along the landing direction (east, north)
    const coslat = Math.cos(t.lat * Math.PI / 180);
    // A point `along` metres down the runway from the threshold and `right` metres right of it.
    const at = (along: number, right: number, hM: number) => Cesium.Cartesian3.fromDegrees(
      t.lon + (along * ux + right * uy) / (R * coslat) * 180 / Math.PI,
      t.lat + (along * uy - right * ux) / R * 180 / Math.PI,
      t.elevFt * 0.3048 + hM);
    for (let nm = 0.5; nm <= 8.001; nm += 0.5) {
      const before = nm * 1852;
      const h = (300 + before) * Math.tan(GS_DEG * Math.PI / 180);
      const corners = [[-HALF_W, -HALF_H], [HALF_W, -HALF_H], [HALF_W, HALF_H], [-HALF_W, HALF_H], [-HALF_W, -HALF_H]]
        .map(([r, z]) => at(-before, r, h + z));
      this.gates.push({ before, line: this.lines.add({ positions: corners, width: 3, material: Cesium.Material.fromType('Color', { color: COLOR }) }) });
    }
  }

  /**
   * @param ils the tuned runway, if any
   * @param alongM the aircraft's position along the runway axis (negative before the threshold)
   * @param show whether the aircraft is on a sensible approach to it (in the localizer's range)
   */
  update(ils: IlsTarget | null, alongM: number, show: boolean) {
    if (!this.enabled || !ils || !show) { this.lines.show = false; return; }
    if (ils !== this.builtFor) this.build(ils);
    this.lines.show = true;
    // Gates already flown through are hidden; the rest show out to 8 nm.
    for (const g of this.gates) g.line.show = alongM < -g.before + 30;
  }
}
