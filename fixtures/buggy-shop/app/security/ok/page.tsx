// The near misses of every security rule on one page; none of them is a bug (traps `trap-security-*`):
// - the document headers every page gets (`missing-headers`);
// - a `Server` header with no version number (`server-disclosure`);
// - a cookie that holds a preference, not a session (`cookie-flags`);
// - `Access-Control-Allow-Origin: *` with no credentials (`open-cors`);
// - a publishable key and a test-mode key, and an example key id in a block marked `data-smokejumper-ignore`, which the
//   page repeats in its inline payload script (`secret-in-page`);
// - a token in the query of a request to the page's own origin (`secret-in-url`).
export default function SecurityOk() {
  const publishable = ['pk', 'live', 'A1b2'.repeat(6)].join('_');
  const testMode = ['sk', 'test', 'A1b2'.repeat(6)].join('_');
  const example = ['AK', 'IA', 'DOCSEXAMPLE00001'].join('');
  const token = ['fixture', 'own', 'origin', '01'].join('-');
  return (
    <>
      <h1>Near misses that are fine</h1>
      <p>
        Publishable key: <code>{publishable}</code>
      </p>
      <p>
        Test key: <code>{testMode}</code>
      </p>
      <p>An access key id looks like this:</p>
      <pre data-smokejumper-ignore="">{example}</pre>
      <img src={`/images/lamp.svg?token=${token}`} alt="Lamp" width={80} height={80} style={{ maxWidth: '100%', height: 'auto' }} />
    </>
  );
}
