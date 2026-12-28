import type { SecurityRuleId, SecurityRuleSwitches } from '@smokejumper/spec';
import type { SecretKind } from './secret-shapes';

/** What the `security` check is told about the run. Absent means every rule is on. */
export interface SecurityContext {
  readonly rules: SecurityRuleSwitches;
}

/** A response header as a finding keeps it: the value only where it holds nothing of a visitor. */
export interface HeaderEvidence {
  name: string;
  value?: string;
}

/** The `details` of a finding with `source: 'security'`. */
export interface SecurityFindingDetails {
  ruleId: SecurityRuleId;
  /** What a `checks.security.ignore` glob is matched against: a header id, a cookie name, a host and path, a secret kind. */
  subject: string;
  /** `secret-in-page` and the JWT case of `secret-in-url`. */
  kind?: SecretKind;
  /** `cookie-flags`: the flags the cookie lacks, of `Secure`, `HttpOnly`, `SameSite`. */
  missing?: string[];
  /** `missing-headers`: the headers the document response did send (D564). */
  headers?: HeaderEvidence[];
  devServer: boolean;
}
