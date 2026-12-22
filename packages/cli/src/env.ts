/** The rules for a switch in the environment, shared by the commands and the ui (the ui must not import from a command). */

export type Env = Readonly<Record<string, string | undefined>>;

/** A switch is on when it is set to anything but empty, `0` or `false` (any case). */
export function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== '' && value !== '0' && value.toLowerCase() !== 'false';
}

/** `CI` is on by the rule of `isSet`. */
export function ciIsSet(env: Env): boolean {
  return isSet(env['CI']);
}
