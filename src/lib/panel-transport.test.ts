import { expect, it } from "vitest";
import { panelApiBase } from "./panel-transport";

it("never sends production panel data over HTTP", () => {
  expect(() => panelApiBase("http:", "panel.example.com", false)).toThrow("HTTPS");
  expect(() => panelApiBase("http:", "localhost", false)).toThrow("HTTPS");
  expect(panelApiBase("https:", "panel.example.com", false)).toBe("");
});
it("restricts plaintext development access to exact loopback names", () => {
  expect(panelApiBase("http:", "localhost", true)).toBe("http://localhost:8002");
  expect(() => panelApiBase("http:", "localhost.attacker.test", true)).toThrow("HTTPS");
  expect(panelApiBase("https:", "preview.lovable.app", true)).toBe("");
});