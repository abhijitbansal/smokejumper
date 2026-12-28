/**
 * `CheckSession.probe` (D602): what a check does with the page, such as pressing keys, once everything else of the pass is
 * read and saved. Nothing here fails the pass: a probe that throws is a warning, and the check's findings may be missing.
 */
import { guarded, stall, ReadTimeout, type PagePassState } from './page-pass-state';
import type { RawFinding } from './types';

export async function probeSessions(st: PagePassState): Promise<Array<{ finding: RawFinding }>> {
  const raw: Array<{ finding: RawFinding }> = [];
  if (!st.navigated || st.landing !== null) return raw;
  for (const { plugin, session } of st.sessions) {
    // a stalled page is closed
    if (session.probe === undefined || st.stalled) continue;
    try {
      const probed = await guarded(st, session.probe(st.page));
      for (const finding of probed.findings) raw.push({ finding });
      st.warnings.push(...(probed.warnings ?? []));
      for (const id of probed.capped ?? []) st.capped.add(id);
    } catch (e) {
      if (e instanceof ReadTimeout) await stall(st, `check ${plugin.id}, probe`);
      else st.warnings.push(`check ${plugin.id} could not use the page: ${(e as Error).message.split('\n')[0]}`);
      st.capped.add(plugin.id);
    }
  }
  return raw;
}
