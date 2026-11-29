// GROUP6-SUPPLIER-FIX 2026-11-29
/**
 * Saved supplier receiving accounts (Group 6, supplier portal).
 *
 * UI + connecting only — NO payment logic, NO money movement, NO
 * backend calls here. This is a local per-account store until
 * Shaheem's payment gateway / backend provides real storage for
 * supplier payout accounts.
 *
 * PLACEHOLDER storage until Shaheem's gateway/backend provides real
 * storage for supplier payout accounts — Ustad: "or baki shaheem bhi
 * dekh lega". The backend storage + the escrow-release-to-supplier-
 * account flow is Shaheem's area; this page is UI + connecting only.
 *
 * Same pattern as the shopkeeper saved methods in
 * Frontend/lib/payment-methods.ts: one localStorage key per account
 * (`asan_supplier_accounts_${userId}`), so the accounts survive a
 * sign-out and never leak from one account to another.
 *
 * NO SEED DATA here (unlike payment-methods.ts): the page ships
 * empty — Ustad did not approve any seed accounts for suppliers.
 * getSavedAccounts() returns null when this account has never saved
 * anything, [] when the supplier removed every account.
 *
 * PRIVACY: a bank account number is NEVER displayed in full — list
 * rows show only the last 4 digits (`•••• 1234`). The full number
 * lives only in localStorage (same as the JazzCash number in
 * payment-methods.ts) and is never rendered anywhere.
 */

export type SupplierAccountKind = 'bank' | 'jazzcash' | 'easypaisa';

export interface SupplierAccount {
  /** Stable id (created client-side, `sa_<random>`). */
  id: string;
  kind: SupplierAccountKind;
  /** Display label, e.g. "HBL •••• 1234" or "JazzCash 0300-2001005". */
  label: string;
  /** Bank name — bank accounts only. */
  bankName?: string;
  /** Account holder title — all kinds. */
  accountTitle: string;
  /** Full bank account number — bank accounts only. Never displayed. */
  accountNumber?: string;
  /** Last 4 digits of the bank account — bank accounts only. */
  last4?: string;
  /** IBAN — bank accounts only, optional. Never displayed in a list row. */
  iban?: string;
  /** Wallet mobile number — JazzCash / Easypaisa only. */
  mobileNumber?: string;
  /** The account released escrow money goes to unless changed. */
  isDefault: boolean;
}

function supplierAccountsKey(userId: string): string {
  return `asan_supplier_accounts_${userId}`;
}

function newAccountId(): string {
  return `sa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function isValidAccount(a: unknown): a is SupplierAccount {
  if (!a || typeof a !== 'object') return false;
  const v = a as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    (v.kind === 'bank' || v.kind === 'jazzcash' || v.kind === 'easypaisa') &&
    typeof v.label === 'string' &&
    v.label.length > 0 &&
    typeof v.accountTitle === 'string' &&
    v.accountTitle.length > 0 &&
    typeof v.isDefault === 'boolean'
  );
}

/**
 * The raw saved list, or null when this account has never saved
 * anything (key absent / unreadable). null ≠ []: [] means the
 * supplier removed every account. Returns null on the server (no
 * window) — callers must handle it. No seeding: a first load reads
 * null and the page shows the empty state.
 */
export function getSavedAccounts(userId: string | null | undefined): SupplierAccount[] | null {
  if (!userId || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(supplierAccountsKey(userId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(isValidAccount);
  } catch {
    /* corrupted value — treat as never saved so the page shows empty */
    return null;
  }
}

export function saveAccounts(userId: string, accounts: SupplierAccount[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(supplierAccountsKey(userId), JSON.stringify(accounts));
  } catch {
    /* storage full / unavailable — the page keeps its in-memory list */
  }
}

/** The default account (or the first one, or null when there is none). */
export function getDefaultAccount(userId: string | null | undefined): SupplierAccount | null {
  if (!userId) return null;
  const accounts = getSavedAccounts(userId) ?? [];
  return accounts.find((a) => a.isDefault) ?? accounts[0] ?? null;
}

export function setDefaultAccount(userId: string, accountId: string): SupplierAccount[] {
  const accounts = (getSavedAccounts(userId) ?? []).map((a) => ({ ...a, isDefault: a.id === accountId }));
  saveAccounts(userId, accounts);
  return accounts;
}

export function removeAccount(userId: string, accountId: string): SupplierAccount[] {
  const remaining = (getSavedAccounts(userId) ?? []).filter((a) => a.id !== accountId);
  // Removing the default promotes the first remaining account to default.
  if (remaining.length > 0 && !remaining.some((a) => a.isDefault)) {
    remaining[0].isDefault = true;
  }
  saveAccounts(userId, remaining);
  return remaining;
}

/** Adds an account (id + default handling done here, not in the page). */
export function addAccount(
  userId: string,
  account: Omit<SupplierAccount, 'id' | 'isDefault'> & { isDefault?: boolean },
): SupplierAccount[] {
  const accounts = getSavedAccounts(userId) ?? [];
  const next: SupplierAccount = {
    ...account,
    id: newAccountId(),
    isDefault: account.isDefault ?? accounts.length === 0,
  };
  const updated = next.isDefault
    ? [...accounts.map((a) => ({ ...a, isDefault: false })), next]
    : [...accounts, next];
  saveAccounts(userId, updated);
  return updated;
}

/** Masked detail for a list row — bank accounts show last 4 only. */
export function maskedDetail(account: SupplierAccount): string {
  if (account.kind === 'bank') {
    return account.last4 ? `•••• ${account.last4}` : '••••';
  }
  return account.mobileNumber ?? '';
}
