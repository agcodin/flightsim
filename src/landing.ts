// Touchdown report: the descent rate and peak g at the moment the wheels first touch after a
// flight, with a one-word rating.

export class LandingReport {
  private airT = 0;
  private sinkFpm = 0;
  /** Seconds left to collect the g peak after touchdown, or 0 when not measuring. */
  private measure = 0;
  private peakG = 1;
  private touchKts = 0;
  /** Load factor through a 0.15 s low-pass, since JSBSim's raw Nz spikes as the gear springs bottom out. */
  private nz = 1;
  last = '';

  /** Forgets the flight, e.g. after a reposition. */
  reset() { this.airT = 0; this.measure = 0; }

  /**
   * Called every unpaused frame. Returns the report once, about a second after touchdown, so the
   * g peak of the gear compressing is included.
   */
  update(dt: number, onGround: boolean, aglFt: number, sinkFps: number, rawNz: number, kts: number): string | null {
    const nz = (this.nz += (rawNz - this.nz) * Math.min(1, dt / 0.15));
    if (this.measure > 0) {
      this.peakG = Math.max(this.peakG, nz);
      if ((this.measure -= dt) <= 0) {
        this.measure = 0;
        const fpm = Math.round(this.sinkFpm);
        const word = fpm < 120 ? 'Butter' : fpm < 240 ? 'Smooth' : fpm < 400 ? 'Firm' : fpm < 600 ? 'Hard' : fpm < 1000 ? 'Very hard' : 'Crash';
        this.last = `${word === 'Crash' ? 'Crash' : word + ' landing'}: ${fpm} fpm, ${this.peakG.toFixed(2)} g, ${Math.round(this.touchKts)} kt`;
        return this.last;
      }
      return null;
    }
    if (!onGround) {
      // Only count real flights, not a bounce on the runway or a hop while taxiing.
      if (aglFt > 15) this.airT += dt;
      this.sinkFpm = sinkFps * 60;
      return null;
    }
    if (this.airT > 10) { this.measure = 1; this.peakG = nz; this.touchKts = kts; }
    this.airT = 0;
    return null;
  }
}
