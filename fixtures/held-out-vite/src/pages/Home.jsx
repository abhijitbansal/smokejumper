import { useEffect } from 'react';
import { useNavigate } from 'react-router';

function sendBeacon(origin) {
  fetch(`${origin}/beacon`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ event: 'home_view' }),
  }).catch(() => undefined);
}

export function Home() {
  const navigate = useNavigate();
  useEffect(() => {
    const { thirdPartyOrigin } = window.__RUNTIME__;
    // The analytics snippet fires its view event twice: once from its own loader and once from ours.
    sendBeacon(thirdPartyOrigin);
    sendBeacon(thirdPartyOrigin);
  }, []);
  return (
    <>
      <h1>Plan field work in one place</h1>
      <p>Fieldnotes keeps sites, samples and surveys together, so the crew in the field and the office see the same notes.</p>
      <ul className="features">
        <li>
          <h2>Sites</h2>
          <p>Every site has one page with its history, contacts and open questions.</p>
        </li>
        <li>
          <h2>Samples</h2>
          <p>Log a sample from your phone and it shows up in the weekly summary.</p>
        </li>
        <li>
          <h2>Surveys</h2>
          <p>Walk a route, mark what you find and share the result with the office.</p>
        </li>
        <li>
          <h2>Offline notes</h2>
          <p>Write notes without a signal. They sync when the phone is back in range.</p>
        </li>
      </ul>
      <div className="cta-bar">
        <button type="button" className="button primary" onClick={() => navigate('/projects')}>
          Start a project
        </button>
      </div>
    </>
  );
}
