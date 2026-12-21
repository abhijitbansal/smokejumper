// `prepublishOnly`: npm and pnpm run it before a publish, never on an install or a pack. pnpm puts `publishConfig.exports`
// into the published manifest and npm does not, so `npm publish` would ship types that point at src/, which the package does
// not hold (D171, docs/releasing.md). Both set `npm_config_user_agent` for their scripts; only npm's name stops the publish.
if (process.env.npm_config_user_agent?.startsWith('npm/')) {
  console.error(
    'error: publish smokejumper with pnpm, not npm: npm does not apply publishConfig, so the published types would point at files the package does not hold.\n' +
      'From the repository root run: npx -y pnpm@12.23.0 changeset publish (docs/releasing.md). Nothing was published.',
  );
  process.exitCode = 1;
}
