/** The rules of the `security` check, in report order: what a spec suppression and the config switches name. */
export const SECURITY_RULES = [
  'secret-in-url',
  'secret-in-page',
  'mixed-content',
  'cookie-flags',
  'missing-headers',
  'open-cors',
  'server-disclosure',
] as const;
export type SecurityRuleId = (typeof SECURITY_RULES)[number];

export type SecurityRuleSwitches = Readonly<Record<SecurityRuleId, boolean>>;
export const DEFAULT_SECURITY_RULES: SecurityRuleSwitches = {
  'secret-in-url': true,
  'secret-in-page': true,
  'mixed-content': true,
  'cookie-flags': true,
  'missing-headers': true,
  'open-cors': true,
  'server-disclosure': true,
};
