import { useState } from 'react';
import { install } from '../content';

/**
 * A command line in a terminal-style chip. With copy, a button puts it on the clipboard.
 * With say, the chip holds a sentence for a coding agent (a chat prompt, not a shell command).
 */
export function Cmd({ line, copy = false, say = false }: { line: string; copy?: boolean; say?: boolean }) {
  const [done, setDone] = useState(false);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(line);
      setDone(true);
      window.setTimeout(() => setDone(false), 1600);
    } catch {
      // clipboard blocked: the text is selectable, so nothing is lost
    }
  };
  return (
    <div className={say ? 'cmd cmd--say' : 'cmd'}>
      <code className="cmd__text">
        <span className="cmd__prompt" aria-hidden="true">
          {say ? '> ' : '$ '}
        </span>
        {line}
      </code>
      {copy ? (
        <button type="button" className="cmd__copy" onClick={onCopy} aria-label={`Copy: ${line}`}>
          <span aria-live="polite">{done ? install.copied : install.copy}</span>
        </button>
      ) : null}
    </div>
  );
}
