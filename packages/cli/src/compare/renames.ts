// A spec or a flow that holds the same under another name is renamed, not gone and new (D423, review C9). The digest of a spec
// covers its name, so the two are matched by what the report records of them; a cut spec is matched with nothing.
import type { AskedSpec, RunAsked } from '@smokejumper/core';

type Flow = AskedSpec['flows'][number];

const flowContent = (flow: Flow): string => JSON.stringify([flow.steps, flow.expect ?? null]);

/** Everything a spec asks for, but its name and the names of its flows. */
function specContent(s: AskedSpec): string {
  const ignores = s.ignores.map((i) => JSON.stringify([i.check, i.pattern, i.reason ?? null])).sort();
  const reach = [s.url ?? null, s.auth ?? null, s.crossOrigin === true];
  return JSON.stringify([s.route, s.status, s.viewports ?? null, s.colorSchemes ?? null, s.flows.map(flowContent).sort(), [...s.invariants].sort(), ignores, s.budgets ?? null, ...reach]);
}

/** Each entry of `gone` with an entry of `came` that holds the same; each is matched once. */
function matched<T>(gone: readonly T[], came: readonly T[], content: (entry: T) => string): Array<[T, T]> {
  const left = new Map<string, T[]>();
  for (const entry of came) {
    const key = content(entry);
    const list = left.get(key);
    if (list === undefined) left.set(key, [entry]);
    else list.push(entry);
  }
  return gone.flatMap((entry): Array<[T, T]> => {
    const other = left.get(content(entry))?.shift();
    return other === undefined ? [] : [[entry, other]];
  });
}

/** The entries of `a` whose name `b` does not have. */
function onlyIn<T extends { id: string }>(a: readonly T[], b: readonly T[]): T[] {
  const names = new Set(b.map((entry) => entry.id));
  return a.filter((entry) => !names.has(entry.id));
}

/** The specs under another name, `[then, now]`; none when a list was cut, since the old name may be past its cut. */
export function renamedSpecs(then: RunAsked, now: RunAsked): Array<[AskedSpec, AskedSpec]> {
  if (then.more > 0 || now.more > 0) return [];
  const whole = (spec: AskedSpec): boolean => spec.run === 'yes' && spec.cut !== true;
  return matched(onlyIn(then.specs, now.specs).filter(whole), onlyIn(now.specs, then.specs).filter(whole), specContent);
}

/** The flows of one spec under another name, `[then, now]`. */
export function renamedFlows(then: AskedSpec, now: AskedSpec): Array<[Flow, Flow]> {
  if (then.cut === true || now.cut === true) return [];
  return matched(onlyIn(then.flows, now.flows), onlyIn(now.flows, then.flows), flowContent);
}

/** `now` with its renamed flows under the names the earlier run gave them, so that nothing inside reads as gone or new. */
export function underOldNames(now: AskedSpec, renamed: ReadonlyArray<readonly [Flow, Flow]>): AskedSpec {
  if (renamed.length === 0) return now;
  const old = new Map(renamed.map(([was, is]) => [is.id, was.id] as const));
  return { ...now, flows: now.flows.map((flow) => ({ ...flow, id: old.get(flow.id) ?? flow.id })) };
}

/** A flow of the earlier run under the names the later run gives it and its spec. */
export function nowNamed(then: RunAsked | null, now: RunAsked | null): <F extends { specId: string; flowId: string }>(flow: F) => F {
  if (then === null || now === null) return (flow) => flow;
  const specs = new Map(renamedSpecs(then, now).map(([was, is]) => [was.id, is] as const));
  const before = new Map(then.specs.map((s) => [s.id, s] as const));
  const after = new Map(now.specs.map((s) => [s.id, s] as const));
  return (flow) => {
    const was = before.get(flow.specId);
    const is = specs.get(flow.specId) ?? after.get(flow.specId);
    if (was === undefined || is === undefined) return flow;
    const name = renamedFlows(was, is).find(([old]) => old.id === flow.flowId)?.[1].id;
    return { ...flow, specId: is.id, flowId: name ?? flow.flowId };
  };
}
