// Remembers the last aircraft, airport and options between visits.
export interface Session {
  aircraft: string; airport: string; runway: string;
  lights?: 'auto' | 'on' | 'off'; buildings?: boolean; traffic?: boolean; hourOffset?: number; weather?: 'live' | 'clear';
  callsign?: string; atcVoice?: boolean; hud?: 'compact' | 'full' | 'off';
  /** Sound volume, 0 to 1. */
  volume?: number;
  /** Keyboard stick stays where it is left (true) or springs back to neutral. */
  stickHold?: boolean;
  turbulence?: boolean;
  landingPath?: boolean;
}
const KEY = 'flightsim.session';
export function loadSession(): Session {
  const d: Session = { aircraft: '777-300ER', airport: 'KEWR', runway: '22R' };
  try {
    const s = { ...d, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    const q = new URLSearchParams(location.search);
    if (q.get('aircraft')) s.aircraft = q.get('aircraft')!;
    if (q.get('airport')) { s.airport = q.get('airport')!.toUpperCase(); s.runway = q.get('runway') ?? ''; }
    return s;
  } catch { return d; }
}
export function saveSession(s: Session) { localStorage.setItem(KEY, JSON.stringify(s)); }
