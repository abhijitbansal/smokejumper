/**
 * What the version of the app under test may be (D347). An allowlist and not an escape: a value with a space, a bracket,
 * `<`, a backtick, `@` or an escape sequence is not a version, so it cannot reach a terminal, markdown or HTML.
 */
export const APP_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
export const APP_VERSION_RULE = '1 to 64 characters from letters, digits, ".", "_", "+" and "-", starting with a letter or a digit';
