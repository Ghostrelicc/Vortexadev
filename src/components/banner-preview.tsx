import { useMemo, useState } from "react";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { looksLikeHtml, sanitizeBannerHtml } from "@/lib/banner-html";

/**
 * Live banner preview.
 *
 * The template is HTML (that is what SSH clients like HTTP Injector render),
 * so the preview renders it instead of printing the markup: seeing the tags
 * told the admin nothing about the result. Markup is passed through an
 * allow-list sanitiser first, and a "Source" toggle keeps the raw text one
 * click away for editing.
 */
export function BannerPreview({ label, text }: { label: string; text: string }) {
  const [mode, setMode] = useState<"rendered" | "source">("rendered");
  const html = useMemo(() => sanitizeBannerHtml(text), [text]);
  const isHtml = looksLikeHtml(text);
  const showRendered = mode === "rendered" && isHtml;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs">{label}</Label>
        {isHtml && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 px-2 text-xs"
            onClick={() => setMode(showRendered ? "source" : "rendered")}
          >
            {showRendered ? "View source" : "View rendered"}
          </Button>
        )}
      </div>
      {showRendered ? (
        <div
          className="max-h-64 overflow-auto rounded-md border border-border/60 bg-background p-3 text-sm"
          // Sanitised above: script/style/iframe and every event handler and
          // javascript:/data: URL are stripped before this point.
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <pre className="mono max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border/60 bg-background p-3 text-xs">
          {text || "— nothing to preview —"}
        </pre>
      )}
    </div>
  );
}
