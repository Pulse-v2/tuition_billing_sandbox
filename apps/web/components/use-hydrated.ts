"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};

/**
 * false during server rendering and until React has hydrated this component, true afterwards. Submit buttons stay
 * disabled until then: a click before hydration would otherwise trigger the browser's native form submission (a GET
 * to the same page) instead of our fetch.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
