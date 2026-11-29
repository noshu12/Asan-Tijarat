// ADMIN-PAYMENT-PAGES 2026-11-29
/**
 * Platform withdrawal account + withdrawals (Platform Management page).
 *
 * UI + connecting only — NO payment logic, NO money movement, NO
 * backend calls here. This is a local store until Shaheem's payment
 * gateway / backend provides real storage for the platform's
 * withdrawal account and the real withdrawal flow.
 *
 * PLACEHOLDER storage until Shaheem's gateway/backend replaces it —
 * Ustad: "wo shaheem karega". The backend storage + the real
 * fee-withdrawal flow is Shaheem's area; this page is UI +
 * connecting only.
 *
 * Mirrors Frontend/lib/supplier-accounts.ts (Group 6) exactly in
 * pattern — same localStorage read/write shape, same masking rule,
 * same "null = never saved" meaning — with two deliberate differences:
 *
 *   1. ONE account, not a list: the platform has a single withdrawal
 *      account (Bank Name / Account Title / Account Number / IBAN
 *      optional), where collected platform fees are withdrawn to.
 *   2. Platform-level keys, NOT per-user keys: the withdrawal
 *      account belongs to the PLATFORM, not to any one admin or
 *      sub-admin, so every admin sees the same account and the same
 *      withdrawals. A per-user key would split the platform's money
 *      across admins — hence `asan_platform_withdrawal_account` /
 *      `asan_platform_withdrawals` with no user id in them.
 *
 * NO SEED DATA here: the page ships empty — no saved account, no
 * withdrawals — until the platform saves its account and records a
 * withdrawal. getWithdrawalAccount() returns null when nothing was
 * ever saved; getWithdrawals() returns null when nothing was ever
 * recorded (and [] only once withdrawals existed and were all
 * removed — there is no remove-all, so [] is not expected in
 * practice; callers treat null and [] the same: the empty state).
 *
 * PRIVACY: a bank account number is NEVER displayed in full — the
 * saved-account display shows only the last 4 digits
 * (`•••• 1234`). The full number lives only in localStorage and is
 * never rendered anywhere.
 */

export interface PlatformWithdrawalAccount {
  /** Stable id (created client-side, `pwa_<random>`). */
  id: string;
  /** Bank name, e.g. "HBL". */
  bankName: string;
  /** Account holder title — the name on the account. */
  accountTitle: string;
  /** Full bank account number. Never displayed. */
  accountNumber: string;
  /** Last 4 digits of the bank account. */
  last4: string;
  /** IBAN — optional. Never displayed in full. */
  iban?: string;
}

export interface PlatformWithdrawal {
  /** Stable id (created client-side, `pw_<random>`). */
  id: string;
  /** Amount withdrawn (PKR). */
  amount: number;
  /** Masked label of the account it went to, e.g. "HBL •••• 1234". */
  accountLabel: string;
  /** ISO date string of when the withdrawal was recorded. */
  createdAt: string;
}

const WITHDRAWAL_ACCOUNT_KEY = 'asan_platform_withdrawal_account';
const WITHDRAWALS_KEY = 'asan_platform_withdrawals';

function newAccountId(): string {
  return `pwa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function newWithdrawalId(): string {
  return `pw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function isValidAccount(a: unknown): a is PlatformWithdrawalAccount {
  if (!a || typeof a !== 'object') return false;
  const v = a as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.bankName === 'string' &&
    v.bankName.length > 0 &&
    typeof v.accountTitle === 'string' &&
    v.accountTitle.length > 0 &&
    typeof v.accountNumber === 'string' &&
    v.accountNumber.length > 0 &&
    typeof v.last4 === 'string' &&
    v.last4.length > 0
  );
}

function isValidWithdrawal(w: unknown): w is PlatformWithdrawal {
  if (!w || typeof w !== 'object') return false;
  const v = w as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    typeof v.amount === 'number' &&
    Number.isFinite(v.amount) &&
    typeof v.accountLabel === 'string' &&
    v.accountLabel.length > 0 &&
    typeof v.createdAt === 'string' &&
    v.createdAt.length > 0
  );
}

/**
 * The saved platform withdrawal account, or null when none was ever
 * saved (key absent / unreadable). Returns null on the server (no
 * window) — callers must handle it. No seeding: a first load reads
 * null and the page shows the empty state.
 */
export function getWithdrawalAccount(): PlatformWithdrawalAccount | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WITHDRAWAL_ACCOUNT_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidAccount(parsed) ? parsed : null;
  } catch {
    /* corrupted value — treat as never saved so the page shows empty */
    return null;
  }
}

/** Saves (or replaces) the platform's ONE withdrawal account. */
export function saveWithdrawalAccount(
  account: Omit<PlatformWithdrawalAccount, 'id' | 'last4'>,
): PlatformWithdrawalAccount {
  const number = account.accountNumber.replace(/[\s-]/g, '');
  const saved: PlatformWithdrawalAccount = {
    ...account,
    accountNumber: number,
    id: newAccountId(),
    last4: number.slice(-4),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(WITHDRAWAL_ACCOUNT_KEY, JSON.stringify(saved));
    } catch {
      /* storage full / unavailable — the page keeps its in-memory copy */
    }
  }
  return saved;
}

/** Removes the saved withdrawal account (or null when there is none). */
export function removeWithdrawalAccount(): null {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(WITHDRAWAL_ACCOUNT_KEY);
    } catch {
      /* storage unavailable — the page keeps its in-memory state */
    }
  }
  return null;
}

/**
 * The recorded withdrawals (newest first), or null when none were
 * ever recorded (key absent / unreadable). Returns null on the server
 * (no window) — callers must handle it. No seeding: a first load
 * reads null and the history shows the honest empty state.
 */
export function getWithdrawals(): PlatformWithdrawal[] | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WITHDRAWALS_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter(isValidWithdrawal);
  } catch {
    /* corrupted value — treat as never recorded so the page shows empty */
    return null;
  }
}

function saveWithdrawals(withdrawals: PlatformWithdrawal[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WITHDRAWALS_KEY, JSON.stringify(withdrawals));
  } catch {
    /* storage full / unavailable — the page keeps its in-memory list */
  }
}

/** Records a withdrawal (newest first) and returns the updated list. */
export function addWithdrawal(amount: number, accountLabel: string): PlatformWithdrawal[] {
  const entry: PlatformWithdrawal = {
    id: newWithdrawalId(),
    amount,
    accountLabel,
    createdAt: new Date().toISOString(),
  };
  const updated = [entry, ...(getWithdrawals() ?? [])];
  saveWithdrawals(updated);
  return updated;
}

/** Total withdrawn so far (0 when nothing was ever recorded). */
export function totalWithdrawn(withdrawals: PlatformWithdrawal[] | null | undefined): number {
  return (withdrawals ?? []).reduce((sum, w) => sum + w.amount, 0);
}

/** Masked label for display — bank name + last 4 only, e.g. "HBL •••• 1234". */
export function maskedAccountLabel(account: PlatformWithdrawalAccount): string {
  return `${account.bankName} •••• ${account.last4}`;
}
