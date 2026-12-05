import type { User } from 'firebase/auth';

const DEFAULT_ADMIN_EMAILS = ['ricfio90@gmail.com'];

function parseAdminEmails(): string[] {
  const raw =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_ADMIN_EMAILS === 'string'
      ? import.meta.env.VITE_ADMIN_EMAILS
      : '';

  const parsed = raw
    .split(',')
    .map((entry: string) => entry.trim().toLowerCase())
    .filter(Boolean);

  return parsed.length > 0 ? parsed : DEFAULT_ADMIN_EMAILS;
}

export const ADMIN_EMAILS: readonly string[] = parseAdminEmails();

export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return ADMIN_EMAILS.includes(email.trim().toLowerCase());
}

/**
 * Matches the server-side `isAdmin()` rule in `firestore.rules`:
 * authenticated user with verified email matching an authorized admin email.
 */
export function isAdminUser(
  user?: Pick<User, 'email' | 'emailVerified'> | null
): boolean {
  if (!user || !user.email || !user.emailVerified) return false;
  return isAdminEmail(user.email);
}
