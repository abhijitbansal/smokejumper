const ESC = String.fromCharCode(27);
const ANSI_SEQUENCE = new RegExp(`${ESC}\\[[0-9;]*[A-Za-z]`, 'g');

/**
 * The origin `vite preview` printed, or null while its output has no address yet. The closing `/` that vite prints after the
 * port is required, because the output is read as it arrives and a chunk can end mid-port. Colour codes are stripped first:
 * with CI=true (GitHub Actions) vite bolds the port, so the raw line is `http://127.0.0.1:<ESC>[1m51001<ESC>[22m/`.
 */
export function parsePreviewOrigin(output: string): string | null {
  const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(output.replace(ANSI_SEQUENCE, ''));
  return m ? `http://127.0.0.1:${m[1]}` : null;
}

/** The environment of the preview process: the base env and the runtime env, with colour off (NO_COLOR wins over CI and FORCE_COLOR). */
export function previewEnv(base: NodeJS.ProcessEnv, runtimeEnv: Record<string, string>): NodeJS.ProcessEnv {
  const { FORCE_COLOR: _forced, ...rest } = base;
  return { ...rest, ...runtimeEnv, NO_COLOR: '1' };
}
