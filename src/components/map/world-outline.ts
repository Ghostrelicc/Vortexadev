// Real country geometry, not a hand-drawn approximation.
//
// world-atlas' 110m TopoJSON (~100 kB, already a dependency for the poster
// export) gives every sovereign country — China, India, Indonesia, the whole
// island set — instead of the five blobby continent outlines this file used to
// hold. It is decoded once at module load into flat lon/lat rings so the canvas
// draw loop never touches TopoJSON at frame time.
//
// This module is only ever reached through the lazily-imported canvas map, so
// the geometry lands in that async chunk and never in the initial bundle.

import { feature, mesh } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import type { Feature, MultiPolygon, Polygon, MultiLineString } from "geojson";
import topoRaw from "world-atlas/countries-110m.json";

export type LonLat = [lon: number, lat: number];

const topo = topoRaw as unknown as Topology<{ countries: GeometryCollection }>;

/** Every country polygon ring, in lon/lat. Filled to form the landmass. */
export const COUNTRY_RINGS: LonLat[][] = (() => {
  const collection = feature(topo, topo.objects.countries) as unknown as {
    features: Feature<Polygon | MultiPolygon>[];
  };
  const rings: LonLat[][] = [];
  for (const f of collection.features) {
    const geom = f.geometry;
    if (!geom) continue;
    const polys: Polygon["coordinates"][] =
      geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
    for (const poly of polys) {
      for (const ring of poly) {
        if (ring.length > 2) rings.push(ring as LonLat[]);
      }
    }
  }
  return rings;
})();

/** Internal country borders (shared edges only) — drawn as hairlines. */
export const BORDER_LINES: LonLat[][] = (() => {
  const m = mesh(topo, topo.objects.countries, (a, b) => a !== b) as MultiLineString;
  return (m.coordinates as LonLat[][]).filter((line) => line.length > 1);
})();

/** Coastlines (edges belonging to a single country) — a crisp land/ocean edge. */
export const COAST_LINES: LonLat[][] = (() => {
  const m = mesh(topo, topo.objects.countries, (a, b) => a === b) as MultiLineString;
  return (m.coordinates as LonLat[][]).filter((line) => line.length > 1);
})();

/** Back-compat alias for the previous continent-outline export. */
export const WORLD_RINGS = COUNTRY_RINGS;

export const GRATICULE_LON = [-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150];
export const GRATICULE_LAT = [-60, -30, 0, 30, 60];
