// Keeps the item the owner last acted on where it is on the screen while the
// page redraws around it: a refetch can add a change above it (an undo is
// itself a change) or drop an item above it, and the owner shouldn't lose
// their place. The browser's own scroll anchoring is off (the stylesheet sets
// `overflow-anchor: none`), since it would pin whatever lies below a card that
// shrinks once settled and move the card instead.
import { createContext, useCallback, useEffect, useLayoutEffect, useRef } from "react";

/** Holds an element, by id, in place on the screen from now on. */
export const HoldContext = createContext<(anchor: string) => void>(() => {});

export function useStayPut(): (anchor: string) => void {
  const held = useRef<string | null>(null);
  const top = useRef<number | null>(null);
  const measure = useCallback(() => {
    const element = held.current ? document.getElementById(held.current) : null;
    top.current = element ? element.getBoundingClientRect().top : null;
  }, []);
  // The owner scrolling moves the place to keep.
  useEffect(() => {
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [measure]);
  // After every redraw, before it is painted: put the held element back where it was.
  useLayoutEffect(() => {
    const element = held.current ? document.getElementById(held.current) : null;
    if (element && top.current !== null) {
      const moved = element.getBoundingClientRect().top - top.current;
      if (Math.abs(moved) >= 1) window.scrollBy({ top: moved, behavior: "instant" });
    }
    measure();
  });
  return useCallback(
    (anchor: string) => {
      held.current = anchor;
      measure();
    },
    [measure],
  );
}
