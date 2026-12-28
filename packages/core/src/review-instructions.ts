/**
 * The user's own instructions with the ids a model is given for them (D595): `c1`.. for the config's `review.instructions`,
 * which hold for every page, then `s1`.. for the `review` key of the specs, each for its spec's page.
 */
import { instructionTexts, type Spec } from '@smokejumper/spec';
import { redactText } from './redact';

export interface Instruction {
  id: string;
  /** the user's words, on one line, with secrets masked */
  text: string;
  /** the page an instruction of a spec is for; absent for one of the config */
  route?: string;
  specId?: string;
}

type Asking = Pick<Spec, 'id'> & { frontmatter: Pick<Spec['frontmatter'], 'route' | 'review'> };

/** The config's texts in their order, then those of the specs in theirs. */
export function numberedInstructions(config: readonly string[], specs: readonly Asking[] = []): Instruction[] {
  const shared = config.map((text, i): Instruction => ({ id: `c${i + 1}`, text: redactText(text) }));
  const own = specs.flatMap((spec) => instructionTexts(spec.frontmatter.review).map((text) => ({ text: redactText(text), route: spec.frontmatter.route, specId: spec.id })));
  return [...shared, ...own.map((entry, i): Instruction => ({ id: `s${i + 1}`, ...entry }))];
}
