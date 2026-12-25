import type * as Cesium from 'cesium';
export interface LightSettings { signs: boolean; lights: 'auto' | 'on' | 'off'; groundLight: boolean; roads: boolean }
export function startAirportLights(o: {
  viewer: Cesium.Viewer; Cesium: typeof Cesium;
  getLLA: () => [number, number, number]; getGroundElevation: () => number; settings?: Partial<LightSettings>;
}): {
  settings: LightSettings; refresh: () => void; readonly night: number;
  setSpots(list: { pos: Cesium.Cartesian3; dir: Cesium.Cartesian3; range: number; cosHalf: number; color: [number, number, number] }[]): void;
};
export function lightQueries(lat: number, lon: number): { airport: string; roads: string };
