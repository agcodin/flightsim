// The taxi route painted on the ground: a magenta line from the aircraft to the destination,
// shortened as the aircraft moves along it, plus a marker at the end.
import * as Cesium from 'cesium';
import type { TaxiRoute } from './taxi';

const COLOR = Cesium.Color.fromCssColorString('#ff3df5');

export class TaxiLine {
  private line: Cesium.Entity | null = null;
  private end: Cesium.Entity | null = null;
  private drawn = -1;
  private rebuildT = 0;
  private plan: unknown = null;

  constructor(private viewer: Cesium.Viewer) {}

  update(dt: number, taxi: TaxiRoute) {
    if (taxi.plan !== this.plan) { this.clear(); this.plan = taxi.plan; this.rebuildT = 0; }
    if (!taxi.plan) return;
    // Ground geometry is rebuilt asynchronously, so redraw at most twice a second.
    if (taxi.version === this.drawn || (this.rebuildT -= dt) > 0) return;
    this.drawn = taxi.version; this.rebuildT = 0.5;
    const pts = taxi.plan.pts;
    const [la, lo] = taxi.pointAt(taxi.along);
    const ll = [lo, la];
    for (let i = taxi.idx + 1; i < pts.length; i++) ll.push(pts[i].lon, pts[i].lat);
    if (ll.length < 4) { this.clear(); return; }
    const positions = Cesium.Cartesian3.fromDegreesArray(ll);
    if (this.line) this.viewer.entities.remove(this.line);
    // A corridor is metres wide, so it reads like a painted line from the flight deck.
    this.line = this.viewer.entities.add({ corridor: { positions, width: 1.6, material: COLOR.withAlpha(0.9), cornerType: Cesium.CornerType.ROUNDED } });
    if (!this.end) {
      const e = pts[pts.length - 1];
      this.end = this.viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(e.lon, e.lat),
        ellipse: { semiMajorAxis: 3, semiMinorAxis: 3, material: COLOR.withAlpha(0.6) },
      });
    }
  }

  clear() {
    if (this.line) this.viewer.entities.remove(this.line);
    if (this.end) this.viewer.entities.remove(this.end);
    this.line = this.end = null; this.drawn = -1;
  }
}
