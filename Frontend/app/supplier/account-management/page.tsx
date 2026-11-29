// GROUP6-SUPPLIER-FIX 2026-11-29
"use client";

import React, { useEffect, useState } from 'react';
import { PortalHeader } from '@/components/PortalHeader';
import { useAuth } from '@/context/AuthProvider';
import { Loader } from '@/components/ui/loader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  addAccount,
  getSavedAccounts,
  maskedDetail,
  removeAccount,
  setDefaultAccount,
  type SupplierAccount,
  type SupplierAccountKind,
} from '@/lib/supplier-accounts';
import { Landmark, Wallet, Trash2, Check } from 'lucide-react';

/**
 * GROUP6 — Account Management (supplier sidebar page).
 *
 * The supplier's receiving accounts — where released escrow money
 * goes. Saved-accounts list (set default, remove with confirm) +
 * add form with a type selector (Bank Account / JazzCash / Easypaisa)
 * and matching fields per type.
 *
 * UI + connecting only: NO payment logic, NO money movement, NO
 * backend calls here.
 *
 * PLACEHOLDER storage until Shaheem's gateway/backend provides real
 * storage for supplier payout accounts — Ustad: "or baki shaheem bhi
 * dekh lega". The backend storage + the escrow-release-to-supplier-
 * account flow is Shaheem's area; this page is UI + connecting only.
 * Storage is per-account localStorage (lib/supplier-accounts.ts,
 * same pattern as the shopkeeper payment methods). The page ships
 * EMPTY — no seed accounts (unlike the shopkeeper Payment Methods
 * page, which seeds two placeholder methods); Ustad did not approve
 * any seed data here.
 *
 * PRIVACY: a bank account number is never shown in full — list rows
 * show only the last 4 digits (`•••• 1234`).
 */
export default function SupplierAccountManagementPage() {
  const { user, loading: authLoading } = useAuth();
  const [accounts, setAccounts] = useState<SupplierAccount[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [kind, setKind] = useState<SupplierAccountKind>('bank');
  const [bankName, setBankName] = useState('');
  const [accountTitle, setAccountTitle] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [iban, setIban] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const userId = user?.id ?? null;

  // First load: read the saved accounts. No seeding — null (never
  // saved) and [] (removed all) both mean the empty state.
  useEffect(() => {
    if (authLoading || !userId) return;
    setAccounts(getSavedAccounts(userId) ?? []);
    setLoaded(true);
  }, [authLoading, userId]);

  if (authLoading || !loaded) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader />
      </div>
    );
  }

  if (!user) {
    return <p className="text-sm text-slate-500">Sign in to manage your accounts.</p>;
  }

  const resetForm = () => {
    setBankName('');
    setAccountTitle('');
    setAccountNumber('');
    setIban('');
    setMobileNumber('');
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setNotice(null);
    if (!userId) return;
    if (kind === 'bank') {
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
        setFormError('Enter a valid account number (digits only, at least 8 digits). The full number is never shown in the list — only the last 4 digits.');
        return;
      }
      if (ibanValue && !/^PK\d{2}[A-Z0-9]{20}$/.test(ibanValue)) {
        setFormError('Enter a valid IBAN, e.g. PK36SCBL0000001123456702 (PK + 22 characters), or leave it blank.');
        return;
      }
      const last4 = number.slice(-4);
      const label = `${name} •••• ${last4}`;
      setAccounts(
        addAccount(userId, {
          kind: 'bank',
          label,
          bankName: name,
          accountTitle: title,
          accountNumber: number,
          last4,
          ...(ibanValue ? { iban: ibanValue } : {}),
        }),
      );
      resetForm();
      setNotice(`Added ${label}.`);
    } else {
      const walletName = kind === 'jazzcash' ? 'JazzCash' : 'Easypaisa';
      const title = accountTitle.trim();
      const number = mobileNumber.trim();
      if (!title) {
        setFormError('Enter the account title (the name on the account).');
        return;
      }
      if (!/^03\d{9}$/.test(number)) {
        setFormError(`Enter a valid ${walletName} number, e.g. 0300-2001005 (11 digits starting with 03).`);
        return;
      }
      const label = `${walletName} ${number}`;
      setAccounts(
        addAccount(userId, {
          kind,
          label,
          accountTitle: title,
          mobileNumber: number,
        }),
      );
      resetForm();
      setNotice(`Added ${label}.`);
    }
  };

  const handleRemove = (account: SupplierAccount) => {
    if (!userId) return;
    const ok = window.confirm(`Remove ${account.label}?\n\nYou can add it again later.`);
    if (!ok) return;
    setAccounts(removeAccount(userId, account.id));
    setNotice(`Removed ${account.label}.`);
  };

  const handleSetDefault = (account: SupplierAccount) => {
    if (!userId) return;
    setAccounts(setDefaultAccount(userId, account.id));
    setNotice(`${account.label} is now your default receiving account.`);
  };

  const kindLabel = (account: SupplierAccount) =>
    account.kind === 'bank' ? 'Bank Account' : account.kind === 'jazzcash' ? 'JazzCash' : 'Easypaisa';

  return (
    <div className="space-y-4">
      <PortalHeader
        title="Account Management"
        subtitle="Supplier Portal"
        hideSearch
      />

      {notice && (
        <div className="flex items-start justify-between gap-3 rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-700 dark:text-emerald-300">
          <span>✅ {notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-bold leading-none" aria-label="Dismiss">
            ×
          </button>
        </div>
      )}

      {/* Saved accounts */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-2">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">Saved accounts</h2>
        {accounts.length === 0 && (
          <p className="text-xs text-slate-500">No accounts saved yet. Add an account below — released escrow money will be sent to your default account.</p>
        )}
        {accounts.map((account) => (
          <div key={account.id} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-3 min-w-0">
              {account.kind === 'bank' ? (
                <Landmark className="w-5 h-5 text-asan-accent shrink-0" />
              ) : (
                <Wallet className="w-5 h-5 text-asan-accent shrink-0" />
              )}
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                  {kindLabel(account)} · {maskedDetail(account)}
                </p>
                <p className="text-xs text-slate-500 truncate">{account.accountTitle}</p>
                {account.isDefault && (
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1">
                    <Check className="w-3 h-3" /> Default
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!account.isDefault && (
                <button
                  type="button"
                  onClick={() => handleSetDefault(account)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
                >
                  Set default
                </button>
              )}
              <button
                type="button"
                onClick={() => handleRemove(account)}
                aria-label={`Remove ${account.label}`}
                className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40 transition"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Add form — bank: full number stored, only last 4 ever shown. */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">Add account</h2>
        <form onSubmit={handleAdd} className="space-y-3">
          <div className="flex gap-2">
            {(
              [
                { value: 'bank', label: 'Bank Account' },
                { value: 'jazzcash', label: 'JazzCash' },
                { value: 'easypaisa', label: 'Easypaisa' },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => setKind(option.value)}
                className={`flex-1 px-3 py-2 rounded-xl text-xs font-bold border transition ${kind === option.value ? 'bg-asan-dark text-white border-asan-dark' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
              >
                {option.label}
              </button>
            ))}
          </div>

          {kind === 'bank' ? (
            <>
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
              <p className="text-xs text-slate-400">Only the last 4 digits of the account number are ever shown in the list — never the full number.</p>
            </>
          ) : (
            <>
              <Input
                label={`${kind === 'jazzcash' ? 'JazzCash' : 'Easypaisa'} number`}
                value={mobileNumber}
                onChange={(e) => setMobileNumber(e.target.value.replace(/[^\d-]/g, '').slice(0, 12))}
                placeholder="0300-2001005"
                inputMode="tel"
              />
              <Input
                label="Account title"
                value={accountTitle}
                onChange={(e) => setAccountTitle(e.target.value)}
                placeholder="Name on the account"
              />
            </>
          )}

          {formError && (
            <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">⚠️ {formError}</p>
          )}
          <Button type="submit">Add Account</Button>
        </form>
      </div>
    </div>
  );
}
