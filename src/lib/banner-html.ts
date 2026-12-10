// Minimal allow-list sanitiser for the SSH banner live preview.
//
// The banner template is HTML that SSH clients render, so the preview has to
// render it too — showing the raw markup (what the preview used to do) tells
// the admin nothing about how the banner will actually look. Rendering
// untrusted-ish markup in the panel needs a gate, so this strips everything
// that could execute: script/style/iframe/object nodes, every event handler
// attribute, and any javascript:/data: URL. Only presentational tags and a
// tiny set of attributes survive.

const ALLOWED_TAGS = new Set([
  "div", "span", "b", "strong", "i", "em", "u", "s", "br", "hr", "p",
  "pre", "code", "small", "big", "font", "center", "ul", "ol", "li",
  "table", "thead", "tbody", "tr", "td", "th", "h1", "h2", "h3", "h4",
  "h5", "h6", "blockquote",
]);

const ALLOWED_ATTRS = new Set(["style", "color", "size", "face", "align", "class"]);

/** True when the string carries markup worth rendering as HTML. */
export function looksLikeHtml(text: string): boolean {
  return /<\s*[a-zA-Z][^>]*>/.test(text || "");
}

/** Sanitised HTML, safe to hand to dangerouslySetInnerHTML. */
export function sanitizeBannerHtml(input: string): string {
  const src = String(input ?? "");
  if (typeof window === "undefined" || typeof window.DOMParser === "undefined") {
    // SSR / no DOM: fall back to fully escaped text rather than raw markup.
    return src
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  const doc = new DOMParser().parseFromString(`<div>${src}</div>`, "text/html");
  const root = doc.body.firstElementChild;
  if (!root) return "";

  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toLowerCase();
      if (!ALLOWED_TAGS.has(tag)) {
        // Keep the readable text, drop the element itself.
        child.replaceWith(doc.createTextNode(child.textContent ?? ""));
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();
        const value = attr.value || "";
        const dangerousUrl = /^\s*(javascript|data|vbscript):/i.test(value);
        if (!ALLOWED_ATTRS.has(name) || name.startsWith("on") || dangerousUrl) {
          child.removeAttribute(attr.name);
        }
      }
      walk(child);
    }
  };
  walk(root);
  return root.innerHTML;
}
