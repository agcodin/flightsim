// Aircraft registry. Every number here is in the model frame (x forward, y left, z up, metres)
// unless noted. Model offsets and start heights come from tools/make_fleet.py.

import type { FlareGains } from './autopilot';

export type LightKind = 'navRed' | 'navGreen' | 'tail' | 'beacon' | 'strobe' | 'landing' | 'taxi';
export type V3 = [number, number, number];

export interface AircraftDef {
  id: string;
  name: string;
  maker: string;
  kind: 'jet' | 'piston';
  engines: number;
  /** FDM files under public/fdm, the first one is the aircraft. */
  files: string[];
  /** Translation from JSBSim's VRP to the glTF origin (glTF axes: x left, y up, z forward). */
  modelOffset: V3;
  /** Height of the CG above the wheel contacts in feet, used as the JSBSim start height. */
  startAglFt: number;
  eye: V3;
  chaseRange: number;
  lights: [LightKind, ...V3][];
  /** Landing and taxi beams: position, direction. */
  beams: { kind: 'landing' | 'taxi'; at: V3; dir: V3; range: number; half: number }[];
  flaps: { label: string; norm: number }[];
  /** Speeds in knots, shown in the aircraft picker and used by the HUD stall cue. */
  vr: number; vref: number;
  /** Maximum operating speed (kt IAS); the overspeed warning sounds above it. */
  vmo: number;
  /** Autoland flare gains, tuned with tools/aptest.ts (default p 1, i 1, kd 0). */
  flare?: FlareGains;
  credit: string;
}

const jetFlaps = (degs: number[], max: number) => degs.map((d) => ({ label: String(d), norm: d / max }));

export const AIRCRAFT: AircraftDef[] = [
  {
    id: '777-300ER', name: 'Boeing 777-300ER', maker: 'Boeing', kind: 'jet', engines: 2,
    files: ['aircraft/777-300ER/777-300ER.xml', 'engine/GE90-115B.xml', 'engine/direct.xml'],
    modelOffset: [0, 0, 0], startAglFt: 15.6, eye: [28.0, 0.55, 0.82], chaseRange: 95,
    lights: [
      ['navRed', -15.4, 31.3, 1.64], ['navGreen', -15.4, -31.3, 1.64], ['tail', -42.9, 0, 1.28],
      ['beacon', 0, 0, 3.6], ['beacon', 4, 0, -3.5],
      ['strobe', -15.7, 31.5, 1.64], ['strobe', -15.7, -31.5, 1.64], ['strobe', -43.0, 0, 1.2],
      ['landing', 3.6, 3.9, -1.5], ['landing', 3.6, -3.9, -1.5], ['taxi', 25.0, 0, -3.2],
    ],
    beams: [
      { kind: 'landing', at: [3.6, 3.9, -1.5], dir: [1, 0.02, -0.035], range: 700, half: 11 },
      { kind: 'landing', at: [3.6, -3.9, -1.5], dir: [1, -0.02, -0.035], range: 700, half: 11 },
      { kind: 'taxi', at: [25.0, 0, -3.2], dir: [1, 0, -0.09], range: 160, half: 24 },
    ],
    flaps: jetFlaps([0, 1, 5, 15, 20, 25, 30], 30), vr: 165, vref: 150, vmo: 330,
    credit: 'Model: FlightGear 777 by franck-vmd (GPL-2.0). Flight model derived from JSBSim 787-8.',
  },
  {
    id: '737-800', name: 'Boeing 737-800', maker: 'Boeing', kind: 'jet', engines: 2,
    files: ['aircraft/737-800/737-800.xml', 'engine/CFM56.xml', 'engine/direct.xml'],
    modelOffset: [0, 0.936, -16.169], startAglFt: 3.77, eye: [16.98, 0.51, 1.28], chaseRange: 60,
    lights: [
      ['navRed', -4.8, 17.4, 0.9], ['navGreen', -4.8, -17.4, 0.9], ['tail', -19.4, 0, 1.0],
      ['beacon', -2, 0, 2.0], ['beacon', -1, 0, -1.85],
      ['strobe', -4.9, 17.5, 0.9], ['strobe', -4.9, -17.5, 0.9], ['strobe', -19.5, 0, 1.0],
      ['landing', 1.0, 3.2, -0.8], ['landing', 1.0, -3.2, -0.8], ['taxi', 15.5, 0, -1.9],
    ],
    beams: [
      { kind: 'landing', at: [1.0, 3.2, -0.8], dir: [1, 0.02, -0.035], range: 600, half: 11 },
      { kind: 'landing', at: [1.0, -3.2, -0.8], dir: [1, -0.02, -0.035], range: 600, half: 11 },
      { kind: 'taxi', at: [15.5, 0, -1.9], dir: [1, 0, -0.09], range: 140, half: 24 },
    ],
    flaps: jetFlaps([0, 1, 2, 5, 10, 15, 25, 30, 40], 40), vr: 145, vref: 140, vmo: 340, flare: { p: 3, i: 2, kd: 0.02 },
    credit: 'Model: FlightGear 737-800YV (GPL-2.0). Flight model: JSBSim 737.',
  },
  {
    id: 'A320', name: 'Airbus A320', maker: 'Airbus', kind: 'jet', engines: 2,
    files: ['aircraft/A320/A320.xml', 'engine/CFM56_5.xml', 'engine/direct.xml'],
    modelOffset: [0, 1.723, -1.831], startAglFt: 8.6, eye: [16.19, 0.45, 1.4], chaseRange: 60,
    lights: [
      ['navRed', -4.0, 17.4, 0.1], ['navGreen', -4.0, -17.4, 0.1], ['tail', -18.6, 0, 0.66],
      ['beacon', 0, 0, 1.2], ['beacon', 2, 0, -2.95],
      ['strobe', -4.1, 17.5, 0.1], ['strobe', -4.1, -17.5, 0.1], ['strobe', -18.7, 0, 0.66],
      ['landing', 2.1, 2.24, -1.58], ['landing', 2.1, -2.24, -1.58], ['taxi', 13.6, 0, -2.6],
    ],
    beams: [
      { kind: 'landing', at: [2.1, 2.24, -1.58], dir: [1, 0.02, -0.035], range: 600, half: 11 },
      { kind: 'landing', at: [2.1, -2.24, -1.58], dir: [1, -0.02, -0.035], range: 600, half: 11 },
      { kind: 'taxi', at: [13.6, 0, -2.6], dir: [1, 0, -0.09], range: 140, half: 24 },
    ],
    flaps: [{ label: '0', norm: 0 }, { label: '1', norm: 0.25 }, { label: '2', norm: 0.5 }, { label: '3', norm: 0.75 }, { label: 'FULL', norm: 1 }],
    vr: 145, vref: 135, vmo: 350, flare: { p: 4, i: 8, kd: 0.01 },
    credit: 'Model: FlightGear A320-family (GPL-2.0). Flight model: JSBSim A320.',
  },
  {
    id: 'c172p', name: 'Cessna 172P', maker: 'Cessna', kind: 'piston', engines: 1,
    files: ['aircraft/c172p/c172p.xml', 'engine/eng_io320.xml', 'engine/prop_75in2f.xml'],
    modelOffset: [0, -0.042, 0.134], startAglFt: 4.43, eye: [-0.4, 0.26, 0.36], chaseRange: 18,
    lights: [
      ['navRed', -0.15, 5.6, 0.5], ['navGreen', -0.15, -5.6, 0.5], ['tail', -6.05, 0, 0.98],
      ['beacon', -5.6, 0, 1.95], ['strobe', -0.2, 5.65, 0.5], ['strobe', -0.2, -5.65, 0.5],
      ['landing', 0.45, 2.4, 0.4], ['taxi', 0.45, 2.6, 0.4],
    ],
    beams: [
      { kind: 'landing', at: [0.45, 2.4, 0.4], dir: [1, 0, -0.05], range: 350, half: 12 },
      { kind: 'taxi', at: [0.45, 2.6, 0.4], dir: [1, 0, -0.09], range: 90, half: 26 },
    ],
    flaps: [{ label: '0', norm: 0 }, { label: '10', norm: 1 / 3 }, { label: '20', norm: 2 / 3 }, { label: '30', norm: 1 }],
    vr: 55, vref: 65, vmo: 163, flare: { p: 2, i: 2, kd: 0 },
    credit: 'Model: FlightGear c172p-team (GPL-2.0). Flight model: JSBSim c172p.',
  },
];

export const aircraftById = (id: string) => AIRCRAFT.find((a) => a.id === id) ?? AIRCRAFT[0];
