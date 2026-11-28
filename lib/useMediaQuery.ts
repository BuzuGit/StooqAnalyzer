import { useSyncExternalStore } from 'react';

/** Below Tailwind's `md` breakpoint: a phone, or a very narrow window. */
export const PHONE_QUERY = '(max-width: 767px)';

/**
 * Whether a CSS media query matches, kept current as the window changes. The server
 * render (and the first client render, which must match it) says false, so pages
 * render their full desktop form until the browser has answered.
 */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
    () => false
  );
}
