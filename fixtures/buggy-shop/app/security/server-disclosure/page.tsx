// Planted: `next.config.ts` sends `X-Powered-By` with this page.
export default function ServerDisclosure() {
  return (
    <>
      <h1>The server names its framework</h1>
      <p>The response of this page says what it is built with.</p>
    </>
  );
}
