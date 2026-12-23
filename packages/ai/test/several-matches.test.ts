import { describe, expect, it } from 'vitest';
import { severalMatches } from '../src/flow-actions';

describe('the reason when a name matches several elements', () => {
  it.each<[string, number, number | null, string[] | null, string]>([
    ['every match is a control', 2, 2, ['button "Add"', 'link "Add"'], '"Add" matches 2 visible elements (button "Add", link "Add")'],
    ['one match of four is a control', 4, 1, ['element "Add"'], '"Add" matches 4 visible elements, 1 of them a control (element "Add")'],
    ['two matches of three are controls', 3, 2, ['label "Add"', 'field "Add"'], '"Add" matches 3 visible elements, 2 of them controls (label "Add", field "Add")'],
    ['more controls than it names', 6, 4, ['a', 'b', 'c'], '"Add" matches 6 visible elements, 4 of them controls (a, b, c, …)'],
    ['no match is a control', 2, 0, ['element "Add"', 'element "Add now"'], '"Add" matches 2 visible elements, none of them a control (element "Add", element "Add now")'],
    ['more matches than it names', 5, 0, ['a', 'b', 'c'], '"Add" matches 5 visible elements, none of them a control (a, b, c, …)'],
    ['the controls could not be read', 2, null, ['element "Add"', 'element "Add"'], '"Add" matches 2 visible elements (element "Add", element "Add")'],
    ['the names could not be read', 2, 2, null, '"Add" matches 2 visible elements'],
    ['the names of the one control could not be read', 4, 1, null, '"Add" matches 4 visible elements, 1 of them a control'],
  ])('says which of them are controls when %s', (_what, count, controls, named, expected) => {
    expect(severalMatches('Add', count, controls, named)).toBe(expected);
  });

  it.each([
    ['one', ''],
    ['none', ''],
    ['different', '; they lead to different places'],
    ['unclear', '; they are not all plain links, so one is not taken for the others'],
    ['acting', '; their address signs out, deletes or is named by crawl.excludeQuery, so none is taken on its own'],
  ] as const)('ends with what their links say when the places are "%s"', (places, ending) => {
    expect(severalMatches('Add', 2, 2, null, places)).toBe(`"Add" matches 2 visible elements${ending}`);
  });
});
