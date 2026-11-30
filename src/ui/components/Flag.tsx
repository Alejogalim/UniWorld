import { cn } from "@/lib/utils";

interface FlagProps {
  /** ISO 3166-1 alpha-2 code, e.g. "EE". */
  code: string;
  className?: string;
}

/**
 * Circular 20px country disc from the bundled SVG set. Never an emoji flag.
 *
 * Every flag is its own SVG file, pulled in as a URL: the entry chunk carries only this name→URL
 * map (a few KB), and the WebView fetches just the flags that actually appear on screen. The SVGs
 * are crisp at any size and stay off the startup critical path (`loading="lazy"` keeps flags below
 * the fold unfetched). vite.config keeps these files out of the data-URL inliner so they stay
 * separate requests.
 */
const FLAG_URLS: Record<string, string> = {};
for (const [path, url] of Object.entries(
  import.meta.glob("@flags/*.svg", { eager: true, query: "?url", import: "default" }) as Record<string, string>,
)) {
  FLAG_URLS[path.slice(path.lastIndexOf("/") + 1, -".svg".length).toUpperCase()] = url;
}

/** Unknown codes fall back to a plain neutral disc. */
export function Flag({ code, className }: FlagProps) {
  const url = FLAG_URLS[code.toUpperCase()];

  return (
    <span
      className={cn(
        "inline-grid size-5 shrink-0 place-items-center overflow-hidden rounded-full ring-1 ring-foreground/10 ring-inset",
        className,
      )}
      aria-hidden="true"
    >
      {url ? (
        <img src={url} alt="" loading="lazy" decoding="async" draggable={false} className="size-full object-cover" />
      ) : (
        // Unknown code: a plain chart-grey disc without text (The Caps Rule: no raw code text).
        <span className="size-full bg-chart-grey/40" />
      )}
    </span>
  );
}
