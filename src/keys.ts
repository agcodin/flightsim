// Key bindings: every keyboard action, its default keys, and the player's own choices saved in
// localStorage. Keys are stored as KeyboardEvent.code (layout independent) with an optional
// "Shift+" prefix, e.g. "KeyF", "Shift+KeyF", "ArrowUp".

export interface ActionDef {
  id: string;
  label: string;
  group: 'Flight' | 'Engines and systems' | 'Autopilot' | 'Ground' | 'ATC' | 'View and sim';
  keys: string[];
  /** Held down (axis-like) rather than pressed once. Held keys ignore Shift. */
  hold?: boolean;
}

export const ACTIONS: ActionDef[] = [
  { id: 'pitchDown', label: 'Pitch down (push)', group: 'Flight', keys: ['ArrowUp'], hold: true },
  { id: 'pitchUp', label: 'Pitch up (pull)', group: 'Flight', keys: ['ArrowDown'], hold: true },
  { id: 'rollLeft', label: 'Roll left', group: 'Flight', keys: ['ArrowLeft'], hold: true },
  { id: 'rollRight', label: 'Roll right', group: 'Flight', keys: ['ArrowRight'], hold: true },
  { id: 'yawLeft', label: 'Rudder and nosewheel left', group: 'Flight', keys: ['KeyZ'], hold: true },
  { id: 'yawRight', label: 'Rudder and nosewheel right', group: 'Flight', keys: ['KeyX'], hold: true },
  { id: 'throttleUp', label: 'Throttle up', group: 'Flight', keys: ['PageUp', 'Equal', 'NumpadAdd'], hold: true },
  { id: 'throttleDown', label: 'Throttle down', group: 'Flight', keys: ['PageDown', 'Minus', 'NumpadSubtract'], hold: true },
  { id: 'center', label: 'Centre the stick and rudder', group: 'Flight', keys: ['Numpad5', 'Enter'] },
  { id: 'trimUp', label: 'Pitch trim up', group: 'Flight', keys: ['BracketLeft'], hold: true },
  { id: 'trimDown', label: 'Pitch trim down', group: 'Flight', keys: ['BracketRight'], hold: true },
  { id: 'brakes', label: 'Brakes (hold)', group: 'Flight', keys: ['KeyB', 'Space', 'Period'], hold: true },
  { id: 'flapsDown', label: 'Flaps down one step', group: 'Flight', keys: ['KeyF'] },
  { id: 'flapsUp', label: 'Flaps up one step', group: 'Flight', keys: ['Shift+KeyF', 'KeyV'] },
  { id: 'gear', label: 'Landing gear up or down', group: 'Flight', keys: ['KeyG'] },
  { id: 'speedbrake', label: 'Speedbrake', group: 'Flight', keys: ['Slash'] },
  { id: 'reverse', label: 'Thrust reversers', group: 'Flight', keys: ['KeyR'] },
  { id: 'parkingBrake', label: 'Parking brake', group: 'Flight', keys: ['Shift+KeyB'] },

  { id: 'start', label: 'Start engines (one at a time)', group: 'Engines and systems', keys: ['KeyE'] },
  { id: 'cutoff', label: 'Fuel cutoff, all engines', group: 'Engines and systems', keys: ['Shift+KeyE'] },
  { id: 'doors', label: 'Passenger and cargo doors', group: 'Engines and systems', keys: ['KeyD'] },

  { id: 'ap', label: 'Autopilot on or off', group: 'Autopilot', keys: ['KeyA'] },
  { id: 'athr', label: 'Autothrottle on or off', group: 'Autopilot', keys: ['Shift+KeyA'] },
  { id: 'app', label: 'Arm ILS approach (LOC and G/S)', group: 'Autopilot', keys: ['KeyN'] },

  { id: 'pushLeft', label: 'Pushback, tail to the left', group: 'Ground', keys: ['KeyY'] },
  { id: 'pushRight', label: 'Pushback, tail to the right', group: 'Ground', keys: ['Shift+KeyY'] },
  { id: 'pushStop', label: 'Stop the pushback', group: 'Ground', keys: [] },
  { id: 'diagram', label: 'Airport diagram', group: 'Ground', keys: ['KeyJ'] },
  { id: 'autoTaxi', label: 'Auto taxi along the planned route', group: 'Ground', keys: ['KeyU'] },

  { id: 'atc', label: 'ATC panel', group: 'ATC', keys: ['Backquote'] },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `atc${n}`, label: `ATC request ${n}`, group: 'ATC' as const, keys: [`Digit${n}`] })),

  { id: 'camera', label: 'Camera (chase or cockpit)', group: 'View and sim', keys: ['KeyC'] },
  { id: 'map', label: 'Nav map', group: 'View and sim', keys: ['KeyM'] },
  { id: 'lights', label: 'Airport lights auto, on or off', group: 'View and sim', keys: ['KeyL'] },
  { id: 'time', label: 'Time of day plus one hour', group: 'View and sim', keys: ['KeyT'] },
  { id: 'quality', label: 'Graphics quality', group: 'View and sim', keys: ['KeyQ'] },
  { id: 'buildings', label: '3D buildings on or off', group: 'View and sim', keys: ['KeyO'] },
  { id: 'traffic', label: 'Traffic on or off', group: 'View and sim', keys: ['KeyI'] },
  { id: 'labels', label: 'Traffic labels on or off', group: 'View and sim', keys: ['KeyK'] },
  { id: 'mute', label: 'Sound on or off', group: 'View and sim', keys: ['KeyS'] },
  { id: 'simFaster', label: 'Sim rate faster (1x, 2x, 4x, 8x)', group: 'View and sim', keys: ['Quote'] },
  { id: 'simSlower', label: 'Sim rate slower', group: 'View and sim', keys: ['Semicolon'] },
  { id: 'pause', label: 'Pause', group: 'View and sim', keys: ['KeyP'] },
  { id: 'reset', label: 'Reset to the start position', group: 'View and sim', keys: ['Shift+KeyR'] },
  { id: 'help', label: 'Key list overlay', group: 'View and sim', keys: ['KeyH'] },
  { id: 'close', label: 'Close panels', group: 'View and sim', keys: ['Escape'] },
];

const STORE = 'flightsim.keys';

/** Readable name for a stored key, e.g. "Shift+KeyF" becomes "Shift F". */
export function keyName(k: string) {
  const shift = k.startsWith('Shift+');
  let c = shift ? k.slice(6) : k;
  const named: Record<string, string> = {
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space', PageUp: 'PgUp', PageDown: 'PgDn',
    Equal: '=', Minus: '-', BracketLeft: '[', BracketRight: ']', Slash: '/', Period: '.', Comma: ',', Backquote: '`',
    Semicolon: ';', Quote: "'", Backslash: '\\', NumpadAdd: 'Num +', NumpadSubtract: 'Num -', Escape: 'Esc', Enter: 'Enter',
  };
  c = named[c] ?? c.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Numpad/, 'Num ');
  return (shift ? 'Shift ' : '') + c;
}

/** The code a key event is stored under, with Shift for pressed actions. */
export const comboOf = (e: KeyboardEvent) => (e.shiftKey && e.code !== 'ShiftLeft' && e.code !== 'ShiftRight' ? 'Shift+' : '') + e.code;

export class KeyBindings {
  private map = new Map<string, string[]>();
  private press = new Map<string, string>();
  /** True while the key editor waits for a key, so the sim ignores it. */
  capturing = false;
  onChange: () => void = () => {};

  constructor() {
    let saved: Record<string, string[]> = {};
    try { saved = JSON.parse(localStorage.getItem(STORE) ?? '{}'); } catch { /* bad JSON: use defaults */ }
    for (const a of ACTIONS) this.map.set(a.id, Array.isArray(saved[a.id]) ? saved[a.id] : [...a.keys]);
    this.index();
  }

  keys(id: string) { return this.map.get(id) ?? []; }

  /** Pressed action for a key combo, if any. */
  pressed(combo: string) { return this.press.get(combo); }

  /** Whether a held action is down, given the codes currently held. */
  held(id: string, down: Set<string>) {
    for (const k of this.keys(id)) if (down.has(k.replace(/^Shift\+/, ''))) return true;
    return false;
  }

  /**
   * Binds a key to an action, taking it off any other action that used it. Returns the labels of
   * those actions so the editor can say what changed.
   */
  bind(id: string, slot: number, key: string | null) {
    const taken: string[] = [];
    if (key) {
      const hold = ACTIONS.find((a) => a.id === id)?.hold;
      // Held keys ignore Shift, so they clash with the bare key and every Shift form of it.
      const bare = key.replace(/^Shift\+/, '');
      for (const a of ACTIONS) {
        if (a.id === id) continue;
        const ks = this.keys(a.id);
        const clash = (k: string) => k === key || ((hold || a.hold) && k.replace(/^Shift\+/, '') === bare);
        if (ks.some(clash)) { this.map.set(a.id, ks.filter((k) => !clash(k))); taken.push(a.label); }
      }
    }
    const ks = [...this.keys(id)];
    if (key) { if (slot < ks.length) ks[slot] = key; else ks.push(key); } else ks.splice(slot, 1);
    this.map.set(id, [...new Set(ks)]);
    this.save();
    return taken;
  }

  reset() { for (const a of ACTIONS) this.map.set(a.id, [...a.keys]); this.save(); }

  private save() {
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(this.map)));
    this.index();
    this.onChange();
  }

  private index() {
    this.press.clear();
    for (const a of ACTIONS) if (!a.hold) for (const k of this.keys(a.id)) this.press.set(k, a.id);
  }

  /** The key list as plain text, for the H overlay. */
  text() {
    let out = '';
    let group = '';
    for (const a of ACTIONS) {
      if (a.group !== group) { group = a.group; out += `${out ? '\n' : ''}${group.toUpperCase()}\n`; }
      out += `${(this.keys(a.id).map(keyName).join(', ') || '(none)').padEnd(18)} ${a.label}\n`;
    }
    return out + '\nMouse drag   look around\nWheel        zoom (chase)';
  }
}
