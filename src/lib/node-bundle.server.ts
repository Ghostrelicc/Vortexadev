// Builds the node agent bundle (tar.gz) from the files that ship with THIS
// panel build. Historically the panel streamed the repo snapshot from GitHub,
// which silently broke "Update node" whenever NODE_AGENT_REPO was unset or the
// branch lagged behind the panel — the node kept running its old code and the
// version badge never moved. Serving the embedded copy makes the update always
// match the panel's own `node/VERSION`.

const raw = import.meta.glob("../../node/{agent,systemd,scripts}/**/*.{py,service,timer,sh,json}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const extra = import.meta.glob("../../node/{VERSION,requirements.txt,install.sh,uninstall.sh,render-config.sh}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Bundle-relative paths, e.g. `agent/main.py`, `systemd/x.service`, `VERSION`. */
function entries(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const [k, v] of Object.entries({ ...raw, ...extra })) {
    const at = k.indexOf("/node/");
    const rel = at >= 0 ? k.slice(at + "/node/".length) : k.replace(/^.*node\//, "");
    if (!rel || rel.includes("__pycache__")) continue;
    out.push([rel, v]);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}

export function bundleVersion(): string {
  const v = (entries().find(([p]) => p === "VERSION")?.[1] || "").trim().replace(/^v/i, "");
  return /^\d+\.\d+\.\d+/.test(v) ? v : "";
}

const enc = new TextEncoder();

function header(name: string, size: number, mode: string): Uint8Array {
  const h = new Uint8Array(512);
  const put = (s: string, off: number, len: number) => {
    const b = enc.encode(s.slice(0, len));
    h.set(b, off);
  };
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0") + "\0";
  put(name, 0, 100);
  put(oct(parseInt(mode, 8), 8), 100, 8);
  put(oct(0, 8), 108, 8);
  put(oct(0, 8), 116, 8);
  put(oct(size, 12), 124, 12);
  put(oct(Math.floor(Date.now() / 1000), 12), 136, 12);
  h.fill(32, 148, 156); // checksum placeholder = spaces
  h[156] = 0x30; // typeflag '0' regular file
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  let sum = 0;
  for (const b of h) sum += b;
  put(oct(sum, 8), 148, 8);
  return h;
}

/** Uncompressed tar of the node bundle. */
export function buildTar(): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const [name, text] of entries()) {
    const body = enc.encode(text);
    const mode = name.endsWith(".sh") ? "0755" : "0644";
    chunks.push(header(name, body.length, mode), body);
    const pad = (512 - (body.length % 512)) % 512;
    if (pad) chunks.push(new Uint8Array(pad));
  }
  chunks.push(new Uint8Array(1024)); // two zero blocks terminate the archive
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

/** Gzip the tar using the runtime's CompressionStream. */
export function gzipStream(tar: Uint8Array): ReadableStream<Uint8Array> {
  const src = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(tar); c.close(); },
  });
  return src.pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>);
}

export function fileCount(): number {
  return entries().length;
}
