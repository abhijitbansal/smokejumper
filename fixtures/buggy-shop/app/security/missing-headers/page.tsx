// Planted: `next.config.ts` leaves this route out of the document headers every other page gets.
export default function MissingHeaders() {
  return (
    <>
      <h1>No security headers</h1>
      <p>This page is served with no Content-Security-Policy, no nosniff and no Referrer-Policy.</p>
    </>
  );
}
