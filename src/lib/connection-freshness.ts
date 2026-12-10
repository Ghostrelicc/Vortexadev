/** Silent-node grace shared by heartbeat presence and client-IP telemetry. */
export const CONNECTION_TTL_MS = 25_000;

/** How long an account stays online after a node last listed it.
 *
 *  Xray only lists a user in a beat when the access log or byte counters caught
 *  them during that ~4 s window, so a connected but quiet client is routinely
 *  missing from one or two beats in a row. The server snapshot and every
 *  browser surface MUST use this one value: when the browser dropped rows after
 *  8 s while the server kept them for 20 s, a connected account flipped
 *  offline → online every few seconds. */
export const PRESENCE_GRACE_MS = 20_000;
