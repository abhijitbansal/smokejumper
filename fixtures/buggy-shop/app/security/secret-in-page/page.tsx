// Planted: an access key id in the page. It is built here so that no committed file holds a key-shaped string.
export default function SecretInPage() {
  const key = ['AK', 'IA', 'FIXTUREKEY000001'].join('');
  return (
    <>
      <h1>A key printed in the page</h1>
      <p>
        Storage key: <code>{key}</code>
      </p>
    </>
  );
}
