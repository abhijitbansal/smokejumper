import type { CSSProperties } from 'react';

/** Stagger index for [data-reveal] siblings: style={stagger(2)}. */
export const stagger = (i: number): CSSProperties => ({ '--i': i }) as CSSProperties;
