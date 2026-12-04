import { createContext, useContext, useLayoutEffect, useRef, useState } from "react";

/** Below this container width the viewer lays out for a phone: one region at a time, denser rows, larger touch targets. */
export const COMPACT_BELOW_PX = 640;

const CompactContext = createContext(false);
export const CompactProvider = CompactContext.Provider;

/** Whether the viewer is narrow. Decided by the viewer's own width, so a narrow pane on a desktop counts too. */
export function useCompact(): boolean {
  return useContext(CompactContext);
}

/**
 * Tracks an element's width and reports whether it is narrow. Where ResizeObserver does not exist (jsdom) the layout stays wide,
 * which is what the existing tests expect.
 */
export function useContainerCompact<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const measure = (width: number) => setCompact(width > 0 && width < COMPACT_BELOW_PX);
    measure(element.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) =>
      measure(entries[0]?.contentRect.width ?? element.getBoundingClientRect().width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, compact] as const;
}
