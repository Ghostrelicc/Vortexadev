import { expect, it } from "vitest";
import { createServer, request } from "node:https";
import "reflect-metadata";
import { X509CertificateGenerator } from "@peculiar/x509";
import { webcrypto } from "node:crypto";
import { PinnedHttpsAgent } from "./pinned-https-agent.server";
import { pemToDer, certFingerprints } from "./node-cert-fingerprint";

it("sends zero HTTP requests to a wrong certificate and safely reuses pinned connections", async () => {
  const crypto = webcrypto as unknown as Crypto;
  const keys = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: "SHA-256" }, true, ["sign","verify"]);
  const cert = await X509CertificateGenerator.createSelfSigned({ name: "CN=localhost", keys, signingAlgorithm: {name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"}, notBefore:new Date(Date.now()-1000),notAfter:new Date(Date.now()+60000) }, crypto);
  const pk = Buffer.from(await crypto.subtle.exportKey("pkcs8", keys.privateKey));
  const key = `-----BEGIN PRIVATE KEY-----\n${pk.toString("base64").match(/.{1,64}/g)?.join("\n")}\n-----END PRIVATE KEY-----`;
  const der = pemToDer(cert.toString("pem"));
  if (!der) throw new Error("missing test certificate");
  let requests = 0;
  let connections = 0;
  const server = createServer({ cert:cert.toString("pem"), key }, (_req, res) => {requests++;res.end("ok");});
  server.on("secureConnection", () => connections++);
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("missing test port");
  const good = new PinnedHttpsAgent(certFingerprints(der)[0], {});
  const bad = new PinnedHttpsAgent("0".repeat(64), {});
  const call = (agent: PinnedHttpsAgent) => new Promise<string>((resolve,reject) => {
    const req=request({host:"127.0.0.1",port:address.port,method:"POST",agent,headers:{Authorization:"Bearer fictional-secret"}},res=>{res.resume();res.on("end",()=>resolve("ok"));});
    req.on("error",reject);req.end("fictional-account-password");
  });
  try {
    await expect(call(bad)).rejects.toThrow("fingerprint mismatch");
    expect(requests).toBe(0);
    await call(good);await call(good);
    expect(requests).toBe(2);
    expect(connections).toBe(1); // only the trusted peer completes and is reused
    await expect(call(bad)).rejects.toThrow("fingerprint mismatch");
    expect(requests).toBe(2);
  } finally {
    good.destroy();bad.destroy();
    await new Promise<void>(resolve=>server.close(()=>resolve()));
  }
},15000);