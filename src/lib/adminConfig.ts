import type { User } from 'firebase/auth';

/**
 * Admin authorization strictly relies on Firebase Auth Custom Claims (`admin: true` + `email_verified: true`)
 * matching `firestore.rules`. No admin emails are embedded in or trusted from client bundles.
 */
export const ADMIN_EMAILS: readonly string[] = Object.freeze([]);

export function isAdminEmail(_email?: string | null): boolean {
  return false;
}

export function isAdminClaims(claims?: Record<string, unknown> | null): boolean {
  if (!claims || typeof claims !== 'object') return false;
  return claims.admin === true && claims.email_verified !== false;
}

/**
 * Synchronous check for pre-loaded custom claims object.
 * Production code should prefer `checkIsAdminUser(user, forceRefresh)` which verifies Firebase Auth Custom Claims.
 */
export function isAdminUser(
  user?: (Pick<User, 'email' | 'emailVerified'> & { adminClaim?: boolean }) | null
): boolean {
  if (!user || !user.emailVerified) return false;
  return user.adminClaim === true;
}

/**
 * Async admin verification using Firebase Auth ID Token Custom Claims (`request.auth.token.admin == true`),
 * matching the server-side `isAdmin()` rule in `firestore.rules`.
 */
export async function checkIsAdminUser(user?: User | null, forceRefresh = false): Promise<boolean> {
  if (!user || !user.emailVerified) return false;
  try {
    if (typeof user.getIdTokenResult === 'function') {
      const tokenResult = await user.getIdTokenResult(forceRefresh);
      return isAdminClaims(tokenResult?.claims);
    }
  } catch {
    return false;
  }
  return false;
}
