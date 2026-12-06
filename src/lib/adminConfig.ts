import type { User } from 'firebase/auth';

/**
 * Admin authorization relies primarily on Firebase Auth Custom Claims (`admin: true` + `email_verified: true`)
 * matching `firestore.rules`. No personal emails are hardcoded in the public client bundle.
 * Optional `VITE_ADMIN_EMAILS` env var can be set only for local development/self-hosted overrides.
 */
function parseEnvAdminEmails(): string[] {
  const raw =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_ADMIN_EMAILS === 'string'
      ? import.meta.env.VITE_ADMIN_EMAILS
      : '';

  return raw
    .split(',')
    .map((entry: string) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export const ADMIN_EMAILS: readonly string[] = parseEnvAdminEmails();

export function isAdminEmail(email?: string | null): boolean {
  if (!email || ADMIN_EMAILS.length === 0) return false;
  return ADMIN_EMAILS.includes(email.trim().toLowerCase());
}

export function isAdminClaims(claims?: Record<string, unknown> | null): boolean {
  if (!claims || typeof claims !== 'object') return false;
  return claims.admin === true;
}

/**
 * Synchronous check for explicit dev allowlist or pre-loaded claims object.
 * Production code should prefer `checkIsAdminUser(user)` which verifies Firebase Auth Custom Claims.
 */
export function isAdminUser(
  user?: (Pick<User, 'email' | 'emailVerified'> & { adminClaim?: boolean }) | null
): boolean {
  if (!user || !user.emailVerified) return false;
  if (user.adminClaim === true) return true;
  return isAdminEmail(user.email);
}

/**
 * Async admin verification using Firebase Auth ID Token Custom Claims (`request.auth.token.admin == true`),
 * matching the server-side `isAdmin()` rule in `firestore.rules`.
 */
export async function checkIsAdminUser(user?: User | null): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  try {
    if (typeof user.getIdTokenResult === 'function') {
      const tokenResult = await user.getIdTokenResult();
      if (isAdminClaims(tokenResult?.claims)) {
        return true;
      }
    }
  } catch {
    // Fall through to env allowlist check if token inspection fails offline
  }
  return isAdminEmail(user.email);
}
