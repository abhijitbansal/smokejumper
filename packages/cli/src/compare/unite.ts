/**
 * Which group keys are one problem. A defect that crosses a limit has one group key for each band, and a flow that fails at another
 * step has another one; the pairing of two runs says which keys stand for one defect (`link`). `find` gives every key of one problem
 * the same name: the smallest key of the problem, so that the name does not depend on the order of the links. Linear in the links.
 */
export interface Unite {
  link(a: string, b: string): void;
  find(key: string): string;
}

export function unite(): Unite {
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    let root = key;
    for (let next = parent.get(root); next !== undefined; next = parent.get(root)) root = next;
    // point every key on the way at the root, so that a long chain is walked once
    for (let at = key; at !== root; ) {
      const next = parent.get(at) as string;
      parent.set(at, root);
      at = next;
    }
    return root;
  };
  return {
    find,
    link(a, b) {
      const [x, y] = [find(a), find(b)];
      if (x === y) return;
      if (x < y) parent.set(y, x);
      else parent.set(x, y);
    },
  };
}
