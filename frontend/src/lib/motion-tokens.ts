/**
 * Shared motion tokens inspired by tuffui: strong ease-out for entrances,
 * ease-in-out for movement, and bounce-free critically damped springs.
 */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;
export const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const;

export const spring = { type: "spring", duration: 0.3, bounce: 0 } as const;
export const shift = { type: "spring", duration: 0.35, bounce: 0 } as const;

export const enter = { duration: 0.2, ease: EASE_OUT } as const;
export const exit = { duration: 0.14, ease: EASE_OUT } as const;
export const instant = { duration: 0 } as const;

export const reveal = {
  height: spring,
  opacity: { duration: 0.2, ease: EASE_OUT },
} as const;
