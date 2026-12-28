/** `colorSchemes` (D572): the schemes a page is checked in, the same rule in the config and in a spec. */
import { z } from 'zod';

export const COLOR_SCHEMES = ['light', 'dark'] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

export const colorSchemesSchema = z
  .array(z.enum(COLOR_SCHEMES))
  .min(1)
  .refine((schemes) => new Set(schemes).size === schemes.length, 'colorSchemes holds each scheme once');
