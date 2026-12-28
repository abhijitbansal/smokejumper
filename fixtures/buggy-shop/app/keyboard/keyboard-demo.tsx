'use client';

import { useState } from 'react';

const hot = { cursor: 'pointer', display: 'inline-block', padding: 8, border: '1px solid #c4c4c8', borderRadius: 6 } as const;

/** Two planted faults, and beside each what looks like it and is none. */
export function KeyboardDemo() {
  const [said, say] = useState('Nothing chosen yet.');
  return (
    <>
      {/* planted: a mouse can press this, the Tab key cannot reach it */}
      <p>
        <span style={hot} onClick={() => say('The list is saved.')}>
          Save the list
        </span>
      </p>
      <p>
        <span style={hot} role="button" tabIndex={0} onClick={() => say('The list is shared.')}>
          Share the list
        </span>
      </p>
      <div className="card" style={{ cursor: 'pointer' }} onClick={() => say('The tent is chosen.')}>
        <a href="#tent">About the tent</a>
      </div>
      <p>
        <span style={hot} role="button" aria-disabled="true" onClick={() => say('Nothing to undo.')}>
          Undo
        </span>
      </p>
      {/* planted: nothing changes when this button has focus */}
      <p>
        <button type="button" id="add-note" style={{ outline: 'none' }} onClick={() => say('A note is added.')}>
          Add a note
        </button>
      </p>
      <p>
        <button type="button" onClick={() => say('The list is printed.')}>
          Print the list
        </button>
      </p>
      <label>
        Day of the trip <input type="date" name="day" />
      </label>
      <p role="status">{said}</p>
    </>
  );
}
