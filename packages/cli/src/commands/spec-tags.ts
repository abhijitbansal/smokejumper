import { TAG_PATTERN, type Spec } from '@smokejumper/spec';
import { plainLine } from '../text';

/** Collects a repeated `--tag <tag>` into a list (commander's custom option parser). */
export const collectTag = (value: string, previous: string[] | undefined): string[] => [...(previous ?? []), value];

/**
 * The specs that carry at least one of `tags`, in the order given (D334); with no tag, every spec. A value that is not a tag, or
 * a tag that no spec carries, is the line for exit 2 (`error` has no `error: ` prefix): a typo must not pass as an empty run.
 * The check of each tag is against every spec in `specs`, so pass all of the project's specs, not a selection of them.
 */
export function selectByTags(specs: readonly Spec[], tags: readonly string[]): { specs: Spec[] } | { error: string } {
  if (tags.length === 0) return { specs: [...specs] };
  for (const tag of tags) {
    if (!TAG_PATTERN.test(tag)) return { error: `--tag "${plainLine(tag)}": a tag is lowercase letters, digits and "-", at most 32 characters` };
  }
  const carried = (spec: Spec): readonly string[] => spec.frontmatter.tags ?? [];
  const inUse = [...new Set(specs.flatMap(carried))].sort();
  for (const tag of tags) {
    if (!inUse.includes(tag)) return { error: `--tag "${tag}" matches no spec. Tags in use: ${inUse.join(', ') || '(no spec has tags)'}` };
  }
  return { specs: specs.filter((spec) => carried(spec).some((tag) => tags.includes(tag))) };
}
