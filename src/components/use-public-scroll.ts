"use client";

import { usePathname } from "next/navigation";
import { useCallback, useLayoutEffect, useRef } from "react";

type Position = { left: number; top: number };
const scrollKey = "lhlPublicScrollKey";

export function usePublicScroll() {
  const pathname = usePathname();
  const previousPath = useRef(pathname);
  const entries = useRef(new Map<string, Position>());
  const currentEntry = useRef<{ url: string; key: string } | null>(null);
  const historyDestination = useRef<{ path: string; position?: Position } | null>(null);
  const frame = useRef(0);

  const remember = useCallback(() => {
    if (window.location.pathname.startsWith("/admin")) return;
    const url = window.location.href;
    const state = window.history.state;
    const key = state?.[scrollKey] ?? (currentEntry.current?.url === url ? currentEntry.current.key : crypto.randomUUID());
    if (state?.[scrollKey] !== key) window.history.replaceState({ ...state, [scrollKey]: key }, "");
    currentEntry.current = { url, key };
    entries.current.set(key, { left: window.scrollX, top: window.scrollY });
  }, []);

  useLayoutEffect(() => {
    remember();
    const onScroll = () => {
      if (!historyDestination.current) remember();
    };
    const onPopState = (event: PopStateEvent) => {
      cancelAnimationFrame(frame.current);
      if (window.location.pathname === previousPath.current) {
        historyDestination.current = null;
        return;
      }
      historyDestination.current = {
        path: window.location.pathname,
        position: entries.current.get(event.state?.[scrollKey]),
      };
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("popstate", onPopState);
    return () => {
      cancelAnimationFrame(frame.current);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("popstate", onPopState);
    };
  }, [remember]);

  useLayoutEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    const destination = historyDestination.current;
    historyDestination.current = null;
    cancelAnimationFrame(frame.current);
    if (pathname?.startsWith("/admin")) return;
    if (destination?.path === pathname) {
      if (destination.position) {
        const position = destination.position;
        // Run after the browser's own history/fragment restoration and Next's layout effects.
        frame.current = requestAnimationFrame(() => {
          window.scrollTo({ ...position, behavior: "instant" });
          remember();
        });
      }
    } else if (!window.location.hash) {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      remember();
    }
  }, [pathname, remember]);
}
