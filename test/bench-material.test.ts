import { describe, expect, it } from 'vitest';
import { itemsOf } from '../bench/material';

describe('itemsOf: the names of the problems in a blind list', () => {
  it.each([
    ['- R1. one\n- R2. two', ['R1', 'R2']],
    ['1. F1. The first\n2. F2. The second', ['F1', 'F2']],
    ['7. one\n8. two', ['7', '8']],
    ['**B1.** one', ['B1']],
    ['# Blind list A, 3 sites\n\nHome `https://alpha.example/`\n\n   continued 4. here\n- A1. see 2. below', ['A1']],
    ['', []],
  ])('%j holds %j', (list, want) => expect(itemsOf(list)).toEqual(want));
});
