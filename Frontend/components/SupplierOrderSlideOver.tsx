// GROUP6-SUPPLIER-FIX 2026-11-29
"use client";

import React, { useEffect, useRef, useState } from 'react';
import { api, fileUrl } from '@/lib/api';
import type { ChatMessage, Dispute, DisputeReason, Order, Rating } from '@/lib/types';
import { PAYMENT_METHOD_LABEL } from '@/lib/types';
import { capitalize, formatPKR, formatDate, orderGoogleMapsUrl } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader } from '@/components/ui/loader';
import { ProductImage } from '@/components/ProductImage';
import { ORDER_EVENT_TYPES, PAYMENT_EVENT_TYPES, useRealtime, useRealtimeEvent } from '@/hooks/useRealtime';
import { X } from 'lucide-react';

/**
 * Supplier order slide-over. Same shell as the shopkeeper OrderSlideOver
 * and the admin AdminOrderSlideOver (60vw / max 880px desktop, 92vw
 * mobile, 0.55s glide, backdrop / Escape / X close) but the SUPPLIER's
 * side only: no Confirm Payment button, no transaction-reference UI —
 * the supplier never pays. Payment box shows the escrow status and the
 * STORED platform fee (never computed on the frontend). Delivery is
 * confirmed with the existing POST /api/orders/:id/confirm-delivery-
 * supplier endpoint; the delivery photo is optional evidence only
 * (the M4 photo gate was removed from the backend — nothing here
 * requires a photo). Chat / dispute / rating logic is moved here from
 * components/OrderDetail.tsx using the SAME api calls. OrderDetail.tsx
 * itself is untouched.
 *
 * Sections in this order: (1) header, (2) Items, (3) Total + Shipping
 * + Google Maps, (4) Payment box, (5) Delivery box, (6) Chat with
 * Buyer, (7) Dispute, (8) Rating for this Order.
 */

// Supplier-side dispute reasons only, exactly as the backend defines
// them (OrderDetail.tsx: reasons carry a `by` role; the shopkeeper's
// 13 reasons are not the supplier's). Late delivery is deliberately
// NOT here — deliveries are normally late in Pakistan, so it never
// opens a dispute.
const DISPUTE_REASONS: { value: DisputeReason; label: string }[] = [
  { value: 'refuses_delivery', label: 'Shopkeeper refuses delivery' },
  { value: 'refuses_payment', label: 'Shopkeeper refuses to pay' },
];

const PAYMENT_STATUS_LABEL: Record<string, string> = {
  unpaid: 'Unpaid',
  payment_submitted: 'Payment submitted — waiting for admin confirmation',
  held_in_escrow: 'Held in escrow',
  released: 'Released to supplier',
  frozen_dispute: 'Frozen — dispute open',
  refunded: 'Refunded to shopkeeper',
  paid: 'Released to supplier',
};

const DISPUTE_STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  in_review: 'In review',
  resolved: 'Resolved',
};

const DECISION_LABEL: Record<string, string> = {
  release: 'Payment released to supplier',
  refund_full: 'Full refund to shopkeeper',
  refund_partial: 'Partial refund',
  return_goods: 'Goods returned + full refund',
};

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the photo.'));
    reader.readAsDataURL(file);
  });
}

export function SupplierOrderSlideOver({ orderId, onClose, onOrderChanged }: {
  orderId: string | null;
  onClose: () => void;
  onOrderChanged?: () => void;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [dispute, setDispute] = useState<Dispute | null>(null);
  const [rating, setRating] = useState<Rating | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [draft, setDraft] = useState('');
  const [disputeReason, setDisputeReason] = useState<DisputeReason>('refuses_delivery');
  const [disputeText, setDisputeText] = useState('');
  const [showDisputeForm, setShowDisputeForm] = useState(false);

  // Slide-over open/close animation. visible follows orderId, NOT the
  // mount.
  // SLIDEOVER-REOPEN-FIX 2026-11-29 — ROOT CAUSE (from the admin
  // slide-over): visible used to be set true only by a mount-only
  // effect ([]). A parent that keeps this component mounted and only
  // swaps orderId would leave visible false forever after the first
  // close, so open A, close, open B never showed. Now every new
  // orderId cancels a pending close timer (a click during the 550ms
  // close animation wins) and glides in after one frame. Close still
  // glides out, then the parent clears orderId after 550ms.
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

  // Batch 20 (audit (c)-5) — every load() run gets an id; a response
  // that resolves AFTER a newer load started is ignored, so rapid live
  // events (chat + order + payment at once) can no longer resolve out
  // of order and let a stale order/thread win.
  const loadSeqRef = useRef(0);
  const load = async () => {
    if (!orderId) return;
    const requestId = ++loadSeqRef.current;
    setError(null);
    try {
      const [orderRes, msgRes, disputeRes, ratingRes] = await Promise.all([
        api.order(orderId),
        api.messages.list(orderId),
        // Batch 06 — the dispute ON this order (both parties see the same
        // one). The old per-user list only returned disputes the caller
        // raised, so the counterparty saw nothing (Batch 22 removed it).
        api.disputes.forOrder(orderId),
        api.ratings.forOrder(orderId),
      ]);
      if (requestId !== loadSeqRef.current) return;
      setOrder(orderRes.order);
      setMessages(msgRes.messages ?? []);
      setDispute(disputeRes.dispute ?? null);
      setRating(ratingRes.rating ?? null);
    } catch (err) {
      if (requestId !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load order.');
    } finally {
      if (requestId === loadSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setOrder(null);
    setMessages([]);
    setDispute(null);
    setRating(null);
    setNotice(null);
    setError(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  // Batch 13 — live order detail (no page reset: load() never touches the
  // `loading` spinner, and typed drafts / open forms are separate state).
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const chatAtBottomRef = useRef(true);
  useRealtimeEvent(
    ['chat_message', ...ORDER_EVENT_TYPES, ...PAYMENT_EVENT_TYPES, 'dispute_opened', 'dispute_resolved'],
    (event) => {
      if (!orderId) return;
      if (event.orderId && event.orderId !== orderId) return;
      void load();
    },
  );
  const { syncKey } = useRealtime();
  const lastSyncKeyRef = useRef(0);
  useEffect(() => {
    if (lastSyncKeyRef.current === syncKey) return;
    lastSyncKeyRef.current = syncKey;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncKey]);

  // Auto-scroll the chat ONLY when the user is already at the bottom —
  // reading older messages must never yank the scroll away.
  useEffect(() => {
    const el = chatListRef.current;
    if (el && chatAtBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const run = async (fn: () => Promise<void>, okMessage: string) => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await fn();
      if (okMessage) setNotice(okMessage);
      await load();
      onOrderChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  // Delivery photo — OPTIONAL evidence only (same as OrderDetail.tsx):
  // upload when shipped/delivered, never required to confirm delivery.
  const handlePhoto = async (file: File | undefined) => {
    if (!file || !orderId) return;
    await run(async () => {
      const dataUrl = await readAsDataUrl(file);
      await api.uploadDeliveryProof(orderId, { dataUrl, name: file.name });
    }, 'Delivery photo uploaded.');
  };

  if (!orderId) return null;

  if (loading) {
    return (
      <>
        <div className={`fixed inset-0 z-[60] bg-black/40 transition-opacity duration-[450ms] motion-reduce:transition-none ${visible ? 'opacity-100' : 'opacity-0'}`} aria-hidden="true" />
        <aside role="dialog" aria-label="Order details" className={`fixed inset-y-0 right-0 z-[70] w-[92vw] sm:w-[60vw] sm:max-w-[880px] bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-[550ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${visible ? 'translate-x-0' : 'translate-x-full'}`}>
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
        <aside role="dialog" aria-label="Order details" className={`fixed inset-y-0 right-0 z-[70] w-[92vw] sm:w-[60vw] sm:max-w-[880px] bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-[550ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${visible ? 'translate-x-0' : 'translate-x-full'}`}>
          <div className="flex items-start justify-between gap-3 p-4 border-b border-slate-200 dark:border-slate-800">
            <p className="text-sm font-bold text-slate-900 dark:text-white">Order not found</p>
            <button type="button" onClick={close} aria-label="Close" className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-4">
            <p className="text-sm text-slate-500">{error || 'Order not found.'}</p>
          </div>
        </aside>
      </>
    );
  }

  const mapsUrl = orderGoogleMapsUrl(order);
  const disputeOpen = dispute && dispute.status !== 'resolved';
  // Batch 06 — a cancelled order can still take a dispute, but only reason
  // 11 (supplier cancelled after advance payment) and only from the
  // shopkeeper. The supplier's reasons never apply to a cancelled order,
  // so the supplier cannot dispute one at all. The backend enforces the
  // same rule.
  const canDispute = !disputeOpen && order.status !== 'pending' && order.status !== 'cancelled';
  const myReasons = DISPUTE_REASONS;

  // Both-sides delivery confirmation — DERIVED count, never incremented
  // locally: each side's flag counts at most once.
  const confirmCount =
    (order.shopkeeperConfirmedAt ? 1 : 0) + (order.supplierConfirmedAt ? 1 : 0);
  // Confirm Delivery (supplier side): mirrors the backend guards of POST
  // /api/orders/:id/confirm-delivery-supplier exactly — supplier only, no
  // open dispute, status delivered. NO paymentMethod restriction (delivery
  // confirmation is a fact; the release gate reads it only for advance
  // escrow orders) and NO photo requirement (the M4 gate was removed).
  // Confirming records supplierConfirmedAt (1/2) and does NOT release the
  // payment — the shopkeeper must also confirm and the admin must release
  // it. The button stays disabled once this side already confirmed, so
  // one side can never count twice.
  const canConfirmDelivery =
    !disputeOpen &&
    !order.supplierConfirmedAt &&
    order.status === 'delivered';
  const deliveryDone = order.status === 'delivered' && (order.paymentStatus === 'released' || order.paymentStatus === 'paid');
  const deliveryHint = deliveryDone
    ? null
    : order.status !== 'delivered'
      ? 'Available once the order is marked delivered.'
      : disputeOpen
        ? 'Payment is frozen while the dispute is open.'
        : null;

  const fileDisputeBlock = (
    <>
      {!showDisputeForm ? (
        <div>
          <p className="text-xs text-slate-500 mb-2">Couldn&apos;t settle it in the chat? File a claim — it goes to the admin.</p>
          <Button type="button" variant="outline" onClick={() => setShowDisputeForm(true)}>File a Dispute Claim</Button>
        </div>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api.disputes.create({ orderId, reason: disputeReason, description: disputeText.trim() });
              setShowDisputeForm(false);
              setDisputeText('');
            }, 'Dispute claim filed. The payment is frozen until the admin decides.');
          }}
        >
          <label className="block text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-300">Reason</span>
            <select
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value as DisputeReason)}
              className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs dark:bg-slate-900 dark:border-slate-700 dark:text-white focus:outline-none"
            >
              {myReasons.map((r) => (
                <option key={r.value} value={r.value}>{r.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs">
            <span className="font-semibold text-slate-700 dark:text-slate-300">What happened?</span>
            <textarea
              value={disputeText}
              onChange={(e) => setDisputeText(e.target.value)}
              placeholder="Describe the problem with this order…"
              maxLength={2000}
              rows={3}
              required
              className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs dark:bg-slate-900 dark:border-slate-700 dark:text-white focus:outline-none"
            />
          </label>
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>Submit Claim</Button>
            <Button type="button" variant="outline" onClick={() => setShowDisputeForm(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </>
  );

  return (
    <>
      <div
        className={`fixed inset-0 z-[60] bg-black/40 transition-opacity duration-[450ms] motion-reduce:transition-none ${visible ? 'opacity-100' : 'opacity-0'}`}
        onClick={close}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-label={`Order ${order.orderNumber}`}
        className={`fixed inset-y-0 right-0 z-[70] w-[92vw] sm:w-[60vw] sm:max-w-[880px] bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-[550ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${visible ? 'translate-x-0' : 'translate-x-full'}`}
      >
        {/* (1) Header */}
        <div className="flex items-start justify-between gap-3 p-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white break-all">{order.orderNumber}</h2>
              <Badge variant={order.status === 'delivered' ? 'delivered' : order.status === 'cancelled' ? 'outline' : 'confirmed'}>
                {capitalize(order.status)}
              </Badge>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {formatDate(order.createdAt)} • Buyer: {order.buyerName} • Supplier: {order.supplierName}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={close}
              aria-label="Close"
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {error && (
            <div className="rounded-2xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
              ⚠️ {error}
            </div>
          )}
          {notice && (
            <div className="rounded-2xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-3 text-sm text-emerald-700 dark:text-emerald-300">
              ✅ {notice}
            </div>
          )}

          {/* (2) Items */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-2">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Items</h3>
            {order.items.map((item, idx) => (
              <div key={idx} className="flex items-center justify-between gap-3 p-3 rounded-xl border border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-3 min-w-0">
                  <ProductImage src={item.productImage} alt={item.productName} className="w-12 h-12 rounded-lg object-cover shrink-0" width={48} height={48} />
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-slate-900 dark:text-white truncate">{item.productName}</p>
                    <p className="text-xs text-slate-400">{item.quantity} x {formatPKR(item.unitPrice)} / {item.unit}</p>
                  </div>
                </div>
                <p className="text-sm font-bold text-slate-900 dark:text-white shrink-0 whitespace-nowrap">{formatPKR(item.unitPrice * item.quantity)}</p>
              </div>
            ))}
          </div>

          {/* (3) Total Amount + Shipping + Google Maps link */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-1.5">
            <div className="flex justify-between text-sm font-bold text-slate-900 dark:text-white">
              <span>Total Amount</span>
              <span className="text-asan-accent dark:text-asan-accent-light whitespace-nowrap">{formatPKR(order.totalAmount)}</span>
            </div>
            <p className="text-xs text-slate-500">Shipping: {order.shippingAddress}</p>
            {mapsUrl && (
              <a href={mapsUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-bold text-asan-accent dark:text-asan-accent-light hover:underline">
                Open shop location in Google Maps →
              </a>
            )}
          </div>

          {/* (4) Payment box — supplier's side only: no Confirm Payment
              button, no transaction-reference / channel UI (the supplier
              never pays). The platform fee is the STORED value from the
              backend — it is displayed, never computed here. */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Payment</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <p className="text-slate-500">Method: <span className="font-bold text-slate-900 dark:text-white">{PAYMENT_METHOD_LABEL[order.paymentMethod ?? 'online_advance'] ?? order.paymentMethod}</span></p>
              <p className="text-slate-500">Status: <span className="font-bold text-slate-900 dark:text-white">{PAYMENT_STATUS_LABEL[order.paymentStatus ?? 'unpaid'] ?? order.paymentStatus}</span></p>
              <p className="text-slate-500">Platform fee (2%): <span className="font-bold text-slate-900 dark:text-white">{formatPKR(order.platformFee ?? 0)}</span></p>
              {(order.amountHeld ?? 0) > 0 && (
                <p className="text-slate-500">Held in escrow: <span className="font-bold text-slate-900 dark:text-white">{formatPKR(order.amountHeld ?? 0)}</span></p>
              )}
              {(order.payoutAmount ?? 0) > 0 && (
                <p className="text-slate-500">Paid to supplier: <span className="font-bold text-slate-900 dark:text-white">{formatPKR(order.payoutAmount ?? 0)}</span></p>
              )}
              {(order.refundAmount ?? 0) > 0 ? (
                <p className="text-slate-500">Refunded: <span className="font-bold text-slate-900 dark:text-white">{formatPKR(order.refundAmount ?? 0)}</span></p>
              ) : order.paymentStatus === 'refunded' ? (
                <p className="text-slate-500">No payment was made — nothing to refund</p>
              ) : null}
            </div>

            {/* Batch 06 — the banner follows the dispute, not the stored
                payment status: an open dispute freezes the payment even when
                the order was never frozen by an old code path. */}
            {disputeOpen && (
              <p className="text-xs font-bold text-amber-600 dark:text-amber-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                Payment is frozen while the dispute is open — no release, no refund, until the admin decides.
              </p>
            )}
          </div>

          {/* (5) Delivery box — Confirm Delivery as the supplier + optional
              delivery photo as evidence only (never required). */}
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
            {order.deliveryProof?.url ? (
              <div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={fileUrl(order.deliveryProof.url)} alt="Delivery proof" className="w-full max-w-sm rounded-xl border border-slate-200 dark:border-slate-800 object-cover" />
                <p className="text-xs text-slate-400 mt-1">
                  Delivery photo uploaded{order.deliveryProof.uploadedAt ? ` on ${formatDate(order.deliveryProof.uploadedAt)}` : ''} — optional evidence for delivery disputes.
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-500">No delivery photo on file yet.</p>
            )}
            {(order.status === 'shipped' || order.status === 'delivered') && (
              <label className="block text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-300">Upload a photo taken at delivery (optional evidence — JPG/PNG/WEBP, max 5MB)</span>
                <input
                  type="file"
                  accept="image/*"
                  disabled={busy}
                  onChange={(e) => { void handlePhoto(e.target.files?.[0]); e.target.value = ''; }}
                  className="mt-1 block w-full text-xs text-slate-500 file:mr-3 file:px-3 file:py-2 file:rounded-lg file:border-0 file:bg-asan-dark file:text-white file:text-xs file:font-bold hover:file:bg-asan-mid"
                />
              </label>
            )}
            {deliveryDone ? (
              <p className="text-xs text-emerald-700 dark:text-emerald-300 font-bold pt-2 border-t border-slate-100 dark:border-slate-800">
                Delivered — confirmed
                {order.deliveryProof?.uploadedAt ? ` on ${formatDate(order.deliveryProof.uploadedAt)}` : ''}.
              </p>
            ) : order.supplierConfirmedAt ? (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <p className="text-xs text-emerald-700 dark:text-emerald-300 font-bold">
                  You confirmed delivery on {formatDate(order.supplierConfirmedAt)}.
                </p>
                <p className="text-xs text-slate-500">
                  {order.shopkeeperConfirmedAt
                    ? 'Shopkeeper confirmed too — waiting for the admin to release the payment.'
                    : 'Waiting for the shopkeeper to confirm and the admin to release the payment.'}
                </p>
                <Button
                  type="button"
                  disabled
                  className="bg-emerald-600 hover:bg-emerald-700"
                >
                  Confirm Delivery · {confirmCount}/2
                </Button>
              </div>
            ) : (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <p className="text-xs text-slate-500">If you delivered the order, tap on Confirm Delivery</p>
                <Button
                  type="button"
                  disabled={busy || !canConfirmDelivery}
                  onClick={() => void run(async () => { await api.confirmDeliverySupplier(orderId); }, 'Delivery confirmed. The payment releases once the shopkeeper also confirms and the admin approves it.')}
                  className="bg-emerald-600 hover:bg-emerald-700"
                >
                  Confirm Delivery · {confirmCount}/2
                </Button>
                {deliveryHint && (
                  <p className="text-xs text-slate-400">{deliveryHint}</p>
                )}
              </div>
            )}
          </div>

          {/* (6) Chat with Buyer */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Chat with Buyer</h3>
            <p className="text-xs text-slate-400">Talk here first — this thread is step 1 of the dispute flow, and the admin can read it as evidence.</p>
            <div
              ref={chatListRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                chatAtBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              }}
              className="space-y-2 max-h-72 overflow-y-auto"
            >
              {messages.length === 0 && <p className="text-xs text-slate-500">No messages yet.</p>}
              {messages.map((m) => (
                <div key={m.id} className={`p-3 rounded-xl text-xs max-w-[85%] ${m.senderRole === 'supplier' ? 'bg-asan-accent-light dark:bg-asan-dark/40 ml-auto text-right' : 'bg-slate-50 dark:bg-slate-800/60'}`}>
                  <p className="font-bold text-slate-900 dark:text-white">{m.senderName || m.senderRole}</p>
                  <p className="text-slate-600 dark:text-slate-300 mt-0.5 break-words">{m.text}</p>
                  <p className="text-xs text-slate-400 mt-1">{formatDate(m.createdAt)}</p>
                </div>
              ))}
            </div>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const text = draft.trim();
                if (!text) return;
                setDraft('');
                void run(async () => { await api.messages.send(orderId, text); }, '');
              }}
            >
              <input
                type="text"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Write a message…"
                maxLength={2000}
                className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs dark:bg-slate-900 dark:border-slate-800 dark:text-white focus:outline-none focus:border-asan-accent"
              />
              <Button type="submit" disabled={busy || !draft.trim()}>Send</Button>
            </form>
          </div>

          {/* (7) Dispute */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Dispute</h3>
            {dispute && (
              <div className="space-y-2 text-xs">
                <p className="text-slate-500">Reason: <span className="font-bold text-slate-900 dark:text-white">{dispute.reasonLabel}</span></p>
                <p className="text-slate-500">Status: <span className="font-bold text-slate-900 dark:text-white">{DISPUTE_STATUS_LABEL[dispute.status]}</span></p>
                <p className="text-slate-600 dark:text-slate-300 break-words">{dispute.description}</p>
                <p className="text-xs text-slate-400">Opened by {dispute.raisedByName || dispute.raisedByRole} • {formatDate(dispute.createdAt)}</p>
                {dispute.status === 'resolved' && dispute.resolution?.decision && (
                  <div className="p-3 rounded-xl bg-asan-accent-light dark:bg-asan-dark/40 border border-asan-border dark:border-asan-mid">
                    <p className="font-bold text-asan-dark dark:text-asan-accent-light">Admin decision: {DECISION_LABEL[dispute.resolution.decision]}</p>
                    {dispute.resolution.refundAmount > 0 && (
                      <p className="text-slate-600 dark:text-slate-300 mt-1">Refund: {formatPKR(dispute.resolution.refundAmount)}</p>
                    )}
                    {dispute.resolution.note && (
                      <p className="text-slate-600 dark:text-slate-300 mt-1 break-words">Note: {dispute.resolution.note}</p>
                    )}
                  </div>
                )}
              </div>
            )}
            {/* Batch 06 gap fix — a resolved dispute no longer hides the file
                button: when it is resolved and a new claim is allowed, the
                button shows below it. An open dispute still shows alone. */}
            {dispute?.status === 'resolved' && canDispute && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                {fileDisputeBlock}
              </div>
            )}
            {!dispute && canDispute && fileDisputeBlock}
            {!dispute && !canDispute && (
              <p className="text-xs text-slate-500">
                {order.status === 'pending' || order.status === 'cancelled'
                  ? 'A dispute cannot be opened on this order.'
                  : 'No dispute on this order.'}
              </p>
            )}
          </div>

          {/* (8) Rating for this Order — read-only for the supplier, exactly
              as in OrderDetail.tsx: POST /api/ratings is shopkeeper-only
              (the backend returns 403 ORDER_NOT_YOURS for a supplier), so
              there is no supplier rating form to wire. The shopkeeper's
              rating of this delivery shows here once the order is
              delivered. A supplier → shopkeeper rating would need a
              backend change (Rating model + controller + route), which is
              out of scope for this UI fix. */}
          {order.status === 'delivered' && (
            <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Rating for this Order</h3>
              {rating ? (
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  The shopkeeper rated this delivery <span className="font-bold text-amber-600">{'★'.repeat(rating.stars)}{'☆'.repeat(5 - rating.stars)}</span>
                  {rating.comment ? ` — “${rating.comment}”` : ''} on {formatDate(rating.createdAt)}.
                </p>
              ) : (
                <p className="text-xs text-slate-500">Not rated yet — the shopkeeper rates this delivery once it is delivered.</p>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
