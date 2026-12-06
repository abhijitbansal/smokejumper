export function Reports() {
  // Read from the data the first page arrived with.
  const rows = window.__BOOT__.reports.map((r) => <li key={r.id}>{r.title}</li>);
  return (
    <>
      <h1>Weekly summaries</h1>
      <ul className="summaries">{rows}</ul>
    </>
  );
}
