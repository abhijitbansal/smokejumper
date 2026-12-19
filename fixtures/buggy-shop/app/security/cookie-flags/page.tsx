// Planted: `next.config.ts` sets a session cookie with no `HttpOnly` and no `SameSite` with this page.
export default function CookieFlags() {
  return (
    <>
      <h1>A session cookie with no flags</h1>
      <p>Any script on this site can read the session of a visitor.</p>
    </>
  );
}
