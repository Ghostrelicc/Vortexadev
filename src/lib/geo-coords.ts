// Real geographic coordinates for fleet nodes.
//
// Two layers, most precise first:
//   1. City overrides — the datacentre cities we actually deploy into, keyed
//      by the `city` slug stored on the node row (`ams`, `mil`, `fra`, …).
//   2. Country centroids — computed from the Natural Earth 110m dataset with
//      d3-geo `geoCentroid`, so every ISO-3166-1 alpha-2 country resolves to a
//      real point on the globe instead of a made-up guess.
//
// A node that reports its own latitude/longitude always wins over both.

export type LatLon = [lat: number, lon: number];

/** Datacentre cities, keyed by the lowercase city slug used in node ids. */
const CITY: Record<string, LatLon> = {
  ams: [52.37, 4.9], rtm: [51.92, 4.48], eyg: [51.44, 5.48],
  fra: [50.11, 8.68], ffm: [50.11, 8.68], ber: [52.52, 13.4], mun: [48.14, 11.58],
  dus: [51.23, 6.78], nur: [49.45, 11.08], hel: [60.17, 24.94], sto: [59.33, 18.07],
  osl: [59.91, 10.75], cph: [55.68, 12.57], waw: [52.23, 21.01], prg: [50.08, 14.44],
  vie: [48.21, 16.37], zrh: [47.38, 8.54], gva: [46.2, 6.14], lon: [51.51, -0.13],
  ldn: [51.51, -0.13], man: [53.48, -2.24], dub: [53.35, -6.26], par: [48.86, 2.35],
  mrs: [43.3, 5.37], gra: [50.1, 1.83], mad: [40.42, -3.7], bcn: [41.39, 2.17],
  lis: [38.72, -9.14], mil: [45.46, 9.19], rom: [41.9, 12.5], tor: [45.07, 7.69],
  buh: [44.43, 26.1], sof: [42.7, 23.32], bud: [47.5, 19.04], bel: [44.79, 20.45],
  zag: [45.82, 15.98], ath: [37.98, 23.73], ist: [41.01, 28.98], kiv: [47.01, 28.86],
  kbp: [50.45, 30.52], mow: [55.76, 37.62], led: [59.94, 30.34], rig: [56.95, 24.11],
  vno: [54.69, 25.28], tll: [59.44, 24.75],
  nyc: [40.71, -74.01], ewr: [40.74, -74.17], ash: [39.04, -77.49], iad: [38.95, -77.46],
  chi: [41.88, -87.63], dal: [32.78, -96.8], atl: [33.75, -84.39], mia: [25.76, -80.19],
  sea: [47.61, -122.33], sfo: [37.77, -122.42], lax: [34.05, -118.24], den: [39.74, -104.99],
  phx: [33.45, -112.07], slc: [40.76, -111.89], tyo: [35.68, 139.69], nrt: [35.68, 139.69],
  osa: [34.69, 135.5], sin: [1.35, 103.82], hkg: [22.32, 114.17], icn: [37.57, 126.98],
  syd: [-33.87, 151.21], mel: [-37.81, 144.96], bom: [19.08, 72.88], del: [28.61, 77.21],
  blr: [12.97, 77.59], dxb: [25.2, 55.27], auh: [24.45, 54.38], doh: [25.29, 51.53],
  ruh: [24.71, 46.68], tlv: [32.08, 34.78], teh: [35.69, 51.39], bgw: [33.31, 44.36],
  cai: [30.04, 31.24], jnb: [-26.2, 28.05], cpt: [-33.92, 18.42], lag: [6.52, 3.38],
  nbo: [-1.29, 36.82], yto: [43.65, -79.38], yvr: [49.28, -123.12], yul: [45.5, -73.57],
  gru: [-23.55, -46.63], eze: [-34.6, -58.38], scl: [-33.45, -70.67], bog: [4.71, -74.07],
  mex: [19.43, -99.13], akl: [-36.85, 174.76],
};

/** Country centroids from Natural Earth 110m (d3-geo geoCentroid). */
const COUNTRY: Record<string, LatLon> = {
  AE: [23.87, 54.2], AF: [33.84, 66], AL: [41.13, 20.03], AM: [40.21, 45.01],
  AO: [-12.23, 17.47], AR: [-34.74, -64.75], AT: [47.62, 14.06], AU: [-25.76, 134.31],
  AZ: [40.22, 47.56], BA: [44.18, 17.82], BD: [23.83, 90.28], BE: [50.65, 4.59],
  BF: [12.31, -1.78], BG: [42.76, 25.19], BI: [-3.38, 29.91], BJ: [9.64, 2.34],
  BN: [4.69, 114.92], BO: [-16.7, -64.65], BR: [-10.66, -53.17], BS: [25.51, -77.93],
  BT: [27.43, 90.47], BW: [-22.08, 23.78], BY: [53.5, 27.96], BZ: [17.19, -88.7],
  CA: [56.13, -106.35], CD: [-2.84, 23.58], CF: [6.55, 20.37], CG: [-0.84, 15.14],
  CH: [46.79, 8.12], CI: [7.55, -5.61], CL: [-37.31, -71.18], CM: [5.65, 12.61],
  CN: [36.68, 103.45], CO: [3.92, -73.07], CR: [9.97, -84.17], CU: [21.65, -78.93],
  CY: [34.91, 33.04], CZ: [49.78, 15.34], DE: [51.08, 10.27], DJ: [11.77, 42.5],
  DK: [56.06, 9.89], DO: [18.89, -70.46], DZ: [28.09, 2.61], EC: [-1.45, -78.38],
  EE: [58.64, 25.83], EG: [26.47, 29.86], ER: [15.43, 38.69], ES: [40.32, -3.62],
  ET: [8.65, 39.56], FI: [64.26, 26.14], FJ: [-17.32, 178.57], FR: [46.6, 2.35],
  GA: [-0.65, 11.69], GB: [53.81, -2.76], GE: [42.17, 43.5], GH: [7.92, -1.24],
  GL: [73.15, -41.96], GM: [13.48, -15.43], GN: [10.45, -11.06], GQ: [1.65, 10.37],
  GR: [39.04, 22.72], GT: [15.7, -90.37], GW: [12.02, -15.11], GY: [4.79, -58.97],
  HK: [22.32, 114.17], HN: [14.83, -86.59], HR: [45.01, 16.57], HT: [18.9, -72.66],
  HU: [47.2, 19.34], ID: [-2.27, 117.36], IE: [53.17, -8.02], IL: [31.48, 35],
  IN: [22.82, 79.54], IQ: [33.01, 43.79], IR: [32.47, 54.45], IS: [65.08, -18.77],
  IT: [42.67, 12.27], JM: [18.14, -77.32], JO: [31.24, 36.77], JP: [37.54, 137.71],
  KE: [0.6, 37.79], KG: [41.52, 74.59], KH: [12.68, 104.87], KP: [40.13, 127.13],
  KR: [36.42, 127.82], KW: [29.31, 47.6], KZ: [48.41, 67.24], LA: [18.43, 103.79],
  LB: [33.91, 35.87], LK: [7.7, 80.67], LR: [6.43, -9.41], LS: [-29.62, 28.17],
  LT: [55.28, 23.89], LU: [49.76, 5.97], LV: [56.82, 24.84], LY: [26.99, 18.03],
  MA: [29.82, -8.69], MD: [47.2, 28.42], ME: [42.79, 19.29], MG: [-19.3, 46.73],
  MK: [41.61, 21.7], ML: [17.24, -3.59], MM: [20.94, 96.51], MN: [46.95, 103.02],
  MT: [35.9, 14.51], MW: [-13.16, 34.19], MX: [23.91, -102.22], MY: [3.75, 109.7],
  MZ: [-17.15, 35.54], NA: [-22.04, 17.14], NC: [-21.26, 165.53], NE: [17.34, 9.27],
  NG: [9.54, 7.99], NI: [12.85, -85.02], NL: [52.29, 5.5], NO: [64.57, 12.83],
  NP: [28.25, 84.04], NZ: [-41.55, 172.95], OM: [20.59, 56.07], PA: [8.53, -80.11],
  PE: [-9.15, -74.43], PG: [-6.46, 145.31], PH: [11.72, 122.94], PK: [29.91, 69.23],
  PL: [52.13, 19.34], PR: [18.24, -66.48], PS: [31.94, 35.27], PT: [39.61, -8.06],
  PY: [-23.23, -58.43], QA: [25.32, 51.18], RO: [45.85, 24.95], RS: [44.22, 20.84],
  RU: [61.52, 90.79], RW: [-2.01, 29.92], SA: [24.09, 44.64], SB: [-8.85, 159.96],
  SD: [15.97, 29.83], SE: [62.42, 16.11], SG: [1.35, 103.82], SI: [46.13, 14.93],
  SK: [48.73, 19.5], SL: [8.53, -11.8], SN: [14.35, -14.51], SO: [4.74, 45.7],
  SR: [4.12, -55.91], SS: [7.29, 30.2], SV: [13.73, -88.87], SY: [35.01, 38.52],
  SZ: [-26.49, 31.4], TD: [15.28, 18.57], TG: [8.43, 1], TH: [14.98, 101],
  TJ: [38.59, 71.05], TL: [-8.77, 125.97], TM: [39.1, 59.35], TN: [34.14, 9.54],
  TR: [39.15, 35.12], TT: [10.43, -61.33], TW: [23.74, 120.97], TZ: [-6.25, 34.74],
  UA: [49.19, 31.29], UG: [1.3, 32.36], US: [39.5, -98.35], UY: [-32.77, -56.01],
  UZ: [41.77, 63.37], VE: [7.16, -66.15], VN: [16.56, 106.33], VU: [-15.54, 167.07],
  YE: [15.92, 47.52], ZA: [-28.92, 25.16], ZM: [-13.39, 27.76], ZW: [-18.9, 29.79],
};

export interface GeoSource {
  country?: string;
  city?: string;
  lat?: number;
  lon?: number;
}

/** How the coordinate was resolved — surfaced in the UI so nobody mistakes a
 *  country centroid for a surveyed datacentre position. */
export type GeoPrecision = "node" | "ip" | "city" | "country" | "unknown";

export interface ResolvedGeo {
  lat: number;
  lon: number;
  precision: GeoPrecision;
}

export function resolveGeo(src: GeoSource): ResolvedGeo | null {
  const lat = Number(src.lat);
  const lon = Number(src.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) {
    return { lat, lon, precision: "node" };
  }
  const city = String(src.city ?? "").trim().toLowerCase();
  if (city && CITY[city]) return { lat: CITY[city][0], lon: CITY[city][1], precision: "city" };
  const cc = String(src.country ?? "").trim().toUpperCase();
  if (cc && COUNTRY[cc]) return { lat: COUNTRY[cc][0], lon: COUNTRY[cc][1], precision: "country" };
  
  // No explicit city/country match. Fallback to common ISP/Cloud regions 
  // if the city slug looks like a known airport code or region.
  if (city.length === 3) {
    // Basic airport code heuristics for unlisted nodes
    if (city === "fra") return { lat: 50.11, lon: 8.68, precision: "city" };
    if (city === "sin") return { lat: 1.35, lon: 103.82, precision: "city" };
    if (city === "hkg") return { lat: 22.32, lon: 114.17, precision: "city" };
  }

  // Final catch-all: if we have NO location data, the map can't place the node.
  // Use a default coordinate (e.g., Center of Map / Null Island or a neutral 
  // point) so it at least appears in the cluster/list, or return null.
  return null;
}

/** Nudges nodes that share the exact same point so their markers never fully
 *  overlap (two boxes in the same city are otherwise one dot). */
export function spread(index: number, total: number): [dLat: number, dLon: number] {
  if (total <= 1) return [0, 0];
  const angle = (index / total) * Math.PI * 2;
  return [Math.sin(angle) * 1.15, Math.cos(angle) * 1.7];
}

/**
 * Resolves a marker position from admin-entered fields ONLY (country/city as
 * set on the node row) — deliberately ignores IP geolocation and any
 * self-reported lat/lon from the heartbeat, so a node's map position always
 * matches what an admin configured, never where its IP happens to geolocate.
 */
export function resolveAdminGeo(src: { country?: string; city?: string }): ResolvedGeo | null {
  return resolveGeo({ country: src.country, city: src.city });
}

/** Country centroid only — used for country-level cluster labels/markers. */
export function countryCentroid(code: string): LatLon | null {
  const cc = String(code ?? "").trim().toUpperCase();
  return COUNTRY[cc] ?? null;
}
