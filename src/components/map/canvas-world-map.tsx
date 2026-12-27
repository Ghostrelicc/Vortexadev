// Canvas world map — real country geometry, country-clustered node markers,
// wheel zoom + drag pan.
//
// Lazy-loaded from global-infra-map.tsx, so the country geometry (world-atlas
// 110m, decoded in ./world-outline) lands in this async chunk and never in the
// initial bundle. Every country is drawn, with internal borders and coastlines
// as separate hairline passes for a proper cartographic look.

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { COUNTRY_RINGS, BORDER_LINES, COAST_LINES } from "./world-outline";


export interface CanvasMapNode {
  id: string;
  lat: number;
  lon: number;
  hex: string;
  countryCode: string;
  countryLabel: string;
  /** Node display name, e.g. "AMS01" — shown on the marker label. */
  label?: string;
  /** Country flag emoji, prefixed to the marker label. */
  flag?: string;
  /** Network operator (e.g. "AS15169"). Two nodes in the same city but on
   *  different ASNs are different infrastructure and are never merged. */
  asn?: string;
  glow: boolean;
}

export interface CanvasWorldMapCluster {
  label: string;
  ids: string[];
}

interface View { k: number; tx: number; ty: number }

const MIN_K = 1;
const MAX_K = 16;

function clampView(v: View, w: number, h: number): View {
  const k = Math.min(MAX_K, Math.max(MIN_K, v.k));
  return {
    k,
    tx: Math.min(0, Math.max(-(k - 1) * w, v.tx)),
    ty: Math.min(0, Math.max(-(k - 1) * h, v.ty)),
  };
}

/**
 * Equirectangular geometry is exactly 2:1. Stretching it to an arbitrary
 * container is what smeared the continents and turned the latitude lines into
 * horizontal stripes, so the map is letterboxed into the largest 2:1 rect that
 * fits and everything — geography, markers, hit-testing — is placed inside it.
 */
function mapFit(w: number, h: number) {
  const mw = Math.min(w, h * 2);
  const mh = mw / 2;
  return { mw, mh, ox: (w - mw) / 2, oy: (h - mh) / 2 };
}

function project(lon: number, lat: number, w: number, h: number): [number, number] {
  const { mw, mh, ox, oy } = mapFit(w, h);
  return [ox + ((lon + 180) / 360) * mw, oy + ((90 - lat) / 180) * mh];
}

interface Cluster {
  x: number; y: number; count: number; label: string; ids: string[]; hex: string; glow: boolean;
}

export interface CanvasWorldMapHandle {
  zoomBy: (factor: number) => void;
  reset: () => void;
}

const CanvasWorldMap = forwardRef<CanvasWorldMapHandle, {
  nodes: CanvasMapNode[];
  clustering: boolean;
  onSelect: (cluster: CanvasWorldMapCluster) => void;
  onHover: (info: { id: string; label: string; count: number; x: number; y: number } | null) => void;
  /** Node ids currently open in the detail panel — drawn with a selection ring. */
  selectedIds?: string[];
  className?: string;
}>(function CanvasWorldMap({ nodes, clustering, onSelect, onHover, selectedIds, className }, ref) {

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<View>({ k: 1, tx: 0, ty: 0 });
  const sizeRef = useRef({ w: 960, h: 480 });
  const dragRef = useRef<{ x: number; y: number; tx: number; ty: number; moved: boolean } | null>(null);
  const rafRef = useRef(0);
  const dirtyRef = useRef(true);
  const clustersRef = useRef<Cluster[]>([]);
  const hoverIdxRef = useRef(-1);
  /** Selected node ids, kept in a ref so the draw loop reads them without
   *  re-subscribing its listeners. */
  const selectedRef = useRef<Set<string>>(new Set());
  /** Animation clock for the live pulse rings around online markers. */
  const clockRef = useRef(0);
  /**
   * Zoom factor and canvas size mirrored into React state. The draw loop reads
   * the refs (no re-render per frame), but clustering MUST recompute as you
   * zoom — reading `viewRef.current.k` from a useMemo dep never re-ran, which
   * is why two nodes in the same country stayed glued together no matter how
   * far you scrolled in.
   */
  const [zoomK, setZoomK] = useState(1);
  const [size, setSize] = useState({ w: 960, h: 480 });


  // Geometry precomputed once in unit (0..1) space, scaled at draw time.
  const toUnit = (paths: [number, number][][]) =>
    paths.map((path) =>
      path.map(([lon, lat]) => [(lon + 180) / 360, (90 - lat) / 180] as [number, number]),
    );
  const outlineUnit = useMemo(() => toUnit(COUNTRY_RINGS), []);
  const borderUnit = useMemo(() => toUnit(BORDER_LINES), []);
  const coastUnit = useMemo(() => toUnit(COAST_LINES), []);

  // Build clusters whenever the node list, clustering toggle or zoom changes.
  const clusters: Cluster[] = useMemo(() => {
    const { w, h } = size;
    const k = zoomK;
    const placed = nodes.map((n) => {
      const [x, y] = project(n.lon, n.lat, w, h);
      return { n, x, y };
    });
    const asCluster = (members: typeof placed): Cluster => {
      const x = members.reduce((a, m) => a + m.x, 0) / members.length;
      const y = members.reduce((a, m) => a + m.y, 0) / members.length;
      const first = members[0].n;
      const sameCountry = members.every((m) => m.n.countryCode === first.countryCode);
      // Poster style: flag + the node's own name for a single marker, flag +
      // the full country name + count once several nodes collapse together.
      const flag = first.flag ? `${first.flag} ` : "";
      const label = members.length === 1
        ? `${flag}${first.label || first.countryLabel || first.id}`
        : sameCountry && first.countryLabel
          ? `${flag}${first.countryLabel} (${members.length})`
          : `${members.length} nodes`;
      return {
        x, y, count: members.length, label,
        ids: members.map((m) => m.n.id),
        hex: members[0].n.hex,
        glow: members.some((m) => m.n.glow),
      };
    };

    /**
     * Two nodes in the same city share (or nearly share) coordinates, so even
     * fully zoomed in they'd draw on top of each other. Fan coincident markers
     * out on a small circle ("spiderfy") in world units so the on-screen gap
     * stays constant at any zoom, and every node stays individually hoverable.
     */
    const spread = (list: typeof placed): typeof placed => {
      const groups = new Map<string, typeof placed>();
      const snap = 12 / k; // world units == 12 screen px
      for (const p of list) {
        const key = `${Math.round(p.x / snap)}:${Math.round(p.y / snap)}`;
        const g = groups.get(key);
        if (g) g.push(p); else groups.set(key, [p]);
      }
      const out: typeof placed = [];
      for (const g of groups.values()) {
        if (g.length === 1) { out.push(g[0]); continue; }
        const r = (13 + g.length * 1.6) / k;
        g.forEach((p, i) => {
          const a = (i / g.length) * Math.PI * 2 - Math.PI / 2;
          out.push({ ...p, x: p.x + Math.cos(a) * r, y: p.y + Math.sin(a) * r });
        });
      }
      return out;
    };

    // Past this zoom the map is a regional view: stop bundling nodes and show
    // every one of them separately.
    const EXPLODE_K = 5;
    if (!clustering || k >= EXPLODE_K) {
      return spread(placed).map((p) => asCluster([p]));
    }
    const byCountry = k < 2.5;
    const grid = new Map<string, typeof placed>();
    const cell = 26 / k;
    for (const p of placed) {
      // ASN is part of the key: same country / same city but a different
      // network operator stays its own marker instead of being merged away.
      const asn = (p.n.asn || "").trim().toUpperCase() || p.n.id;
      const key = byCountry
        ? `${p.n.countryCode || "XX"}|${asn}`
        : `${Math.round(p.x / cell)}:${Math.round(p.y / cell)}|${asn}`;
      const list = grid.get(key);
      if (list) list.push(p); else grid.set(key, [p]);
    }
    return Array.from(grid.values()).map(asCluster);
  }, [nodes, clustering, zoomK, size]);

  useEffect(() => {
    clustersRef.current = clusters;
    dirtyRef.current = true;
  }, [clusters]);

  useEffect(() => {
    selectedRef.current = new Set(selectedIds ?? []);
    dirtyRef.current = true;
  }, [selectedIds]);


  const requestDraw = () => { dirtyRef.current = true; };
  /** Mirror the live zoom into state (quantized) so clustering recomputes. */
  const syncZoom = (k: number) => setZoomK((prev) => (Math.abs(prev - k) > 0.01 ? k : prev));

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(1, rect.width);
      const h = Math.max(1, rect.height);
      sizeRef.current = { w, h };
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      viewRef.current = clampView(viewRef.current, w, h);
      requestDraw();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);

    // Markers are drawn in SCREEN space (world coords pushed through the view
    // transform) so a pin keeps the same pixel size at every zoom level — the
    // behaviour people expect from Google/Mapbox. Only the geography scales.
    const toScreen = (x: number, y: number): [number, number] => {
      const v = viewRef.current;
      return [x * v.k + v.tx, y * v.k + v.ty];
    };

    const roundRect = (x: number, y: number, rw: number, rh: number, rad: number) => {
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.arcTo(x + rw, y, x + rw, y + rh, rad);
      ctx.arcTo(x + rw, y + rh, x, y + rh, rad);
      ctx.arcTo(x, y + rh, x, y, rad);
      ctx.arcTo(x, y, x + rw, y, rad);
      ctx.closePath();
    };

    const draw = () => {
      const { w, h } = sizeRef.current;
      const dpr = window.devicePixelRatio || 1;
      const v = viewRef.current;
      const t = clockRef.current;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // ---- ocean: deep vertical gradient + soft equatorial light -----------
      const ocean = ctx.createLinearGradient(0, 0, 0, h);
      ocean.addColorStop(0, "#12161c");
      ocean.addColorStop(0.5, "#0e1217");
      ocean.addColorStop(1, "#0a0d11");
      ctx.fillStyle = ocean;
      ctx.fillRect(0, 0, w, h);
      const halo = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.6);
      halo.addColorStop(0, "rgba(107, 158, 255, 0.16)");
      halo.addColorStop(1, "rgba(107, 158, 255, 0)");
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, w, h);

      ctx.save();
      ctx.translate(v.tx, v.ty);
      ctx.scale(v.k, v.k);

      // ---- landmass: one batched path for every country ring ---------------
      // Batching all rings into a single path means one fill call (and one
      // shadow pass) for ~4k points instead of hundreds of state changes.
      const { mw, mh, ox, oy } = mapFit(w, h);
      // Rings/lines that cross the antimeridian (Russia, Fiji, the Antarctic
      // closure) jump from lon +180 to -180 between two consecutive points. In
      // equirectangular pixels that is a straight dash across the whole map —
      // the stray horizontal lines. Break the subpath on any such jump.
      const WRAP = 0.5; // half the unit-x span == 180°
      const tracePaths = (paths: [number, number][][], close: boolean) => {
        ctx.beginPath();
        for (const path of paths) {
          let started = false;
          let prevU = 0;
          for (let i = 0; i < path.length; i++) {
            const u = path[i][0];
            const x = ox + u * mw;
            const y = oy + path[i][1] * mh;
            if (!started || Math.abs(u - prevU) > WRAP) {
              if (started && close) ctx.closePath();
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
            prevU = u;
          }
          if (started && close) ctx.closePath();
        }
      };

      const landFill = ctx.createLinearGradient(0, oy, 0, oy + mh);
      landFill.addColorStop(0, "#2a303a");
      landFill.addColorStop(1, "#222830");
      ctx.save();
      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 10 / v.k;
      ctx.shadowOffsetY = 2 / v.k;
      ctx.fillStyle = landFill;
      tracePaths(outlineUnit, true);
      ctx.fill();
      ctx.restore();

      // internal country borders — faint hairlines, so China/India/EU read as
      // distinct territories rather than one landmass
      ctx.strokeStyle = "rgba(160, 170, 186, 0.28)";
      ctx.lineWidth = 0.5 / v.k;
      tracePaths(borderUnit, false);
      ctx.stroke();

      // coastlines — brighter land/ocean edge
      ctx.strokeStyle = "rgba(107, 158, 255, 0.45)";
      ctx.lineWidth = 0.7 / v.k;
      tracePaths(coastUnit, false);
      ctx.stroke();

      ctx.restore();

      // ---- markers (screen space) -----------------------------------------
      const list = clustersRef.current;
      // Labels are placed greedily and any pill that would collide with an
      // already-placed one is dropped, so a dense region like Europe stays
      // readable instead of stacking unreadable text on itself.
      const labelRects: { x: number; y: number; w: number; h: number }[] = [];
      const fits = (x: number, y: number, rw: number, rh: number) =>
        !labelRects.some((b) => x < b.x + b.w + 3 && x + rw + 3 > b.x && y < b.y + b.h + 3 && y + rh + 3 > b.y);
      const hoverIdx = hoverIdxRef.current;
      const selected = selectedRef.current;
      ctx.lineJoin = "round";
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const [cx, cy] = toScreen(c.x, c.y);
        if (cx < -60 || cy < -60 || cx > w + 60 || cy > h + 60) continue;
        const many = c.count > 1;
        const isHover = i === hoverIdx;
        const isSel = c.ids.some((id) => selected.has(id));
        const r = (many ? 9 + Math.min(6, Math.log2(c.count) * 2.2) : 6) * (isHover ? 1.15 : 1);

        // ---- premium marker: pulse → halo → glass pin → specular -----------
        // live pulse — two staggered expanding rings on markers with an
        // online node, so the beacon reads as "live" rather than blinking
        if (c.glow) {
          for (let ring = 0; ring < 2; ring++) {
            const phase = ((t / 2000 + i * 0.13 + ring * 0.5) % 1);
            const ease = 1 - (1 - phase) * (1 - phase);
            ctx.globalAlpha = 0.3 * (1 - phase);
            ctx.beginPath();
            ctx.arc(cx, cy, r + ease * 22, 0, Math.PI * 2);
            ctx.strokeStyle = c.hex;
            ctx.lineWidth = 1.4;
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }

        // soft coloured halo (bloom)
        const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 3.4);
        glow.addColorStop(0, `${c.hex}66`);
        glow.addColorStop(0.45, `${c.hex}26`);
        glow.addColorStop(1, `${c.hex}00`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 3.4, 0, Math.PI * 2);
        ctx.fill();

        // selection ring
        if (isSel) {
          ctx.beginPath();
          ctx.arc(cx, cy, r + 6.5, 0, Math.PI * 2);
          ctx.strokeStyle = "#f1f5f9";
          ctx.globalAlpha = 0.9;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([3, 3]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }

        // dark seat under the pin so it lifts off the landmass
        ctx.save();
        ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
        ctx.shadowBlur = 8;
        ctx.shadowOffsetY = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = "#0e1217";
        ctx.fill();
        ctx.restore();

        // glass body: vertical gradient from a lifted tint to the base colour
        const body = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.45, r * 0.1, cx, cy, r);
        body.addColorStop(0, "rgba(231, 233, 237, 0.85)");
        body.addColorStop(0.32, `${c.hex}`);
        body.addColorStop(1, `${c.hex}`);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = body;
        ctx.fill();

        // crisp rim + inner hairline for that machined, premium edge
        ctx.lineWidth = isHover || isSel ? 2 : 1.3;
        ctx.strokeStyle = isHover || isSel ? "#f1f5f9" : "rgba(10, 11, 13, 0.9)";
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(1, r - 1.6), 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(241, 245, 249, 0.25)";
        ctx.lineWidth = 0.8;
        ctx.stroke();

        // specular highlight — tiny gloss dot, top-left
        if (!many) {
          ctx.beginPath();
          ctx.ellipse(cx - r * 0.3, cy - r * 0.38, r * 0.34, r * 0.24, -0.5, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(241, 245, 249, 0.70)";
          ctx.fill();
        }


        // count inside a cluster bubble
        if (many) {
          ctx.fillStyle = "#141a22";
          ctx.font = "700 10px ui-sans-serif, system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(String(c.count), cx, cy + 0.5);
          ctx.textBaseline = "alphabetic";
        }

        // label pill above the marker — dropped when it would overlap another
        // A grouped marker already shows its count in the bubble; its label
        // only appears on hover/selection so a dense region stays clean.
        const wantsLabel = isHover || isSel || (!many && (v.k > 1.6 || list.length <= 24));
        if (wantsLabel) {
          ctx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
          const tw = ctx.measureText(c.label).width;
          const pw = tw + 14;
          const ph = 18;
          const px = cx - pw / 2;
          let py = cy - r - ph - 6;
          // hovered/selected pills always win; others yield to whatever is there
          if (!(isHover || isSel)) {
            if (!fits(px, py, pw, ph)) py = cy + r + 6;
            if (!fits(px, py, pw, ph)) { ctx.textBaseline = "alphabetic"; continue; }
          }
          labelRects.push({ x: px, y: py, w: pw, h: ph });
          ctx.fillStyle = isHover || isSel ? "rgba(30, 36, 46, 0.95)" : "rgba(22, 27, 34, 0.82)";
          roundRect(px, py, pw, ph, 8);
          ctx.fill();
          ctx.strokeStyle = isHover || isSel ? `${c.hex}cc` : "rgba(130, 140, 155, 0.45)";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = "#e7e9ed";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(c.label, cx, py + ph / 2 + 0.5);
          ctx.textBaseline = "alphabetic";
        }
      }

      // ---- scale bar -------------------------------------------------------
      // 1 screen px = (360 / (w * k)) degrees of longitude → km at the equator.
      const barPx = 88;
      const degPerPx = 360 / (w * v.k);
      const km = Math.round(barPx * degPerPx * 111);
      const bx = 14;
      const by = h - 16;
      ctx.strokeStyle = "rgba(214, 220, 230, 0.7)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx, by - 4); ctx.lineTo(bx, by);
      ctx.lineTo(bx + barPx, by); ctx.lineTo(bx + barPx, by - 4);
      ctx.stroke();
      ctx.fillStyle = "rgba(214, 220, 230, 0.8)";
      ctx.font = "600 9px ui-sans-serif, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(km >= 1000 ? `${Math.round(km / 100) / 10}k km` : `${km} km`, bx + barPx + 6, by);
    };

    const loop = (now: number) => {
      clockRef.current = now;
      // Redraw every frame only while something is animating (a live pulse);
      // otherwise stay dirty-driven so an idle map costs nothing.
      const animating = clustersRef.current.some((c) => c.glow);
      if (dirtyRef.current || animating) { dirtyRef.current = false; draw(); }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);


    const hitTest = (px: number, py: number): number => {
      // Markers are screen-space now, so hit radii are screen pixels too —
      // hitting a pin no longer gets harder as you zoom out.
      const list = clustersRef.current;
      let best = -1; let bestD = Infinity;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        const [cx, cy] = toScreen(c.x, c.y);
        const r = c.count > 1 ? 16 : 11;
        const d = (cx - px) ** 2 + (cy - py) ** 2;
        if (d <= r * r && d < bestD) { bestD = d; best = i; }
      }
      return best;
    };


    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 16;
      else if (e.deltaMode === 2) dy *= 100;
      const pinch = e.ctrlKey;
      const factor = Math.exp(-dy * (pinch ? 0.006 : 0.0015));
      const v = viewRef.current;
      const nextK = Math.min(MAX_K, Math.max(MIN_K, v.k * factor));
      const k = nextK / v.k;
      const next = clampView(
        { k: nextK, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k },
        sizeRef.current.w, sizeRef.current.h,
      );
      viewRef.current = next;
      syncZoom(next.k);
      requestDraw();
    };

    const onPointerDown = (e: PointerEvent) => {
      dragRef.current = { x: e.clientX, y: e.clientY, tx: viewRef.current.tx, ty: viewRef.current.ty, moved: false };
      canvas.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const d = dragRef.current;
      if (d) {
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;
        if (d.moved) {
          viewRef.current = clampView({ k: viewRef.current.k, tx: d.tx + dx, ty: d.ty + dy }, sizeRef.current.w, sizeRef.current.h);
          requestDraw();
          onHover(null);
          hoverIdxRef.current = -1;
          return;
        }
      }
      const idx = hitTest(px, py);
      // Pointer cursor over a marker, grab cursor over open water.
      canvas.style.cursor = idx >= 0 ? "pointer" : "grab";
      if (idx !== hoverIdxRef.current) {

        hoverIdxRef.current = idx;
        requestDraw();
      }
      if (idx >= 0) {
        const c = clustersRef.current[idx];
        onHover({ id: c.ids[0], label: c.label, count: c.count, x: px, y: py });
      } else {
        onHover(null);
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      canvas.releasePointerCapture(e.pointerId);
      if (d && !d.moved) {
        const rect = canvas.getBoundingClientRect();
        const idx = hitTest(e.clientX - rect.left, e.clientY - rect.top);
        if (idx >= 0) {
          const c = clustersRef.current[idx];
          onSelect({ label: c.label, ids: c.ids });
        }
      }
    };
    const onPointerLeave = () => { dragRef.current = null; onHover(null); hoverIdxRef.current = -1; requestDraw(); };
    const onDblClick = () => { viewRef.current = { k: 1, tx: 0, ty: 0 }; syncZoom(1); requestDraw(); };

    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointerleave", onPointerLeave);
    canvas.addEventListener("dblclick", onDblClick);

    return () => {
      cancelAnimationFrame(rafRef.current);
      ro.disconnect();
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("dblclick", onDblClick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // API for external zoom buttons / reset, exposed via data attributes read by parent through ref callbacks would
  // be overkill here — parent instead drives zoom by dispatching synthetic wheel-like view changes via exported ref.
  useImperativeHandle(ref, () => ({
    zoomBy: (factor: number) => {
      const { w, h } = sizeRef.current;
      const v = viewRef.current;
      const cx = (w / 2 - v.tx) / v.k;
      const cy = (h / 2 - v.ty) / v.k;
      const k = Math.min(MAX_K, Math.max(MIN_K, v.k * factor));
      viewRef.current = clampView({ k, tx: w / 2 - cx * k, ty: h / 2 - cy * k }, w, h);
      syncZoom(viewRef.current.k);
      requestDraw();
    },
    reset: () => {
      viewRef.current = { k: 1, tx: 0, ty: 0 };
      syncZoom(1);
      requestDraw();
    },
  }), []);

  return (
    <div ref={wrapRef} className={className}>
      <canvas ref={canvasRef} className="block h-full w-full cursor-grab touch-none active:cursor-grabbing" />
    </div>
  );
});

export default CanvasWorldMap;
