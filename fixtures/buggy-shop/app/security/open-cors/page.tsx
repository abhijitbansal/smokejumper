// Planted: `next.config.ts` sends `Access-Control-Allow-Origin: *` with `Access-Control-Allow-Credentials: true`.
export default function OpenCors() {
  return (
    <>
      <h1>Open to every origin, with credentials</h1>
      <p>The response of this page asks browsers to share it with any site that sends the cookies.</p>
    </>
  );
}
