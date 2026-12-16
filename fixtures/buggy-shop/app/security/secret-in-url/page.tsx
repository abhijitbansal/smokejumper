import { headers } from 'next/headers';

// Planted: a credential in the query of a request to another origin. The other origin is this same server under its
// other loopback name, so the fixture needs no second server.
export default async function SecretInUrl() {
  const host = (await headers()).get('host') ?? '';
  const other = host.startsWith('localhost') ? host.replace('localhost', '127.0.0.1') : host.replace('127.0.0.1', 'localhost');
  const credential = ['fixture', 'credential', '01'].join('-');
  return (
    <>
      <h1>A credential in a URL</h1>
      <img src={`http://${other}/images/lamp.svg?api_key=${credential}`} alt="Lamp from the image host" width={80} height={80} style={{ maxWidth: '100%', height: 'auto' }} />
    </>
  );
}
