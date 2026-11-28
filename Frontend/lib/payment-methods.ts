// GROUP5-SHOPKEEPER-FIX 2026-11-29
/**
 * Saved payment methods (Group 5, shopkeeper portal).
 *
 * UI + connecting only — NO payment processing, no gateway, no money
 * movement here. This is a local per-account store until Shaheem's
 * payment gateway defines real (backend) storage for saved methods.
 *
 * Same pattern as the notification switches in
 * Frontend/components/SettingsView.tsx: one localStorage key per
 * account (`asan_notifications_${userId}` there,
 * `asan_payment_methods_${userId}` here), so the methods survive a
 * sign-out and never leak from one account to another.
 *
 * PRIVACY: a card is NEVER stored in full — only the last 4 digits,
 * the brand and a display label (the preview's "•••• 4242" is last4
 * only). The add form below only ever asks for the last 4 digits.
 */

export type SavedMethodKind = 'card' | 'jazzcash';

export interface SavedMethod {
  /** Stable id (created client-side, `pm_<random>`). */
  id: string;
  kind: SavedMethodKind;
  /** Display label, e.g. "Card •••• 4242 (Visa)" or "JazzCash 0300-2001005". */
  label: string;
  /** Card brand, e.g. "Visa" — cards only. */
  brand?: string;
  /** Last 4 digits of the card — cards only. Never a full number. */
  last4?: string;
  /** JazzCash account number as typed — wallets only. */
  accountNumber?: string;
  /** The method Place Order / Confirm Payment uses unless changed. */
  isDefault: boolean;
}

/**
 * Placeholder seed data (Group 5 preview values — the two methods from
 * the design brief): a Visa card ending 4242 (default) and JazzCash
 * 0300-2001005. Seeded ONCE, on first load, for an account that has
 * never saved a method — so the Place Order modal always has a method
 * to show. This is NOT real data: Shaheem's gateway will replace it
 * with the shopkeeper's real saved methods from the backend. If the
 * shopkeeper removes every method, the seed is NOT re-applied (an
 * empty saved list means "I removed them", not "never set up").
 */
export const SEED_DEFAULT_METHODS: Omit<SavedMethod, 'id'>[] = [
  { kind: 'card', label: 'Card •••• 4242 (Visa)', brand: 'Visa', last4: '4242', isDefault: true },
  { kind: 'jazzcash', label: 'JazzCash 0300-2001005', accountNumber: '0300-2001005', isDefault: false },
];

function paymentMethodsKey(userId: string): string {
  return `asan_payment_methods_${userId}`;
}

function newMethodId(): string {
  return `pm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function isValidMethod(m: unknown): m is SavedMethod {
  if (!m || typeof m !== 'object') return false;
  const v = m as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    (v.kind === 'card' || v.kind === 'jazzcash') &&
    typeof v.label === 'string' &&
    v.label.length > 0 &&
    typeof v.isDefault === 'boolean'
  );
}

/**
 * The raw saved list, or null when this account has never saved
 * anything (key absent / unreadable). null ≠ []: [] means the
 * shopkeeper removed every method, and the seed must NOT come back.
 * Returns null on the server (no window) — callers must handle it.
 */
export function getSavedMethods(userId: string | null | undefined): SavedMethod[] | null {
  if (!userId || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(paymentMethodsKey(userId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const methods = parsed.filter(isValidMethod);
    return methods;
  } catch {
    /* corrupted value — treat as never saved so the seed can apply */
    return null;
  }
}

export function saveMethods(userId: string, methods: SavedMethod[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(paymentMethodsKey(userId), JSON.stringify(methods));
  } catch {
    /* storage full / unavailable — the page keeps its in-memory list */
  }
}

/**
 * The list to show: the saved methods, or the placeholder seed when
 * this account has never saved a method (first load). Seeds the store
 * as a side effect so later loads read the same list.
 */
export function ensureSeededMethods(userId: string | null | undefined): SavedMethod[] {
  if (!userId) return [];
  const saved = getSavedMethods(userId);
  if (saved !== null) return saved;
  const seeded: SavedMethod[] = SEED_DEFAULT_METHODS.map((m) => ({ ...m, id: newMethodId() }));
  saveMethods(userId, seeded);
  return seeded;
}

/** The default method (or the first one, or null when there is none). */
export function getDefaultMethod(userId: string | null | undefined): SavedMethod | null {
  if (!userId) return null;
  const methods = ensureSeededMethods(userId);
  return methods.find((m) => m.isDefault) ?? methods[0] ?? null;
}

export function setDefaultMethod(userId: string, methodId: string): SavedMethod[] {
  const methods = ensureSeededMethods(userId).map((m) => ({ ...m, isDefault: m.id === methodId }));
  saveMethods(userId, methods);
  return methods;
}

export function removeMethod(userId: string, methodId: string): SavedMethod[] {
  const remaining = ensureSeededMethods(userId).filter((m) => m.id !== methodId);
  // Removing the default promotes the first remaining method to default.
  if (remaining.length > 0 && !remaining.some((m) => m.isDefault)) {
    remaining[0].isDefault = true;
  }
  saveMethods(userId, remaining);
  return remaining;
}

/** Adds a method (id + default handling done here, not in the page). */
export function addMethod(
  userId: string,
  method: Omit<SavedMethod, 'id' | 'isDefault'> & { isDefault?: boolean },
): SavedMethod[] {
  const methods = ensureSeededMethods(userId);
  const next: SavedMethod = {
    ...method,
    id: newMethodId(),
    isDefault: method.isDefault ?? methods.length === 0,
  };
  const updated = next.isDefault
    ? [...methods.map((m) => ({ ...m, isDefault: false })), next]
    : [...methods, next];
  saveMethods(userId, updated);
  return updated;
}
