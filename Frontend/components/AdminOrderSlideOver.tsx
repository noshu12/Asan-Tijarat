// ADMIN-ORDERS-SLIDEOVER 2026-11-29
"use client";

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api, fileUrl } from '@/lib/api';
import type { ChatMessage, Dispute, Order, OrderStatus } from '@/lib/types';
import { PAYMENT_METHOD_LABEL } from '@/lib/types';
import { capitalize, formatPKR, formatDate, orderGoogleMapsUrl } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader } from '@/components/ui/loader';
import { ProductImage } from '@/components/ProductImage';
import { ORDER_EVENT_TYPES, PAYMENT_EVENT_TYPES, useRealtime, useRealtimeEvent } from '@/hooks/useRealtime';
import { X } from 'lucide-react';

/**
 * Admin order slide-over. Same shell as the shopkeeper OrderSlideOver
 * (60vw / max 880px desktop, 92vw mobile, 0.55s glide, backdrop /
 * Escape / X close) but admin-only: no shopkeeper features (no Confirm
 * Payment with a saved method, no rating, no dispute filing, no
 * cancel-by-buyer, no Confirm Delivery buttons — the admin does not
 * confirm delivery). The admin reads everything (items, payment,
 * delivery confirmations, chat as dispute evidence, dispute) and acts
 * only via Confirm Payment / Release Payment / Cancel Order.
 *
 * Both-sides delivery rule: the confirmation count is DERIVED from the
 * two backend flags — (shopkeeperConfirmedAt ? 1 : 0) +
 * (supplierConfirmedAt ? 1 : 0). Each side counts once only; the same
 * side pressing twice can never make it 2. Release Payment is enabled
 * only at 2/2. The backend is the final authority on the release gate.
 *
 * Sections in this order: (1) header, (2) Items, (3) Total + Shipping
 * + Google Maps, (4) Payment box, (5) Delivery box, (6) Chat
 * (read-only), (7) Dispute.
 */

const PAYMENT_STATUS_LABEL: Record<string, string> = {
  unpaid: 'Unpaid',
  payment_submitted: 'Payment submitted — waiting for admin confirmation',
  held_in_escrow: 'Held in escrow',
  released: 'Released to supplier',
  frozen_dispute: 'Frozen — dispute open',
  refunded: 'Refunded to shopkeeper',
  paid: 'Paid',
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

// Same cancellable set as the admin orders page (Batch 25): 'delivered'
// is NOT here (goods arrived — refund goes through a dispute) and
// 'cancelled' is terminal. Released / refunded money cannot be clawed
// back, frozen_dispute means a dispute is open. The backend endpoint is
// still the final authority.
const ADMIN_CANCELLABLE_STATUSES: OrderStatus[] = ['pending', 'confirmed', 'processing', 'shipped'];
const canAdminCancel = (o: Order) =>
  ADMIN_CANCELLABLE_STATUSES.includes(o.status) &&
  o.paymentStatus !== 'released' &&
  o.paymentStatus !== 'refunded' &&
  o.paymentStatus !== 'frozen_dispute';

export function AdminOrderSlideOver({ orderId, onClose, onOrderChanged }: {
  orderId: string | null;
  onClose: () => void;
  onOrderChanged?: () => void;
}) {
  const [order, setOrder] = useState<Order | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [dispute, setDispute] = useState<Dispute | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Slide-over open/close animation. visible follows orderId, NOT the
  // mount.
  // SLIDEOVER-REOPEN-FIX 2026-11-29 — ROOT CAUSE: visible used to be set
  // true only by a mount-only effect ([]). The parent keeps this
  // component mounted and only swaps orderId (the admin page renders it
  // unconditionally), so after the first close visible stayed false
  // forever and the next order rendered off-screen (translate-x-full) —
  // open A, close, open B never showed. Now every new orderId cancels a
  // pending close timer (a click during the 550ms close animation wins)
  // and glides in after one frame. Close still glides out, then the
  // parent clears orderId after 550ms.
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
  // events can no longer resolve out of order and let a stale order win.
  const loadSeqRef = useRef(0);
  const load = async () => {
    if (!orderId) return;
    const requestId = ++loadSeqRef.current;
    setError(null);
    try {
      const [orderRes, msgRes, disputeRes] = await Promise.all([
        api.order(orderId),
        api.messages.list(orderId),
        api.disputes.forOrder(orderId),
      ]);
      if (requestId !== loadSeqRef.current) return;
      setOrder(orderRes.order);
      setMessages(msgRes.messages ?? []);
      setDispute(disputeRes.dispute ?? null);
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
    setNotice(null);
    setError(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId]);

  // Batch 13 — live detail: a matching order / payment / dispute event
  // refetches the slide-over; a reconnect / tab-visible sync does too.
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

  // Auto-scroll the chat ONLY when the user is already at the bottom.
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

  // Both-sides delivery confirmation — DERIVED count, never incremented
  // locally: each side's flag counts at most once.
  const confirmCount =
    (order.shopkeeperConfirmedAt ? 1 : 0) + (order.supplierConfirmedAt ? 1 : 0);
  const canRelease = confirmCount === 2;
  const pendingSides: string[] = [];
  if (!order.shopkeeperConfirmedAt) pendingSides.push('Shopkeeper');
  if (!order.supplierConfirmedAt) pendingSides.push('Supplier');
  const releaseWaitReason = `Waiting for delivery confirmation — ${confirmCount}/2 (${pendingSides.join(' + ')} pending)`;

  // Confirm a submitted payment (POST /api/admin/orders/:id/confirm-payment).
  // Same flow as the admin orders page: window.confirm first, the
  // backend's own error message shown on failure.
  //   online_advance     → held in escrow (fee deducted at delivery).
  //   online_at_delivery → fee deducted now, rest marked paid to supplier.
  const confirmOrderPayment = async () => {
    const methodLabel = order.paymentMethod ? PAYMENT_METHOD_LABEL[order.paymentMethod] : '—';
    const outcome =
      order.paymentMethod === 'online_at_delivery'
        ? 'The platform fee will be deducted and the rest will be marked as paid to the supplier.'
        : 'The money will be held in escrow until both sides confirm delivery.';
    const ok = window.confirm(
      `Confirm payment for ${order.orderNumber}?\n\nAmount: ${formatPKR(order.totalAmount)}\nMethod: ${methodLabel}\nReference: ${order.paymentReference || '—'} (${order.paymentChannel || '—'})\n\n${outcome}`
    );
    if (!ok) return;
    await run(async () => {
      const res = await api.admin.confirmPayment(order.id);
      const updated = res.order;
      setNotice(
        updated.paymentStatus === 'paid'
          ? `Payment confirmed for ${updated.orderNumber} — fee ${formatPKR(updated.platformFee ?? 0)}, supplier payout ${formatPKR(updated.payoutAmount ?? 0)}.`
          : `Payment confirmed for ${updated.orderNumber} — ${formatPKR(updated.amountHeld ?? updated.totalAmount)} held in escrow.`
      );
    }, '');
  };

  // Release escrowed payment (POST /api/admin/orders/:id/release-payment).
  // Only offered for advance orders held in escrow, and only enabled at
  // 2/2 delivery confirmations. The backend enforces the same gate —
  // a disabled button here is not the security, the endpoint is.
  const releaseOrderPayment = async () => {
    const ok = window.confirm(
      `Release payment for ${order.orderNumber}?\n\nAmount: ${formatPKR(order.amountHeld ?? order.totalAmount)}\nFee: ${formatPKR(order.platformFee ?? 0)}\nPayout to supplier: ${formatPKR(order.payoutAmount ?? 0)}\n\nDelivery confirmation: ${confirmCount}/2 — both sides confirmed.\n\nThis cannot be undone.`
    );
    if (!ok) return;
    await run(async () => {
      const res = await api.admin.releasePayment(order.id);
      const updated = res.order;
      setNotice(`Payment released for ${updated.orderNumber} — ${formatPKR(updated.payoutAmount ?? 0)} to the supplier.`);
    }, '');
  };

  // Cancel a stuck order (POST /api/admin/orders/:id/cancel). Same flow
  // as the admin orders page; the settlement is the endpoint's (escrowed
  // / paid money refunds in full, a merely-submitted reference goes back
  // to unpaid, unpaid refunds nothing).
  const cancelOrderByAdmin = async () => {
    const refundNote =
      order.paymentStatus === 'held_in_escrow' || order.paymentStatus === 'paid'
        ? 'Any escrowed or paid money will be refunded in full to the shopkeeper.'
        : order.paymentStatus === 'payment_submitted'
          ? 'The submitted payment was never confirmed, so the order goes back to unpaid.'
          : 'No payment was made, so there is nothing to refund.';
    const ok = window.confirm(
      `Cancel ${order.orderNumber}?\n\nStatus: ${capitalize(order.status)}\nTotal: ${formatPKR(order.totalAmount)}\n\n${refundNote}\n\nThis cannot be undone — the stock is returned and both parties are notified.`
    );
    if (!ok) return;
    await run(async () => {
      const res = await api.admin.cancelOrder(order.id);
      const updated = res.order;
      setNotice(
        updated.paymentStatus === 'refunded'
          ? `Order ${updated.orderNumber} cancelled — ${formatPKR(updated.refundAmount ?? 0)} refunded to the shopkeeper.`
          : `Order ${updated.orderNumber} cancelled.`
      );
    }, '');
  };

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
            {canAdminCancel(order) && (
              <Button
                type="button"
                variant="danger"
                disabled={busy}
                onClick={() => void cancelOrderByAdmin()}
              >
                Cancel Order
              </Button>
            )}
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

          {/* (4) Payment box */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Payment</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <p className="text-slate-500">Method: <span className="font-bold text-slate-900 dark:text-white">{order.paymentMethod ? (PAYMENT_METHOD_LABEL[order.paymentMethod] ?? order.paymentMethod) : '—'}</span></p>
              <p className="text-slate-500">Status: <span className="font-bold text-slate-900 dark:text-white">{PAYMENT_STATUS_LABEL[order.paymentStatus ?? 'unpaid'] ?? order.paymentStatus}</span></p>
              <p className="text-slate-500">Reference: <span className="font-bold text-slate-900 dark:text-white">{order.paymentReference || '—'}</span></p>
              <p className="text-slate-500">Channel: <span className="font-bold text-slate-900 dark:text-white">{order.paymentChannel || '—'}</span></p>
              <p className="text-slate-500">Platform fee: <span className="font-bold text-slate-900 dark:text-white">{formatPKR(order.platformFee ?? 0)}</span></p>
              {(order.amountHeld ?? 0) > 0 && (
                <p className="text-slate-500">Amount held: <span className="font-bold text-slate-900 dark:text-white">{formatPKR(order.amountHeld ?? 0)}</span></p>
              )}
              {(order.payoutAmount ?? 0) > 0 && (
                <p className="text-slate-500">Payout to supplier: <span className="font-bold text-slate-900 dark:text-white">{formatPKR(order.payoutAmount ?? 0)}</span></p>
              )}
              {(order.refundAmount ?? 0) > 0 ? (
                <p className="text-slate-500">Refunded: <span className="font-bold text-slate-900 dark:text-white">{formatPKR(order.refundAmount ?? 0)}</span></p>
              ) : order.paymentStatus === 'refunded' ? (
                <p className="text-slate-500">No payment was made — nothing to refund</p>
              ) : null}
            </div>

            {order.paymentStatus === 'payment_submitted' && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <p className="text-xs text-slate-500">
                  The shopkeeper submitted {formatPKR(order.totalAmount)} ({order.paymentReference || 'no reference'} via {order.paymentChannel || '—'}). Confirm it once the money arrived.
                </p>
                <Button type="button" disabled={busy} onClick={() => void confirmOrderPayment()}>
                  Confirm Payment
                </Button>
              </div>
            )}

            {order.paymentStatus === 'held_in_escrow' && order.paymentMethod === 'online_advance' && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <p className="text-xs text-slate-500">
                  {formatPKR(order.amountHeld ?? order.totalAmount)} is held in escrow. Release it to the supplier once both sides confirmed delivery.
                </p>
                <Button
                  type="button"
                  disabled={busy || !canRelease}
                  onClick={() => void releaseOrderPayment()}
                  className="bg-emerald-600 hover:bg-emerald-700"
                >
                  Release Payment
                </Button>
                {!canRelease && (
                  <p className="text-xs text-slate-400">{releaseWaitReason}</p>
                )}
              </div>
            )}

            {order.paymentStatus === 'frozen_dispute' && (
              <p className="text-xs font-bold text-red-600 dark:text-red-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                Payment is frozen while the dispute is open — decide the dispute first.
              </p>
            )}
          </div>

          {/* (5) Delivery box — both-sides confirmation count */}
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
                  Delivery photo uploaded{order.deliveryProof.uploadedAt ? ` on ${formatDate(order.deliveryProof.uploadedAt)}` : ''}.
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-500">No delivery photo on file yet.</p>
            )}
            <p className="text-xs text-slate-400">
              Payment releases only after both sides confirm delivery. A delivery photo is optional evidence, never required.
            </p>
          </div>

          {/* (6) Chat — read-only (evidence for disputes) */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Chat</h3>
            <p className="text-xs text-slate-400">Read-only — this thread is evidence for disputes.</p>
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
                <div key={m.id} className={`p-3 rounded-xl text-xs max-w-[85%] ${m.senderRole === 'shopkeeper' ? 'bg-asan-accent-light dark:bg-asan-dark/40 ml-auto text-right' : 'bg-slate-50 dark:bg-slate-800/60'}`}>
                  <p className="font-bold text-slate-900 dark:text-white">{m.senderName || m.senderRole}</p>
                  <p className="text-slate-600 dark:text-slate-300 mt-0.5 break-words">{m.text}</p>
                  <p className="text-xs text-slate-400 mt-1">{formatDate(m.createdAt)}</p>
                </div>
              ))}
            </div>
          </div>

          {/* (7) Dispute */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Dispute</h3>
            {dispute ? (
              <div className="space-y-2 text-xs">
                <p className="text-slate-500">Reason: <span className="font-bold text-slate-900 dark:text-white">{dispute.reasonLabel}</span></p>
                <p className="text-slate-500">Status: <span className="font-bold text-slate-900 dark:text-white">{DISPUTE_STATUS_LABEL[dispute.status]}</span></p>
                <p className="text-slate-600 dark:text-slate-300 break-words">{dispute.description}</p>
                <p className="text-xs text-slate-400">Opened by {dispute.raisedByName || dispute.raisedByRole} • {formatDate(dispute.createdAt)}</p>
                {dispute.status === 'resolved' && dispute.resolution?.decision ? (
                  <div className="p-3 rounded-xl bg-asan-accent-light dark:bg-asan-dark/40 border border-asan-border dark:border-asan-mid">
                    <p className="font-bold text-asan-dark dark:text-asan-accent-light">Admin decision: {DECISION_LABEL[dispute.resolution.decision]}</p>
                    {dispute.resolution.refundAmount > 0 && (
                      <p className="text-slate-600 dark:text-slate-300 mt-1">Refund: {formatPKR(dispute.resolution.refundAmount)}</p>
                    )}
                    {dispute.resolution.note && (
                      <p className="text-slate-600 dark:text-slate-300 mt-1 break-words">Note: {dispute.resolution.note}</p>
                    )}
                  </div>
                ) : (
                  <Link href="/admin/disputes" className="inline-block text-xs font-bold text-asan-accent dark:text-asan-accent-light hover:underline">
                    Decide it on the Disputes page →
                  </Link>
                )}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No dispute on this order.</p>
            )}
          </div>
        </div>
      </aside>
    </>
  );
}
