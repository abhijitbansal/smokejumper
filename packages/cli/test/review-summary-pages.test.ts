import { describe, expect, it } from 'vitest';
import { pageProblems } from '../src/commands/review-summary-pages';

// A page a bullet of the summary names by its path (D591): one of the run, or one a named finding holds.

const ROUTES = ['/', '/cart', '/pricing', '/items/[id]', '/docs/[...slug]', '/users/:name'];
const TEXTS = ['The link to http://localhost:3100/old-page answers 404', 'GET /api/orders answered 500', 'https://social.example/profile', '/about-us'];
const problems = (text: string): string[] => pageProblems(text, ROUTES, TEXTS);
const refused = (path: string): string => `"${path}" is no page of this run and stands in no finding this bullet names; write the page as that finding does, or leave it out`;

describe('a page named in a bullet', () => {
  it.each([
    ['a route', 'The total on /cart is wrong.'],
    ['a route at the end of a sentence', 'Fix /pricing.'],
    ['a route with a slash behind it', 'Start with /cart/ today.'],
    ['a route in quotes and brackets', 'The buttons of "/cart" (/pricing) do nothing.'],
    ['a route with a query', 'The list of /pricing?plan=pro is empty.'],
    ['a page of a route with a part that varies', 'The picture of /items/42 is missing.'],
    ['the route itself', 'Every /items/[id] page has no heading.'],
    ['a page of a route that takes the rest of the path', 'The page /docs/setup/linux has no menu.'],
    ['a page of a route written with a colon', 'The page /users/kim shows no name.'],
    ['a path a finding holds', 'The call to /api/orders fails.'],
    ['a path of an address a finding holds', 'The link to /old-page leads nowhere.'],
    ['an address a finding holds', 'The link to https://social.example/profile is dead.'],
    ['an address of a page of the run', 'The page https://shop.example/pricing is slow.'],
    ['words with a slash in them', 'Say and/or once, in km/h, open 24/7.'],
    ['a slash by itself', 'The start page / is fine.'],
    ['a number after a slash', 'Only 3 /4 of it shows.'],
  ])('is taken: %s', (_name, text) => {
    expect(problems(text)).toEqual([]);
  });

  it.each([
    ['a page no run and no finding has', 'The checkout at /checkout is broken.', '/checkout'],
    ['a page that only begins like a route', 'Fix /car first.', '/car'],
    ['a page below a route that does not vary', 'Fix /cart/review first.', '/cart/review'],
    ['one part too many for a route that varies', 'Fix /items/42/edit first.', '/items/42/edit'],
    ['a page that only begins like a path of a finding', 'Fix /about first.', '/about'],
    ['an address whose path is nowhere', 'The link to https://social.example/team is dead.', 'https://social.example/team'],
  ])('is refused: %s', (_name, text, path) => {
    expect(problems(text)).toEqual([refused(path)]);
  });

  it('is said once however often a bullet names it', () => {
    expect(problems('/gone and /gone again, then /lost.')).toEqual([refused('/gone'), refused('/lost')]);
  });
});
