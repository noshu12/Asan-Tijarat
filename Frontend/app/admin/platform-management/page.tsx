// ADMIN-PAYMENT-PAGES 2026-11-29
"use client";

import React, { useEffect, useState } from 'react';
import { PortalHeader } from '@/components/PortalHeader';
import { Loader } from '@/components/ui/loader';
import { ShieldCheck, Percent, Wallet, Banknote, Landmark, Trash2 } from 'lucide-react';
import { api, type AdminPaymentRow, type AdminPaymentSummary } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatPKR, formatDate } from '@/lib/utils';
import {
  addWithdrawal,
  getWithdrawalAccount,
  getWithdrawals,
  maskedAccountLabel,
  removeWithdrawalAccount,
  saveWithdrawalAccount,
  totalWithdrawn,
  type PlatformWithdrawal,
  type PlatformWithdrawalAccount,
} from '@/lib/platform-withdrawals';

/**
 * Platform Management — the platform's own fees: what was collected
 * (the 2% kept on each order), what is available to withdraw, and
 * what was withdrawn. Fees come from the backend (GET
 * /api/admin/payments summary + list); the withdrawal account and the
 * withdrawals themselves are PLACEHOLDER localStorage until Shaheem's
 * gateway/backend replaces them (see lib/platform-withdrawals.ts).
 *
 * Withdrawals go to the platform's ONE saved withdrawal account —
 * the Withdraw button stays disabled until that account is saved.
 * This page is UI + connecting only: no money moves here.
 */

interface HistoryRow {
  key: string;
  date: string;
  kind: 'fee' | 'withdrawal';
  detail: string;
  amount: number;
}

export default function PlatformManagementPage() {
  const { user, loading: authLoading } = useAuth();
  const [summary, setSummary] = useState<AdminPaymentSummary | null>(null);
  const [orders, setOrders] = useState<AdminPaymentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Placeholder store (platform-level localStorage — no user id).
  const [account, setAccount] = useState<PlatformWithdrawalAccount | null>(null);
  const [withdrawals, setWithdrawals] = useState<PlatformWithdrawal[]>([]);
  const [storeLoaded, setStoreLoaded] = useState(false);

  // Withdraw form.
  const [amount, setAmount] = useState('');
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  // Add-account form (shown only while no account is saved).
  const [bankName, setBankName] = useState('');
  const [accountTitle, setAccountTitle] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [iban, setIban] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    setAccount(getWithdrawalAccount());
    setWithdrawals(getWithdrawals() ?? []);
    setStoreLoaded(true);
  }, []);

  useEffect(() => {
    if (authLoading) return;
    let mounted = true;
    if (!user || (user.role !== 'admin' && user.role !== 'subadmin')) {
      if (mounted) setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    // One call serves both the summary cards and the fees-in history:
    // the latest 50 orders, filtered client-side to released / paid
    // for the history rows. The summary totals are authoritative even
    // when the history below only shows the latest page.
    api.admin
      .listPayments({ page: 1, limit: 50 })
      .then((res) => {
        if (!mounted) return;
        setSummary(res.summary ?? null);
        setOrders(res.orders ?? []);
      })
      .catch((err) => { if (mounted) setError(err instanceof Error ? err.message : 'Failed to load platform fees.'); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [user, authLoading]);

  if (authLoading || !storeLoaded) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader />
      </div>
    );
  }

  if (!user || (user.role !== 'admin' && user.role !== 'subadmin')) {
    return (
      <div className="text-center py-20 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-8">
        <ShieldCheck className="w-10 h-10 text-red-400 mx-auto mb-3" />
        <h3 className="text-lg font-bold text-slate-900 dark:text-white">Admins only</h3>
        <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">Sign in with an admin or sub-admin account to manage platform fees.</p>
      </div>
    );
  }

  const feesCollected = summary?.feesCollected ?? 0;
  const withdrawnTotal = totalWithdrawn(withdrawals);
  const available = Math.max(0, feesCollected - withdrawnTotal);

  // Fees in: released / paid orders only, each with its STORED
  // platformFee — never computed here.
  const feesIn = orders.filter((o) => o.paymentStatus === 'released' || o.paymentStatus === 'paid');
  const history: HistoryRow[] = [
    ...feesIn.map((o) => ({
      key: `fee-${o.id}`,
      date: o.updatedAt || o.createdAt,
      kind: 'fee' as const,
      detail: `Fee from ${o.orderNumber} (${o.buyerName} → ${o.supplierName})`,
      amount: o.platformFee ?? 0,
    })),
    ...withdrawals.map((w) => ({
      key: `wd-${w.id}`,
      date: w.createdAt,
      kind: 'withdrawal' as const,
      detail: `Withdrawal to ${w.accountLabel}`,
      amount: -w.amount,
    })),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const resetAccountForm = () => {
    setBankName('');
    setAccountTitle('');
    setAccountNumber('');
    setIban('');
  };

  const handleAddAccount = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setNotice(null);
    const name = bankName.trim();
    const title = accountTitle.trim();
    const number = accountNumber.replace(/[\s-]/g, '');
    const ibanValue = iban.replace(/\s/g, '').toUpperCase();
    if (!name) {
      setFormError('Enter the bank name.');
      return;
    }
    if (!title) {
      setFormError('Enter the account title (the name on the account).');
      return;
    }
    if (!/^\d{8,}$/.test(number)) {
      setFormError('Enter a valid account number (digits only, at least 8 digits). The full number is never shown — only the last 4 digits.');
      return;
    }
    if (ibanValue && !/^PK\d{2}[A-Z0-9]{20}$/.test(ibanValue)) {
      setFormError('Enter a valid IBAN, e.g. PK36SCBL0000001123456702 (PK + 22 characters), or leave it blank.');
      return;
    }
    const saved = saveWithdrawalAccount({
      bankName: name,
      accountTitle: title,
      accountNumber: number,
      ...(ibanValue ? { iban: ibanValue } : {}),
    });
    setAccount(saved);
    resetAccountForm();
    setNotice(`Withdrawal account saved: ${maskedAccountLabel(saved)}.`);
  };

  const handleRemoveAccount = () => {
    if (!account) return;
    const ok = window.confirm(`Remove the withdrawal account (${maskedAccountLabel(account)})?\n\nWithdrawals stay disabled until a new account is saved.`);
    if (!ok) return;
    removeWithdrawalAccount();
    setAccount(null);
    setNotice('Withdrawal account removed.');
  };

  const handleWithdraw = (e: React.FormEvent) => {
    e.preventDefault();
    setWithdrawError(null);
    setNotice(null);
    if (!account) {
      setWithdrawError('Save the platform withdrawal account below first.');
      return;
    }
    const value = Number(amount);
    if (!Number.isFinite(value) || value <= 0) {
      setWithdrawError('Enter an amount greater than 0.');
      return;
    }
    if (value > available) {
      setWithdrawError(`Only ${formatPKR(available)} is available to withdraw.`);
      return;
    }
    // Placeholder record only — no money moves here; Shaheem's
    // gateway/backend will replace this with the real withdrawal flow.
    const label = maskedAccountLabel(account);
    setWithdrawals(addWithdrawal(value, label));
    setAmount('');
    setNotice(`Withdrew ${formatPKR(value)} to ${label}.`);
  };

  return (
    <div className="space-y-4">
      <PortalHeader
        title="Platform Management"
        subtitle="Platform fees — collected and withdrawn"
        hideSearch
      />

      {error && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
          ⚠️ {error}
        </div>
      )}

      {notice && (
        <div className="flex items-start justify-between gap-3 rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-700 dark:text-emerald-300">
          <span>✅ {notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-bold leading-none" aria-label="Dismiss">
            ×
          </button>
        </div>
      )}

      {/* Summary cards — totals from the payments endpoint summary;
          Available Balance is fees collected minus recorded withdrawals. */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <div className="flex items-center gap-2">
            <Percent className="w-4 h-4 text-asan-accent shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Total Fees Collected</p>
          </div>
          <p className="text-xl font-bold text-slate-900 dark:text-white mt-2 whitespace-nowrap">{formatPKR(feesCollected)}</p>
          <p className="text-xs text-slate-400 mt-1">{summary ? `${summary.counts.total} order${summary.counts.total === 1 ? '' : 's'} in total` : '—'}</p>
        </div>
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Available Balance</p>
          </div>
          <p className="text-xl font-bold text-slate-900 dark:text-white mt-2 whitespace-nowrap">{formatPKR(available)}</p>
          <p className="text-xs text-slate-400 mt-1">Fees collected minus withdrawals</p>
        </div>
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <div className="flex items-center gap-2">
            <Banknote className="w-4 h-4 text-asan-accent shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Total Withdrawn</p>
          </div>
          <p className="text-xl font-bold text-slate-900 dark:text-white mt-2 whitespace-nowrap">{formatPKR(withdrawnTotal)}</p>
          <p className="text-xs text-slate-400 mt-1">{withdrawals.length} withdrawal{withdrawals.length === 1 ? '' : 's'} recorded</p>
        </div>
      </div>

      {/* Withdraw — disabled until a withdrawal account is saved. */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">Withdraw fees</h2>
        <p className="text-xs text-slate-500">
          Withdrawals go to the platform&apos;s saved withdrawal account below
          {account ? ` (${maskedAccountLabel(account)})` : ' — save one first'}.
        </p>
        <form onSubmit={handleWithdraw} className="flex flex-col sm:flex-row gap-3 sm:items-end">
          <div className="flex-1">
            <Input
              label="Amount (Rs)"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
              placeholder="e.g. 5000"
              inputMode="decimal"
              disabled={!account}
            />
          </div>
          <Button type="submit" disabled={!account || available <= 0}>
            Withdraw
          </Button>
        </form>
        {!account && (
          <p className="text-xs text-slate-400">Save the platform withdrawal account below to enable withdrawals.</p>
        )}
        {account && available <= 0 && (
          <p className="text-xs text-slate-400">Nothing available to withdraw yet — fees appear here once orders are released.</p>
        )}
        {withdrawError && (
          <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">⚠️ {withdrawError}</p>
        )}
      </div>

      {/* Withdrawal account — ONE platform account (masked display). */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">Withdrawal account</h2>
        {account ? (
          <div className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-3 min-w-0">
              <Landmark className="w-5 h-5 text-asan-accent shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                  {account.bankName} · •••• {account.last4}
                </p>
                <p className="text-xs text-slate-500 truncate">{account.accountTitle}</p>
                {account.iban && (
                  <p className="text-xs text-slate-400 truncate">IBAN saved</p>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={handleRemoveAccount}
              aria-label={`Remove ${maskedAccountLabel(account)}`}
              className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40 transition shrink-0"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <>
            <p className="text-xs text-slate-500">No withdrawal account saved yet. Add the platform&apos;s account — fees are withdrawn to this account only.</p>
            <form onSubmit={handleAddAccount} className="space-y-3">
              <Input
                label="Bank name"
                value={bankName}
                onChange={(e) => setBankName(e.target.value)}
                placeholder="e.g. HBL"
              />
              <Input
                label="Account title"
                value={accountTitle}
                onChange={(e) => setAccountTitle(e.target.value)}
                placeholder="Name on the account"
              />
              <Input
                label="Account number"
                value={accountNumber}
                onChange={(e) => setAccountNumber(e.target.value.replace(/[^\d\s-]/g, ''))}
                placeholder="e.g. 12345678901234"
                inputMode="numeric"
              />
              <Input
                label="IBAN (optional)"
                value={iban}
                onChange={(e) => setIban(e.target.value.replace(/[^A-Za-z0-9\s]/g, '').toUpperCase())}
                placeholder="PK36SCBL0000001123456702"
              />
              <p className="text-xs text-slate-400">Only the last 4 digits of the account number are ever shown — never the full number.</p>
              {formError && (
                <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">⚠️ {formError}</p>
              )}
              <Button type="submit">Save Account</Button>
            </form>
          </>
        )}
      </div>

      {/* History — fees in (backend) + withdrawals out (placeholder). */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">History</h2>
        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader />
          </div>
        ) : history.length === 0 ? (
          <p className="text-xs text-slate-500">No fees collected and no withdrawals yet.</p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="min-w-[560px] w-full text-left text-sm">
                <thead className="text-xs font-semibold uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-2 py-2">Date</th>
                    <th className="px-2 py-2">Type</th>
                    <th className="px-2 py-2">Detail</th>
                    <th className="px-2 py-2 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {history.map((row) => (
                    <tr key={row.key}>
                      <td className="px-2 py-2 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">{formatDate(row.date)}</td>
                      <td className="px-2 py-2 text-xs font-bold text-slate-900 dark:text-white whitespace-nowrap">
                        {row.kind === 'fee' ? 'Fee in' : 'Withdrawal'}
                      </td>
                      <td className="px-2 py-2 text-xs text-slate-500 min-w-0">{row.detail}</td>
                      <td className={`px-2 py-2 text-xs font-bold text-right whitespace-nowrap ${row.amount >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`}>
                        {row.amount >= 0 ? `+ ${formatPKR(row.amount)}` : `− ${formatPKR(-row.amount)}`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {withdrawals.length === 0 && (
              <p className="text-xs text-slate-400">No withdrawals yet — withdrawals will appear here once recorded. (No withdrawal rows are shown until one is recorded.)</p>
            )}
            {feesIn.length === 0 && (
              <p className="text-xs text-slate-400">No fees collected yet — fee rows appear here once orders are released.</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
