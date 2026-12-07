// Automatic callouts and aural warnings, as an airliner's flight warning computer makes them:
// radio altitude callouts on final, ground proximity calls (sink rate, pull up, too low gear,
// bank angle), and the stall and overspeed sounds. Words use Web Speech, tones come from Sound.

export interface CalloutInput {
  kind: 'jet' | 'piston';
  /** Airbus aircraft call "retard" instead of "twenty" while the thrust levers are still up. */
  airbus: boolean;
  /** Height of the wheels above the ground, ft. */
  raFt: number;
  vsFpm: number;
  ias: number; vmo: number;
  alphaDeg: number;
  bankDeg: number;
  onGround: boolean;
  gearDown: boolean;
  throttle: number;
  volume: number;
}

const HEIGHTS: [number, string][] = [
  [2500, 'twenty five hundred'], [1000, 'one thousand'], [500, 'five hundred'], [100, 'one hundred'],
  [50, 'fifty'], [40, 'forty'], [30, 'thirty'], [20, 'twenty'], [10, 'ten'],
];

export class Callouts {
  private lastRa = 0;
  /** Heights already called on this descent; a height re-arms once the aircraft climbs above it. */
  private said = new Set<number>();
  /** Seconds before each warning may repeat. */
  private wait = new Map<string, number>();
  private voice: SpeechSynthesisVoice | null = null;

  /** Forgets the state, e.g. after a reposition, so nothing is called on the first frame. */
  reset() { this.lastRa = -1; this.said.clear(); this.wait.clear(); }

  private say(text: string, volume: number, urgent = false) {
    if (volume === 0 || typeof speechSynthesis === 'undefined') return;
    // Height calls are worthless late; skip one rather than queue it behind other speech.
    if (speechSynthesis.speaking && !urgent) return;
    if (urgent) speechSynthesis.cancel();
    if (!this.voice) {
      const v = speechSynthesis.getVoices().filter((x) => x.lang.startsWith('en'));
      this.voice = ['Fred', 'Daniel', 'Google UK English Male', 'Alex'].map((n) => v.find((x) => x.name.includes(n))).find(Boolean) ?? v[0] ?? null;
    }
    const u = new SpeechSynthesisUtterance(text);
    u.voice = this.voice; u.rate = 1.35; u.pitch = 0.8; u.volume = Math.min(1, volume * 1.4);
    speechSynthesis.speak(u);
  }

  /** Runs every unpaused frame; returns the tones to play. */
  update(dt: number, s: CalloutInput) {
    for (const [k, t] of this.wait) this.wait.set(k, t - dt);
    const ready = (k: string, every: number) => {
      if ((this.wait.get(k) ?? 0) > 0) return false;
      this.wait.set(k, every);
      return true;
    };
    const ra = s.raFt, prev = this.lastRa;
    this.lastRa = ra;
    const airborne = !s.onGround && ra > 5;
    const tones = { shaker: false, horn: false, clacker: false };
    if (prev < 0) return tones;

    // Stall: the shaker (jets) or horn (light aircraft) starts a little before the wing stalls.
    const stall = airborne && ra > 20 && s.alphaDeg > (s.kind === 'jet' ? 12 : 14);
    if (s.kind === 'jet') tones.shaker = stall; else tones.horn = stall;
    tones.clacker = s.kind === 'jet' && s.ias > s.vmo + 2;
    if (s.kind !== 'jet') return tones;

    // Height callouts, only while descending with the gear down.
    for (const [h, words] of HEIGHTS) {
      if (ra > h + 100) this.said.delete(h);
      if (!this.said.has(h) && prev > h && ra <= h && s.vsFpm < 0 && s.gearDown && !s.onGround) {
        this.said.add(h);
        this.say(h === 20 && s.airbus && s.throttle > 0.05 ? 'retard' : words, s.volume);
      }
    }

    // Ground proximity, simplified from the GPWS modes.
    if (!airborne) return tones;
    if (ra < 2000 && s.vsFpm < -Math.max(2500, ra * 2.2)) { if (ready('pull', 2)) this.say('pull up', s.volume, true); }
    else if (ra < 2000 && s.vsFpm < -Math.max(1800, ra * 1.6)) { if (ready('sink', 3)) this.say('sink rate', s.volume, true); }
    else if (!s.gearDown && ra < 500 && s.vsFpm < -300 && s.ias < 190) { if (ready('gear', 4)) this.say('too low, gear', s.volume, true); }
    if (Math.abs(s.bankDeg) > 35 && ra > 30 && ready('bank', 3)) this.say('bank angle', s.volume, true);
    return tones;
  }
}
