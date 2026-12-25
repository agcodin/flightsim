// Where the build finds its files and its live-data proxy. The tools run these modules in Node,
// where import.meta.env does not exist, so every read has a default.

/** URL of a file under public/, whatever path the site is served from. */
export const asset = (path: string) => (import.meta.env?.BASE_URL ?? '/') + path;

/**
 * Prefix of the proxy for the ADS-B and METAR APIs, which send no CORS headers. The dev server
 * provides one at /api. A static host has none, so this is empty there and live data stays off,
 * unless the build sets VITE_API_BASE.
 */
export const API: string = import.meta.env?.VITE_API_BASE ?? (import.meta.env?.DEV ? '/api' : '');
