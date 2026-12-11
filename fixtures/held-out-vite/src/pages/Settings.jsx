import { useState } from 'react';

export function Settings() {
  // Filled in by the project loader, which has not finished when the page first renders.
  const [data] = useState(null);
  const [message, setMessage] = useState('');
  const onDelete = () => {
    if (window.confirm('Delete this project? This cannot be undone.')) {
      setMessage(`${data.items.length} projects left`);
    }
  };
  return (
    <>
      <h1>Settings</h1>
      <p>Change how Fieldnotes treats your crew's data.</p>
      <button type="button" className="button danger" onClick={onDelete}>
        Delete project
      </button>
      <p role="status">{message}</p>
    </>
  );
}
