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

/**
 * Hours to add to the clock so that a visitor who never set the time starts in daylight. 12:00 to
 * 15:30 solar time at Newark is also day at San Francisco, where the start screen's approaches are.
 */
export function daylightOffset(lonDeg: number, now = new Date()) {
  const solar = (now.getUTCHours() + now.getUTCMinutes() / 60 + lonDeg / 15 + 24) % 24;
  return solar >= 12 && solar <= 15.5 ? 0 : Math.round((14 - solar + 24) % 24) % 24;
}

const KEY = 'flightsim.session';
export function loadSession(): Session {
  const d: Session = { aircraft: '737-800', airport: 'KEWR', runway: '22R' };
  try {
    const s = { ...d, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') };
    const q = new URLSearchParams(location.search);
    if (q.get('aircraft')) s.aircraft = q.get('aircraft')!;
    if (q.get('airport')) { s.airport = q.get('airport')!.toUpperCase(); s.runway = q.get('runway') ?? ''; }
    return s;
  } catch { return d; }
}
export function saveSession(s: Session) { localStorage.setItem(KEY, JSON.stringify(s)); }
