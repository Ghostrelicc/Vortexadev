import { Agent } from "node:https";
import { connect, type ConnectionOptions } from "node:tls";
import type { ClientRequestArgs } from "node:http";
import type { Duplex } from "node:stream";
import { certFingerprints } from "./node-cert-fingerprint";

/** Release a socket to HTTP only AFTER its TLS certificate matches the pin. */
export class PinnedHttpsAgent extends Agent {
  constructor(private readonly fingerprint: string, options: ConnectionOptions) {
    super({ ...options, keepAlive: true, keepAliveMsecs: 30000, maxSockets: 8, maxFreeSockets: 4 });
  }

  override createConnection(options: ClientRequestArgs, callback?: (error: Error | null, socket: Duplex) => void): undefined {
    const socket = connect({ ...options, rejectUnauthorized: false } as ConnectionOptions);
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      callback?.(error, socket);
    };
    socket.once("error", fail);
    socket.setTimeout(15000, () => fail(new Error("Node TLS handshake timed out")));
    socket.once("secureConnect", () => {
      const cert = socket.getPeerCertificate(true);
      if (!cert.raw) return fail(new Error("no peer certificate"));
      const candidates = certFingerprints(cert.raw);
      if (!candidates.includes(this.fingerprint.toLowerCase())) {
        const error = Object.assign(new Error("TLS fingerprint mismatch — node certificate changed"), {
          actualFingerprint: candidates[0], fingerprintCandidates: candidates,
        });
        return fail(error);
      }
      settled = true;
      socket.setTimeout(0);
      socket.removeListener("error", fail);
      callback?.(null, socket);
    });
    // Do not return the connecting socket: HTTP must not write credentials early.
    return undefined;
  }
}