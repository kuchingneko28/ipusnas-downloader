/** Small formatting helpers shared by the UI and diagnostics. */

/** `kuchingneko28@gmail.com` -> `k***@gmail.com`. */
export function maskEmail(email: string | undefined | null): string {
  if (!email) return 'unknown';
  const at = email.indexOf('@');
  if (at < 0) return email.length > 2 ? `${email[0]}***` : '***';
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.length > 0 ? local[0] : '';
  return `${visible}***@${domain}`;
}
