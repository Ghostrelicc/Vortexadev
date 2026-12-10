// One transport for every usage purge / reset call.
//
// The panel used to send these as `DELETE /api/public/node-heartbeat` with a
// JSON body. Reverse proxies (and the published front door) answer
// 400 Bad Request to a DELETE that carries a body, so deletes and resets never
// reached the server ledger. POST the alias first and only fall back to the
// legacy DELETE when the alias is not deployed.

export async function purgeRequest(body: unknown): Promise<Response> {
  const payload = JSON.stringify(body);
  const send = (url: string, method: string) =>
    fetch(url, {
      method,
      headers: { "content-type": "application/json" },
      credentials: "include",
      body: payload,
    });
  let res = await send("/api/public/usage-reset", "POST");
  if (res.status === 404 || res.status === 405 || res.status === 501) {
    res = await send("/api/public/node-heartbeat", "DELETE");
  }
  return res;
}
