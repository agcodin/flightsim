// Aircraft sound made with Web Audio from filtered noise and oscillators, so there are no recorded
// samples to license. Jets get a fan and exhaust roar that follows N1 and a compressor whine that
// follows N2 (so a start spools up audibly). Pistons get a firing buzz that follows RPM. On top of
// that: wind that grows with airspeed, gear rumble on the ground, a thump at touchdown and the gear
// motor. In the cockpit the engines are muffled by a low-pass filter.
//
// Browsers only allow audio after a user gesture, so the graph is built on the first key or click.

export interface SoundInput {
  kind: 'jet' | 'piston';
  /** Mean N1 and N2 in percent (jets). */
  n1: number; n2: number;
  /** Engine RPM (pistons). */
  rpm: number;
  kts: number; gsKts: number;
  onGround: boolean;
  /** Descent rate in ft/s, positive down. */
  sinkFps: number;
  gearMoving: boolean;
  reverse: boolean;
  cockpit: boolean;
  paused: boolean;
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

export class Sound {
  /** Master volume, 0 to 1. Zero stops the audio context. */
  private vol = 0.6;
  private ctx?: AudioContext;
  private master!: GainNode;
  private cabin!: BiquadFilterNode;
  private roarF!: BiquadFilterNode; private roarG!: GainNode;
  private fan!: OscillatorNode; private fanG!: GainNode;
  private whine!: OscillatorNode; private whineG!: GainNode;
  private buzz!: OscillatorNode; private buzz2!: OscillatorNode; private buzzF!: BiquadFilterNode; private buzzG!: GainNode;
  private windF!: BiquadFilterNode; private windG!: GainNode;
  private rumbleG!: GainNode;
  private motorG!: GainNode;
  private shakerG!: GainNode; private hornG!: GainNode; private clackG!: GainNode;
  private noise!: AudioBuffer;
  private wasOnGround = true;
  private lastSink = 0;
  private settle = 2;

  constructor(volume: number) {
    this.vol = clamp01(volume);
    const unlock = () => {
      removeEventListener('keydown', unlock, true);
      removeEventListener('pointerdown', unlock, true);
      this.build();
    };
    addEventListener('keydown', unlock, true);
    addEventListener('pointerdown', unlock, true);
  }

  get volume() { return this.vol; }
  set volume(v: number) {
    this.vol = clamp01(v);
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(this.vol, this.ctx.currentTime, 0.05);
  }

  /** Stops a touchdown thump from playing after a teleport. */
  reset() { this.settle = 2; this.wasOnGround = true; }

  private build() {
    const ctx = (this.ctx = new AudioContext());
    // Two seconds of white noise, looped by every noise voice from a different offset.
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    this.master = ctx.createGain();
    this.master.gain.value = this.vol;
    this.master.connect(ctx.destination);
    // Engines run through the cabin filter, the airflow and gear sounds do not.
    this.cabin = ctx.createBiquadFilter();
    this.cabin.type = 'lowpass';
    this.cabin.frequency.value = 20000;
    this.cabin.connect(this.master);

    const gain = (to: AudioNode) => { const g = ctx.createGain(); g.gain.value = 0; g.connect(to); return g; };
    const filter = (type: BiquadFilterType, f: number, q: number, to: AudioNode) => {
      const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.connect(to); return b;
    };
    const noise = (to: AudioNode) => {
      const s = ctx.createBufferSource(); s.buffer = this.noise; s.loop = true; s.connect(to); s.start(0, Math.random() * 2); return s;
    };
    const osc = (type: OscillatorType, to: AudioNode) => { const o = ctx.createOscillator(); o.type = type; o.connect(to); o.start(); return o; };

    this.roarG = gain(this.cabin);
    this.roarF = filter('lowpass', 200, 0.7, this.roarG);
    noise(this.roarF);
    this.fanG = gain(this.cabin);
    this.fan = osc('sawtooth', filter('lowpass', 500, 1, this.fanG));
    this.whineG = gain(this.cabin);
    this.whine = osc('sine', this.whineG);
    this.buzzG = gain(this.cabin);
    this.buzzF = filter('lowpass', 700, 2, this.buzzG);
    this.buzz = osc('sawtooth', this.buzzF);
    this.buzz2 = osc('square', this.buzzF);
    this.windG = gain(this.master);
    this.windF = filter('bandpass', 500, 0.6, this.windG);
    noise(this.windF);
    this.rumbleG = gain(this.master);
    noise(filter('lowpass', 90, 1, this.rumbleG));
    this.motorG = gain(this.master);
    noise(filter('bandpass', 240, 4, this.motorG));
    // Warnings. Stick shaker: a 22 Hz square wave, low-passed into a heavy rattle. Stall horn: a
    // reedy 1.6 kHz tone. Overspeed clacker: the edges of a 9 Hz square wave through a high-pass,
    // which come out as sharp clicks.
    this.shakerG = gain(this.master);
    osc('square', filter('lowpass', 140, 1, this.shakerG)).frequency.value = 22;
    this.hornG = gain(this.master);
    osc('sawtooth', filter('bandpass', 1600, 3, this.hornG)).frequency.value = 1600;
    this.clackG = gain(this.master);
    osc('square', filter('highpass', 2500, 0.7, this.clackG)).frequency.value = 9;
    if (this.vol === 0) ctx.suspend();
  }

  /** Sets the warning sounds that should be playing this frame. */
  warnings(w: { shaker: boolean; horn: boolean; clacker: boolean }) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.shakerG.gain.setTargetAtTime(w.shaker ? 0.5 : 0, t, 0.03);
    this.hornG.gain.setTargetAtTime(w.horn ? 0.12 : 0, t, 0.03);
    this.clackG.gain.setTargetAtTime(w.clacker ? 0.35 : 0, t, 0.02);
  }

  private thump(strength: number) {
    const ctx = this.ctx!;
    const t = ctx.currentTime;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.9 * strength, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    g.connect(this.master);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 160; f.connect(g);
    const s = ctx.createBufferSource(); s.buffer = this.noise; s.connect(f);
    s.start(t, Math.random()); s.stop(t + 0.6);
    // A short tyre chirp on top.
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.25 * strength, t); cg.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    cg.connect(this.master);
    const cf = ctx.createBiquadFilter(); cf.type = 'bandpass'; cf.frequency.value = 1800; cf.Q.value = 2; cf.connect(cg);
    const c = ctx.createBufferSource(); c.buffer = this.noise; c.connect(cf);
    c.start(t, Math.random()); c.stop(t + 0.2);
  }

  update(dt: number, s: SoundInput) {
    const ctx = this.ctx;
    if (!ctx) return;
    const silent = s.paused || this.vol === 0;
    if (silent && ctx.state === 'running') ctx.suspend();
    else if (!silent && ctx.state === 'suspended') ctx.resume();
    if (silent) return;

    const t = ctx.currentTime;
    const set = (p: AudioParam, v: number, tc = 0.08) => p.setTargetAtTime(v, t, tc);
    const inside = s.cockpit ? 0.55 : 1;
    set(this.cabin.frequency, s.cockpit ? 1300 : 20000, 0.2);

    if (s.kind === 'jet') {
      const n1 = clamp01(s.n1 / 100), n2 = clamp01(s.n2 / 100);
      // The exhaust roar opens up and gets louder with N1, more so with the reversers out.
      set(this.roarF.frequency, 180 + n1 * 2400);
      set(this.roarG.gain, inside * (0.02 + 0.55 * n1 * n1) * (s.reverse && n1 > 0.4 ? 1.4 : 1) * (n2 > 0.05 ? 1 : 0));
      set(this.fan.frequency, 30 + n1 * 110);
      set(this.fanG.gain, inside * 0.06 * n1);
      // The whine is what you hear on the ramp: strong at idle, buried by the roar at high power.
      set(this.whine.frequency, 700 + n2 * 4200);
      set(this.whineG.gain, inside * 0.035 * clamp01(n2 / 0.5) * (1 - 0.5 * n1));
      set(this.buzzG.gain, 0);
    } else {
      const r = Math.max(0, s.rpm);
      const on = clamp01((r - 100) / 300);
      // Four cylinders fire twice per revolution.
      set(this.buzz.frequency, Math.max(1, (r / 60) * 2));
      set(this.buzz2.frequency, Math.max(1, r / 60));
      set(this.buzzF.frequency, 400 + r * 0.4);
      set(this.buzzG.gain, inside * on * (0.08 + 0.12 * clamp01(r / 2700)));
      set(this.roarF.frequency, 300 + r * 0.6);
      set(this.roarG.gain, inside * on * 0.12 * clamp01(r / 2700));
      set(this.fanG.gain, 0); set(this.whineG.gain, 0);
    }

    const v = clamp01(s.kts / 320);
    set(this.windF.frequency, 300 + s.kts * 5);
    set(this.windG.gain, (s.cockpit ? 0.25 : 0.45) * v * v);
    set(this.rumbleG.gain, s.onGround ? 0.5 * clamp01(s.gsKts / 70) : 0);
    set(this.motorG.gain, s.gearMoving ? 0.12 : 0, 0.15);

    // Touchdown: use the sink rate from the frame before the wheels touched.
    this.settle = Math.max(0, this.settle - dt);
    if (s.onGround && !this.wasOnGround && this.settle === 0 && this.lastSink > 0.5) this.thump(clamp01(this.lastSink / 10));
    this.wasOnGround = s.onGround;
    this.lastSink = s.sinkFps;
  }
}
