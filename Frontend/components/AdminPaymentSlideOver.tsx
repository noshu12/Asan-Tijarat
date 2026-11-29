// ADMIN-PAYMENT-PAGES 2026-11-29
"use client";

import React, { useEffect, useRef, useState } from 'react';
import { api, type AdminPaymentDetail } from '@/lib/api';
import { capitalize, formatPKR, formatDate } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Loader } from '@/components/ui/loader';
import { X } from 'lucide-react';

/**
 * Admin payment slide-over — the full money trail of one order.
 * Same shell as AdminOrderSlideOver (60vw / max 880px desktop, 92vw
 * mobile, 0.55s glide, backdrop / Escape / X close, reopen pattern —
 * visible follows orderId, NO mount-only effect).
 *
 * Content: order header (order number, buyer, supplier, date),
 * Paid/Unpaid marker, the 3-step trail — (1) shopkeeper paid:
 * channel + reference (+ paidAt when present) → (2) held in platform
 * escrow: amountHeld → (3) released to supplier: payoutAmount, to the
 * supplier's saved account (the backend stores no payout-account
 * reference, so no account number is shown or invented — only the
 * amount + releasedAt when present) — plus the visible fee math
 * (totalAmount − platformFee = payoutAmount, all STORED values),
 * the 0/2 delivery-confirm counter, and the order status.
 *
 * READ-ONLY: there are no payment actions here — no buttons that move
 * money, confirm anything, or change the order. Payment actions live
 * on the Orders page / slide-over, not here.
 */

const PAYMENT_STATUS_LABEL: Record<string, string> = {
  unpaid: 'Unpaid',
  payment_submitted: 'Submitted',
  held_in_escrow: 'Held in escrow',
  released: 'Released to supplier',
  frozen_dispute: 'Frozen — dispute open',
  refunded: 'Refunded to shopkeeper',
  paid: 'Paid',
};

/** The filter-status word for the header badge (order cancelled wins). */
const filterStatusOf = (o: AdminPaymentDetail): string => {
  if (o.status === 'cancelled') return 'Cancelled';
  switch (o.paymentStatus) {
    case 'held_in_escrow': return 'Held';
    case 'frozen_dispute': return 'Frozen';
    case 'released':
    case 'paid': return 'Released';
    case 'refunded': return 'Refunded';
    default: return 'Pending';
  }
};

const statusVariant = (s: string): 'delivered' | 'confirmed' | 'pending' | 'warning' | 'outline' => {
  switch (s) {
    case 'Released': return 'delivered';
    case 'Held': return 'confirmed';
    case 'Pending': return 'pending';
    case 'Frozen': return 'warning';
    default: return 'outline';
  }
};

export function AdminPaymentSlideOver({ orderId, onClose }: {
  orderId: string | null;
  onClose: () => void;
}) {
  const [order, setOrder] = useState<AdminPaymentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Slide-over open/close animation. visible follows orderId, NOT the
  // mount — same reopen pattern as AdminOrderSlideOver: every new
  // orderId cancels a pending close timer and glides in after one
  // frame; close glides out, then the parent clears orderId after
  // 550ms.
  const [visible, setVisible] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const showTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!orderId) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    const t = window.setTimeout(() => setVisible(true), 20);
    showTimerRef.current = t;
    return () => window.clearTimeout(t);
  }, [orderId]);
  useEffect(() => () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    if (showTimerRef.current !== null) window.clearTimeout(showTimerRef.current);
  }, []);
  const close = () => {
    setVisible(false);
    if (showTimerRef.current !== null) {
      window.clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = window.setTimeout(onClose, 550);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load-seq guard (same as AdminOrderSlideOver): a response that
  // resolves AFTER a newer load started is ignored, so rapid
  // open-A → open-B can never let a stale order win.
  const loadSeqRef = useRef(0);
  useEffect(() => {
    setLoading(true);
    setOrder(null);
    setError(null);
    if (!orderId) return;
    const requestId = ++loadSeqRef.current;
    api.admin.paymentDetail(orderId)
      .then((res) => {
        if (requestId !== loadSeqRef.current) return;
        setOrder(res.order);
      })
      .catch((err) => {
        if (requestId !== loadSeqRef.current) return;
        setError(err instanceof Error ? err.message : 'Failed to load payment.');
      })
      .finally(() => {
        if (requestId === loadSeqRef.current) setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  if (!orderId) return null;

  if (loading) {
    return (
      <>
        <div className={`fixed inset-0 z-[60] bg-black/40 transition-opacity duration-[450ms] motion-reduce:transition-none ${visible ? 'opacity-100' : 'opacity-0'}`} aria-hidden="true" />
        <aside role="dialog" aria-label="Payment details" className={`fixed inset-y-0 right-0 z-[70] w-[92vw] sm:w-[60vw] sm:max-w-[880px] bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-[550ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${visible ? 'translate-x-0' : 'translate-x-full'}`}>
          <div className="flex items-center justify-center py-20">
            <Loader />
          </div>
        </aside>
      </>
    );
  }

  if (!order) {
    return (
      <>
        <div className={`fixed inset-0 z-[60] bg-black/40 transition-opacity duration-[450ms] motion-reduce:transition-none ${visible ? 'opacity-100' : 'opacity-0'}`} onClick={close} aria-hidden="true" />
        <aside role="dialog" aria-label="Payment details" className={`fixed inset-y-0 right-0 z-[70] w-[92vw] sm:w-[60vw] sm:max-w-[880px] bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-[550ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${visible ? 'translate-x-0' : 'translate-x-full'}`}>
          <div className="flex items-start justify-between gap-3 p-4 border-b border-slate-200 dark:border-slate-800">
            <p className="text-sm font-bold text-slate-900 dark:text-white">Payment not found</p>
            <button type="button" onClick={close} aria-label="Close" className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-4">
            <p className="text-sm text-slate-500">{error || 'Payment not found.'}</p>
          </div>
        </aside>
      </>
    );
  }

  const status = filterStatusOf(order);
  const paidAt = order.trail?.paidAt ?? null;
  const releasedAt = order.trail?.releasedAt ?? null;
  const isPaid = order.paymentStatus !== 'unpaid';
  // Both-sides delivery confirmation — DERIVED count, never
  // incremented locally: each side's flag counts at most once.
  const confirmCount =
    (order.shopkeeperConfirmedAt ? 1 : 0) + (order.supplierConfirmedAt ? 1 : 0);
  const isReleased = order.paymentStatus === 'released' || order.paymentStatus === 'paid';
  const isHeld = order.paymentStatus === 'held_in_escrow';

  return (
    <>
      <div
        className={`fixed inset-0 z-[60] bg-black/40 transition-opacity duration-[450ms] motion-reduce:transition-none ${visible ? 'opacity-100' : 'opacity-0'}`}
        onClick={close}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-label={`Payment ${order.orderNumber}`}
        className={`fixed inset-y-0 right-0 z-[70] w-[92vw] sm:w-[60vw] sm:max-w-[880px] bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-[550ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${visible ? 'translate-x-0' : 'translate-x-full'}`}
      >
        {/* (1) Header */}
        <div className="flex items-start justify-between gap-3 p-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white break-all">{order.orderNumber}</h2>
              <Badge variant={statusVariant(status)}>{status}</Badge>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {formatDate(order.createdAt)} • Shopkeeper: {order.buyerName} • Supplier: {order.supplierName}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              {order.productName}{order.itemCount > 1 ? ` • ${order.itemCount} items` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Close"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {error && (
            <div className="rounded-2xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
              ⚠️ {error}
            </div>
          )}

          {/* Paid / Unpaid marker */}
          <div className={`p-4 rounded-2xl border shadow-sm space-y-1 ${isPaid ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40' : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'}`}>
            <p className={`text-sm font-bold ${isPaid ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-900 dark:text-white'}`}>
              {isPaid ? `Paid — ${PAYMENT_STATUS_LABEL[order.paymentStatus] ?? order.paymentStatus}` : 'Unpaid'}
            </p>
            <p className="text-xs text-slate-500">
              {isPaid
                ? `The shopkeeper's payment is ${PAYMENT_STATUS_LABEL[order.paymentStatus]?.toLowerCase() ?? order.paymentStatus}.`
                : 'No payment has been made for this order yet.'}
            </p>
            {order.prevPaymentStatus && (
              <p className="text-xs text-slate-400">Previously: {PAYMENT_STATUS_LABEL[order.prevPaymentStatus] ?? order.prevPaymentStatus}</p>
            )}
          </div>

          {/* 3-step money trail */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-4">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Money trail</h3>

            {/* Step 1 — shopkeeper paid */}
            <div className="flex gap-3">
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${isPaid ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-500'}`}>1</span>
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-bold text-slate-900 dark:text-white">Shopkeeper paid</p>
                {isPaid ? (
                  <>
                    <p className="text-xs text-slate-500">
                      {formatPKR(order.totalAmount)} via {order.paymentChannel ? capitalize(order.paymentChannel) : '—'}
                      {order.paymentReference ? ` • Ref: ${order.paymentReference}` : ''}
                    </p>
                    {paidAt ? (
                      <p className="text-xs text-slate-400">Paid on {formatDate(paidAt)}</p>
                    ) : (
                      <p className="text-xs text-slate-400">Paid date not recorded</p>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-slate-500">Not paid yet — no channel or reference on file.</p>
                )}
              </div>
            </div>

            {/* Step 2 — held in platform escrow */}
            <div className="flex gap-3">
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${isHeld || isReleased ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-500'}`}>2</span>
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-bold text-slate-900 dark:text-white">Held in platform escrow</p>
                {isHeld || isReleased ? (
                  <>
                    <p className="text-xs text-slate-500">{formatPKR(order.amountHeld ?? order.totalAmount)} held in the platform escrow account.</p>
                    {/* The backend stores no separate heldAt — paidAt is
                        when the money entered escrow, so it is shown as
                        the held-since date only when present. */}
                    {paidAt && (
                      <p className="text-xs text-slate-400">Held since {formatDate(paidAt)}</p>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-slate-500">Nothing held in escrow for this order.</p>
                )}
              </div>
            </div>

            {/* Step 3 — released to supplier */}
            <div className="flex gap-3">
              <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${isReleased ? 'bg-emerald-600 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-500'}`}>3</span>
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-bold text-slate-900 dark:text-white">Released to supplier</p>
                {isReleased ? (
                  <>
                    <p className="text-xs text-slate-500">
                      {formatPKR(order.payoutAmount ?? 0)} released to the supplier&apos;s saved account.
                    </p>
                    {releasedAt ? (
                      <p className="text-xs text-slate-400">Released on {formatDate(releasedAt)}</p>
                    ) : (
                      <p className="text-xs text-slate-400">Release date not recorded</p>
                    )}
                  </>
                ) : (
                  <p className="text-xs text-slate-500">
                    Not released yet — the supplier gets {formatPKR(order.payoutAmount ?? 0)} once the payment is released.
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Fee math — STORED values only, never computed. */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-1.5">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Fee breakdown</h3>
            <div className="flex justify-between text-xs text-slate-500">
              <span>Order amount</span>
              <span className="font-bold text-slate-900 dark:text-white whitespace-nowrap">{formatPKR(order.totalAmount)}</span>
            </div>
            <div className="flex justify-between text-xs text-slate-500">
              <span>Platform fee (2%)</span>
              <span className="font-bold text-slate-900 dark:text-white whitespace-nowrap">− {formatPKR(order.platformFee ?? 0)}</span>
            </div>
            <div className="flex justify-between text-sm font-bold text-slate-900 dark:text-white pt-1.5 border-t border-slate-100 dark:border-slate-800">
              <span>Supplier got</span>
              <span className="text-emerald-600 dark:text-emerald-400 whitespace-nowrap">{formatPKR(order.payoutAmount ?? 0)}</span>
            </div>
            {(order.refundAmount ?? 0) > 0 && (
              <p className="text-xs text-slate-500 pt-1">Refunded: {formatPKR(order.refundAmount ?? 0)}</p>
            )}
          </div>

          {/* Delivery confirmation — 0/2, derived from the two flags. */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Delivery confirmation: {confirmCount}/2</h3>
            <div className="space-y-1.5 text-xs">
              <p className="text-slate-500">
                Shopkeeper: <span className="font-bold text-slate-900 dark:text-white">
                  {order.shopkeeperConfirmedAt ? `✓ Confirmed on ${formatDate(order.shopkeeperConfirmedAt)}` : '✗ Not confirmed yet'}
                </span>
              </p>
              <p className="text-slate-500">
                Supplier: <span className="font-bold text-slate-900 dark:text-white">
                  {order.supplierConfirmedAt ? `✓ Confirmed on ${formatDate(order.supplierConfirmedAt)}` : '✗ Not confirmed yet'}
                </span>
              </p>
            </div>
            <p className="text-xs text-slate-400">
              Payment releases only after both sides confirm delivery.
            </p>
          </div>

          {/* Order status */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
            <p className="text-xs text-slate-500">
              Order status: <span className="font-bold text-slate-900 dark:text-white">{capitalize(order.status)}</span>
            </p>
          </div>

          <p className="text-xs text-slate-400">
            Read-only — there are no payment actions in this view.
          </p>
        </div>
      </aside>
    </>
  );
}
