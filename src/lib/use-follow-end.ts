"use client";

import { useCallback, useRef, type UIEvent } from "react";

type Scroller = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;

/** Whether a scrolling list is at its end (within a line or two). */
export const atEnd = (el: Scroller): boolean => el.scrollHeight - el.scrollTop - el.clientHeight < 40;

/**
 * Keeps `el` at its end while `stick.current` holds: at once, and whenever its content changes (lines added, a line's text growing).
 * Returns the stop.
 */
export function followEnd(el: Scroller & Node, stick: { current: boolean }): () => void {
  el.scrollTop = el.scrollHeight;
  const follow = new MutationObserver(() => {
    if (stick.current) el.scrollTop = el.scrollHeight;
  });
  follow.observe(el, { childList: true, subtree: true, characterData: true });
  return () => follow.disconnect();
}

/**
 * A scrolling list that follows its end, like a log being tailed: at its newest when it appears, and kept there as lines come — unless
 * you scrolled up to read (back at the end, it follows again). Give the scrolling element `ref={attach}` and `onScroll`. Any list of
 * live output (an agent's steps, a session's conversation) uses this one.
 */
export function useFollowEnd<T extends HTMLElement>() {
  const stick = useRef(true);
  // (a callback ref: the list may appear later than the component — "Nothing yet" first — and is followed from when it does)
  const attach = useCallback((el: T | null) => {
    if (!el) return;
    stick.current = true;
    return followEnd(el, stick);
  }, []);
  const onScroll = useCallback((e: UIEvent<T>) => {
    stick.current = atEnd(e.currentTarget);
  }, []);
  return { attach, onScroll };
}
