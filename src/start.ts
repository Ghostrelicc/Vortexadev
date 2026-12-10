import { createStart, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// Never let a CDN, proxy or browser keep an HTML shell around: the shell
// references hashed asset URLs, so a stale document after a deploy loads code
// that no longer exists. Assets themselves stay cacheable (they are hashed).
const noStoreHtmlMiddleware = createMiddleware().server(async ({ next }) => {
  const result = await next();
  const response = (result as { response?: Response }).response ?? (result as unknown as Response);
  if (response instanceof Response) {
    const type = response.headers.get("content-type") || "";
    if (type.includes("text/html")) {
      response.headers.set("cache-control", "no-store, no-cache, must-revalidate, max-age=0");
      response.headers.set("pragma", "no-cache");
      response.headers.set("expires", "0");
      response.headers.delete("etag");
      response.headers.set("cdn-cache-control", "no-store");
    }
  }
  return result;
});

export const startInstance = createStart(() => ({
  requestMiddleware: [errorMiddleware, noStoreHtmlMiddleware],
}));
