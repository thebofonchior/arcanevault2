/** Unambiguous uppercase alphanumeric alphabet (excludes 0/O, 1/I/L) */
export const FRIEND_CODE_REGEX = /^AV-[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/;
export const PENDING_INVITE_STORAGE_KEY = 'arcane_vault_pending_friend_invite_v1';

export function normalizeFriendCode(input: string): string {
  const cleaned = String(input || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  const body = cleaned.startsWith('AV') && cleaned.length === 10 ? cleaned.slice(2) : cleaned;
  if (body.length === 8) {
    return `AV-${body.slice(0, 4)}-${body.slice(4, 8)}`;
  }
  return String(input || '').trim().toUpperCase();
}

export function isValidFriendCode(code: string): boolean {
  return FRIEND_CODE_REGEX.test(normalizeFriendCode(code));
}

export function parseInviteCodeFromSearch(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('invite') || params.get('code') || '';
    if (!raw) return null;
    const normalized = normalizeFriendCode(raw);
    return isValidFriendCode(normalized) ? normalized : null;
  } catch {
    return null;
  }
}
