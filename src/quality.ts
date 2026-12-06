// Quality presets plus dynamic resolution: the render scale drifts down when frames run long
// and back up when there is headroom, so the frame rate holds near the target.
import type * as Cesium from 'cesium';

const PRESETS = {
  low:    { maxScale: 1.0,  msaa: 1, fxaa: true,  sse: 3.0 },
  medium: { maxScale: 1.25, msaa: 2, fxaa: false, sse: 2.0 },
  high:   { maxScale: 1.5,  msaa: 4, fxaa: false, sse: 1.5 },
};
export type Quality = keyof typeof PRESETS;
const ORDER: Quality[] = ['low', 'medium', 'high'];
const TARGET_MS = 1000 / 60;

export class QualityManager {
  quality: Quality;
  /** Pixels per CSS pixel actually rendered. */
  pixelRatio = 1;
  private frames: number[] = [];
  private nextCheck = 0;

  constructor(private viewer: Cesium.Viewer, q: Quality = (localStorage.getItem('quality') as Quality) || 'medium') {
    this.quality = q;
    this.apply();
  }

  private get preset() { return PRESETS[this.quality]; }
  private get maxRatio() { return Math.min(this.preset.maxScale, devicePixelRatio); }

  cycle() { this.set(ORDER[(ORDER.indexOf(this.quality) + 1) % ORDER.length]); }

  set(q: Quality) {
    this.quality = q;
    localStorage.setItem('quality', q);
    this.apply();
  }

  private apply() {
    const s = this.viewer.scene;
    s.msaaSamples = this.preset.msaa;
    s.postProcessStages.fxaa.enabled = this.preset.fxaa;
    s.globe.maximumScreenSpaceError = this.preset.sse;
    this.pixelRatio = this.maxRatio;
    this.setScale();
  }

  private setScale() { this.viewer.resolutionScale = this.pixelRatio / devicePixelRatio; }

  /** Call once per frame with the frame interval in ms. */
  frame(ms: number) {
    // Throttled or hidden tabs report huge intervals that say nothing about the GPU.
    if (document.hidden || ms > 250) { this.frames.length = 0; return; }
    this.frames.push(ms);
    const now = performance.now();
    if (now < this.nextCheck || this.frames.length < 20) return;
    this.nextCheck = now + 700;
    const sorted = [...this.frames].sort((a, b) => a - b);
    const p75 = sorted[Math.floor(sorted.length * 0.75)];
    this.frames.length = 0;
    const min = Math.max(0.5, this.maxRatio * 0.5);
    if (p75 > TARGET_MS * 1.2 && this.pixelRatio > min) {
      this.pixelRatio = Math.max(min, this.pixelRatio * 0.88);
      this.setScale();
    } else if (p75 < TARGET_MS * 1.05 && this.pixelRatio < this.maxRatio) {
      this.pixelRatio = Math.min(this.maxRatio, this.pixelRatio * 1.05);
      this.setScale();
    }
  }
}
