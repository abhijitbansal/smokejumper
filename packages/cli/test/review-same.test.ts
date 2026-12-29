import { describe, expect, it } from 'vitest';
import { reviewFindingSchema, type ReviewFinding } from '@smokejumper/core';
import { decisionLines } from '../src/commands/review-check';
import { mergeAnswers } from '../src/commands/review-merge';

// `same` makes one finding of several. What each of them adds (its page, its element, its evidence) stays in the one, in
// the shortest form that is of use when not all fits, and the output names those that were shortened.

const ROUTES = ['/', '/pricing', '/about', '/case-studies', '/contact'];
const finding = (over: Partial<ReviewFinding>): ReviewFinding => ({ route: '/pricing', category: 'layout', severity: 'low', confidence: 'high', title: 'A card is cut', detail: 'The card ends early.', evidence: 'e', ...over });

/** The findings joined as `same` of `answer.json` asks, in the order given. */
function joined(...findings: ReviewFinding[]) {
  const same = [findings.map((_, i) => `answer.json#${i}`)];
  const result = mergeAnswers([{ file: 'answer.json', rest: { reviewer: {}, findings, same }, specUpdates: undefined }], {
    context: { routes: ROUTES, widths: [375, 768, 1440], invariants: [] }, refreshable: [], judgeOnly: false, codeFindings: [], known: [],
  });
  if (!result.ok) throw new Error(result.errors.join('\n'));
  return { one: result.answer.findings[0] as ReviewFinding, count: result.answer.findings.length, lines: decisionLines(result) };
}
/** A text of exactly this many characters, of short words, that starts with `start`. */
const long = (start: string, length: number): string => `${`${start}${' xxxx'.repeat(length / 5)}`.slice(0, length - 1)}x`;

describe('`same` when the words of all do not fit', () => {
  const lead = finding({ title: 'Cards are cut', detail: long('lead', 600), evidence: long('own', 400) });
  const about = finding({ route: '/about', title: 'The team card is cut', detail: long('about', 500), evidence: long('the box "Our team" in screenshots/about@375.png', 110), at: 'Our team' });
  const contact = finding({ route: '/contact', title: 'The map card is cut', detail: 'It ends at the map.', evidence: long('"Find us" is half shown', 300) });

  it('keeps the page, the title, the element and the evidence of each, and the whole detail of one that fits', () => {
    const { one, count } = joined(lead, about, contact);
    expect(count).toBe(1);
    expect(one.alsoOn).toEqual(['/about', '/contact']);
    expect(one.detail).toBe(`${lead.detail}. On /about: The team card is cut ("Our team"). On /contact: It ends at the map.`);
    expect(one.evidence).toBe(`${lead.evidence}. On /about: "Our team" in screenshots/about@375.png. On /contact: "Find us"`);
    expect(reviewFindingSchema.safeParse(one).success).toBe(true);
  });

  it('says which were shortened and what is kept of them', () => {
    expect(joined(lead, about, contact).lines).toEqual([
      'joined 3 findings into "Cards are cut" (/pricing), as answer.json says: also on /about, /contact; of answer.json#0 "Cards are cut", answer.json#1 "The team card is cut", answer.json#2 "The map card is cut"; shortened to fit: answer.json#1 (its page, title and short evidence are kept), answer.json#2 (its page, detail and short evidence are kept); the answer files hold the rest',
    ]);
  });

  it('keeps every page when there is no room for a title', () => {
    const full = finding({ detail: long('lead', 990) });
    const { one, lines } = joined(full, { ...about, evidence: 'e' });
    expect(one.alsoOn).toEqual(['/about']);
    expect(one.detail).toMatch(/^lead [x ]{950,}… Also on 1 more page\.$/);
    expect(lines[0]).toContain('; shortened to fit: answer.json#1 (its page and evidence are kept); the answer files hold the rest');
  });

  it('leaves room for the widths they were seen at', () => {
    const { one } = joined({ ...lead, viewport: 375 }, { ...about, viewport: 768 }, { ...contact, viewport: 768 }, finding({ route: '/', viewport: 768, title: 'Offers are cut', detail: long('home', 298) }));
    expect(one.detail).toMatch(/On \/contact: It ends at the map\. On \/: Offers are cut\. Seen at 375 and 768 px\.$/);
  });

  it('shortens nothing when all fits (control)', () => {
    const { one, lines } = joined(finding({}), finding({ route: '/about', detail: 'So is this one.', evidence: 'f' }));
    expect(one).toMatchObject({ detail: 'The card ends early. On /about: So is this one.', evidence: 'e. On /about: f' });
    expect(lines[0]).not.toContain('shortened');
  });
});

describe('the title of a joined finding that names one page or section while the finding covers others', () => {
  const other = finding({ route: '/about', title: 'A card is cut', detail: 'Here too.' });
  const titleLines = (...findings: ReviewFinding[]): string[] => joined(...findings).lines.slice(1);

  it.each([
    ['a page by its path', finding({ title: 'A card of /pricing is cut' }), 'names /pricing'],
    ['a page by its name', finding({ route: '/case-studies', title: 'A card on the case studies page is cut' }), 'names the case studies page'],
    ['the home page', finding({ route: '/', title: 'A card on the home page is cut' }), 'names the home page'],
    ['a section', finding({ title: 'A card in the plans section is cut' }), 'names the plans section'],
    ['a part of the page', finding({ title: 'A card in the footer is cut' }), 'names the footer'],
  ])('%s: one line says so and what to write', (_name, lead, names) => {
    expect(titleLines(lead, other)).toEqual([
      `the title ${JSON.stringify(lead.title)} ${names}, and the joined finding also covers /about: put answer.json#1 "A card is cut" first in "same", or change the title of answer.json#0 to one that is true of every page`,
    ]);
  });

  it('says so when the finding covers another part of the same page, which the title is not about', () => {
    expect(titleLines(finding({ title: 'Header links are cut' }), finding({ title: 'A card is cut', detail: 'Here too.' }))).toEqual([
      'the title "Header links are cut" names the header, and the joined finding also covers other parts of the page: put answer.json#1 "A card is cut" first in "same", or change the title of answer.json#0 to one that is true of every page',
    ]);
  });

  it('asks for another title when every one of them names its own page', () => {
    expect(titleLines(finding({ title: 'A card of /pricing is cut' }), finding({ route: '/about', title: 'A card of /about is cut' }))).toEqual([
      'the title "A card of /pricing is cut" names /pricing, and the joined finding also covers /about: change the title of answer.json#0 to one that is true of every page',
    ]);
  });

  it.each([
    ['is about a part that every page has', finding({ title: 'Header navigation does not mark the current section' }), other],
    ['says "the section" and names none', finding({ title: 'The arrow points down while the section is open' }), other],
    ['is about several such parts', finding({ title: 'The header, content and footer start at different left lines' }), other],
    ['names none', finding({}), other],
    ['names a part all of them are of', finding({ title: 'Links in the footer touch' }), finding({ route: '/about', title: 'The footer links touch' })],
    ['names a section all of them are of', finding({ title: 'The plans section is cut' }), finding({ route: '/about', title: 'Its last card is cut', detail: 'The plans section again.' })],
    ['names the one page all of them are of', finding({ title: 'A card of /pricing is cut' }), finding({ title: 'Another card is cut' })],
  ])('says nothing when it %s (control)', (_name, lead, second) => {
    expect(titleLines(lead, second)).toEqual([]);
  });
});
