export class SpecError extends Error {
  readonly file: string;
  readonly line?: number;
  readonly path?: string;

  constructor(message: string, info: { file: string; line?: number; path?: string }) {
    super(info.line === undefined ? `${info.file}: ${message}` : `${info.file}:${info.line}: ${message}`);
    this.name = 'SpecError';
    this.file = info.file;
    if (info.line !== undefined) this.line = info.line;
    if (info.path !== undefined) this.path = info.path;
  }
}

export interface SpecWarning {
  file: string;
  line?: number;
  message: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}
