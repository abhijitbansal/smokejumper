const SNIPPET = [
  'npm install --save-dev fieldnotes-cli @fieldnotes/plugin-offline-sync @fieldnotes/plugin-weekly-summary',
  'npx fieldnotes init --site north-ridge --crew field-team-one --notes-directory ./notes --sync-interval 15m',
  'npx fieldnotes sync --all --verbose',
];

export function Docs() {
  return (
    <>
      <h1>Docs</h1>
      <p>Install the command line tool, create a site and sync your notes.</p>
      <div className="snippet" role="region" aria-label="Install and sync commands" tabIndex={0}>
        {SNIPPET.map((line) => (
          <span key={line} className="line">
            {line}
          </span>
        ))}
      </div>
      <p>Run the sync command from the folder that holds your notes.</p>
    </>
  );
}
