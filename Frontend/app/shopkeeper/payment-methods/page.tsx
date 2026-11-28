// GROUP5-SHOPKEEPER-FIX 2026-11-29
"use client";

import React, { useEffect, useState } from 'react';
import { PortalHeader } from '@/components/PortalHeader';
import { useAuth } from '@/context/AuthProvider';
import { Loader } from '@/components/ui/loader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  addMethod,
  ensureSeededMethods,
  getSavedMethods,
  removeMethod,
  setDefaultMethod,
  type SavedMethod,
  type SavedMethodKind,
} from '@/lib/payment-methods';
import { CreditCard, Wallet, Trash2, Check } from 'lucide-react';

/**
 * GROUP5 — Payment Methods (shopkeeper sidebar page).
 *
 * UI + connecting only: list saved methods, set default, add, remove.
 * NO payment is processed here and no gateway logic lives here —
 * Shaheem's gateway owns payment processing and will replace the
 * storage below with real backend storage.
 *
 * Storage is per-account localStorage (lib/payment-methods.ts, same
 * pattern as the notification switches). On FIRST load for an account
 * with no saved methods, the two placeholder methods from the design
 * brief are seeded (Card •••• 4242 Visa, default; JazzCash
 * 0300-2001005) so the Place Order modal always has a method to show.
 * That seed is PLACEHOLDER data, not the shopkeeper's real methods —
 * it disappears once Shaheem's gateway provides real storage.
 *
 * PRIVACY: a card number is never stored in full — the form only asks
 * for the last 4 digits, and only those are saved.
 */
export default function ShopkeeperPaymentMethodsPage() {
  const { user, loading: authLoading } = useAuth();
  const [methods, setMethods] = useState<SavedMethod[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [kind, setKind] = useState<SavedMethodKind>('card');
  const [brand, setBrand] = useState('Visa');
  const [last4, setLast4] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const userId = user?.id ?? null;

  // First load: seed the two placeholder methods only when this
  // account has never saved anything (getSavedMethods() === null).
  // An empty saved list ([]) means the shopkeeper removed them all —
  // the seed must NOT come back.
  useEffect(() => {
    if (authLoading || !userId) return;
    if (getSavedMethods(userId) === null) {
      setMethods(ensureSeededMethods(userId));
      setNotice('Two placeholder methods were added so you can see how this works — replace them with your real payment methods. Real saved methods will come from the payment gateway.');
    } else {
      setMethods(ensureSeededMethods(userId));
    }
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
    return <p className="text-sm text-slate-500">Sign in to manage your payment methods.</p>;
  }

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setNotice(null);
    if (!userId) return;
    if (kind === 'card') {
      if (!/^\d{4}$/.test(last4.trim())) {
        setFormError('Enter the last 4 digits of the card (4 digits). The full card number is never stored here.');
        return;
      }
      const label = `Card •••• ${last4.trim()} (${brand})`;
      setMethods(addMethod(userId, { kind: 'card', label, brand, last4: last4.trim() }));
      setLast4('');
      setNotice(`Added ${label}.`);
    } else {
      const number = accountNumber.trim();
      if (!/^03\d{9}$/.test(number)) {
        setFormError('Enter a valid JazzCash number, e.g. 0300-2001005 (11 digits starting with 03).');
        return;
      }
      const label = `JazzCash ${number}`;
      setMethods(addMethod(userId, { kind: 'jazzcash', label, accountNumber: number }));
      setAccountNumber('');
      setNotice(`Added ${label}.`);
    }
  };

  const handleRemove = (method: SavedMethod) => {
    if (!userId) return;
    const ok = window.confirm(`Remove ${method.label}?\n\nYou can add it again later.`);
    if (!ok) return;
    setMethods(removeMethod(userId, method.id));
    setNotice(`Removed ${method.label}.`);
  };

  const handleSetDefault = (method: SavedMethod) => {
    if (!userId) return;
    setMethods(setDefaultMethod(userId, method.id));
    setNotice(`${method.label} is now your default payment method.`);
  };

  return (
    <div className="space-y-4">
      <PortalHeader
        title="Payment Methods"
        subtitle="Shopkeeper Portal"
      />

      {notice && (
        <div className="flex items-start justify-between gap-3 rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-700 dark:text-emerald-300">
          <span>✅ {notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="font-bold leading-none" aria-label="Dismiss">
            ×
          </button>
        </div>
      )}

      {/* Saved methods */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-2">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">Saved methods</h2>
        {methods.length === 0 && (
          <p className="text-xs text-slate-500">No payment method saved yet. Add one below — it will be shown at Place Order and used by Confirm Payment.</p>
        )}
        {methods.map((method) => (
          <div key={method.id} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-3 min-w-0">
              {method.kind === 'card' ? (
                <CreditCard className="w-5 h-5 text-asan-accent shrink-0" />
              ) : (
                <Wallet className="w-5 h-5 text-asan-accent shrink-0" />
              )}
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 dark:text-white truncate">{method.label}</p>
                {method.isDefault && (
                  <p className="text-xs text-emerald-600 dark:text-emerald-400 font-bold flex items-center gap-1">
                    <Check className="w-3 h-3" /> Default
                  </p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {!method.isDefault && (
                <button
                  type="button"
                  onClick={() => handleSetDefault(method)}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
                >
                  Set default
                </button>
              )}
              <button
                type="button"
                onClick={() => handleRemove(method)}
                aria-label={`Remove ${method.label}`}
                className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40 transition"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Add form — card: last 4 digits only. No full number anywhere. */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
        <h2 className="text-sm font-bold text-slate-900 dark:text-white">Add payment method</h2>
        <form onSubmit={handleAdd} className="space-y-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setKind('card')}
              className={`flex-1 px-3 py-2 rounded-xl text-xs font-bold border transition ${kind === 'card' ? 'bg-asan-dark text-white border-asan-dark' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
            >
              Card
            </button>
            <button
              type="button"
              onClick={() => setKind('jazzcash')}
              className={`flex-1 px-3 py-2 rounded-xl text-xs font-bold border transition ${kind === 'jazzcash' ? 'bg-asan-dark text-white border-asan-dark' : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}`}
            >
              JazzCash
            </button>
          </div>

          {kind === 'card' ? (
            <>
              <label className="block text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Card brand</span>
                <select
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs dark:bg-slate-900 dark:border-slate-700 dark:text-white focus:outline-none"
                >
                  <option value="Visa">Visa</option>
                  <option value="Mastercard">Mastercard</option>
                  <option value="Debit card">Debit card</option>
                </select>
              </label>
              <Input
                label="Last 4 digits of the card"
                value={last4}
                onChange={(e) => setLast4(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="4242"
                inputMode="numeric"
                maxLength={4}
              />
              <p className="text-xs text-slate-400">Only the last 4 digits are saved — never the full card number. The card itself is charged through the payment gateway, not here.</p>
            </>
          ) : (
            <Input
              label="JazzCash number"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value.replace(/[^\d-]/g, '').slice(0, 12))}
              placeholder="0300-2001005"
              inputMode="tel"
            />
          )}

          {formError && (
            <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">⚠️ {formError}</p>
          )}
          <Button type="submit">Add Payment Method</Button>
        </form>
      </div>
    </div>
  );
}
