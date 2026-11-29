// GROUP5-SHOPKEEPER-FIX 2026-11-29
// ADMIN-ORDERS-FILTER-DROPDOWN 2026-11-29
"use client";

import React, { useState, useEffect, useRef } from 'react';
import { PortalHeader } from '@/components/PortalHeader';
import { OrderTable } from '@/components/OrderTable';
import { OrderSlideOver } from '@/components/OrderSlideOver';
import { Order, OrderStatus } from '@/lib/types';
import { api } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Loader } from '@/components/ui/loader';
import { Dropdown } from '@/components/ui/dropdown';
import { ORDER_EVENT_TYPES, PAYMENT_EVENT_TYPES, useLiveRefreshKey } from '@/hooks/useRealtime';
import { capitalize } from '@/lib/utils';
import { Search } from 'lucide-react';

export default function ShopkeeperOrdersPage() {
  const { user, loading: authLoading } = useAuth();
  const [activeTab, setActiveTab] = useState<'All' | OrderStatus>('All');
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  const [myRole, setMyRole] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Batch 13 — live list: a matching event (or a reconnect sync) bumps
  // refreshKey; the fetch effect below refetches silently on a bump, so
  // the table, scroll and active tab never reset.
  const prevRefreshKeyRef = useRef(refreshKey);
  useLiveRefreshKey(
    [...ORDER_EVENT_TYPES, ...PAYMENT_EVENT_TYPES, 'dispute_opened', 'dispute_resolved'],
    () => setRefreshKey((k) => k + 1),
  );
  // Batch 04 — GET /api/orders is paginated (50/page); older orders load
  // via the "Load more" button below instead of one giant response.
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loadingMore, setLoadingMore] = useState(false);
  // Remaining-fixes — mirror of `page` for the fetch effect: a live bump
  // must re-fetch every chunk already loaded via "Load more" (pages 1..page).
  // `page` itself can't be an effect dep (Load more would refetch and reset
  // the list), so the effect reads the ref instead.
  const pageRef = useRef(page);
  useEffect(() => { pageRef.current = page; }, [page]);
  // Batch 20 (audit (c)-5) — every fetch run gets an id; a response
  // that resolves AFTER a newer fetch started is ignored, so two rapid
  // live events can no longer resolve out of order and let the stale
  // list win. (`mounted` alone only guards unmount, not supersede.)
  const fetchSeqRef = useRef(0);
  // GROUP5 — search + slide-over. Search filters the orders already
  // loaded on this page (client-side, like the status pills); the
  // slide-over replaces the old order detail page entirely.
  const [search, setSearch] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);

  // Current session user — useAuth() is called at the top of the component
  // only, never inside useEffect. This effect only READS user/authLoading.
  useEffect(() => {
    if (authLoading) return;

    if (!user) {
      setMyId(null);
      setMyRole(null);
      setLoading(false);
      return;
    }

    setMyId(user.id);
    setMyRole(user.role);
  }, [authLoading, user]);

  // Fetch orders once we know who's logged in.
  // NOTE: `loading` must NOT be in the dependency array (it used to be) —
  // with it there, the `if (!myId || loading) return` guard above bailed out
  // while loading was still `true`, so the fetch never started and the page
  // stayed stuck on the spinner forever.
  useEffect(() => {
    if (!myId) return;
    // Batch 13 — silent on a live refreshKey bump (see above).
    const silent = prevRefreshKeyRef.current !== refreshKey;
    prevRefreshKeyRef.current = refreshKey;
    let mounted = true;
    if (!silent) setLoading(true);
    setError(null);
    // Remaining-fixes — a live bump refetches pages 1..page (the chunks
    // already loaded via "Load more") so the list keeps its place; only a
    // fresh load resets to page 1.
    const pagesToLoad = silent ? Math.max(1, pageRef.current) : 1;
    if (!silent) setPage(1);
    // Batch 20 (audit (c)-5) — see fetchSeqRef above.
    const requestId = ++fetchSeqRef.current;
    Promise.all(
      Array.from({ length: pagesToLoad }, (_, i) => api.orders({ limit: 50, page: i + 1 })),
    )
      .then((responses) => {
        if (mounted && requestId === fetchSeqRef.current) {
          // Support both shopkeeper (buyerId) and supplier (supplierId) views.
          const all = responses.flatMap((res) => {
            const myOrders = res.orders.filter((o) =>
              myRole === 'shopkeeper'
                ? String(o.buyerId) === String(myId)
                : String(o.supplierId) === String(myId)
            );
            // GET /api/orders is already scoped to the signed-in user by the
            // backend, so if the local id shape doesn't line up (e.g. legacy
            // mock session) fall back to the server-filtered list instead of
            // silently showing an empty page.
            return myOrders.length > 0 ? myOrders : res.orders;
          });
          setOrders(all);
          setTotalPages(responses[responses.length - 1]?.totalPages ?? 1);
        }
      })
      .catch((err) => {
        if (mounted && requestId === fetchSeqRef.current) setError(err instanceof Error ? err.message : 'Failed to load orders');
      })
      .finally(() => {
        if (mounted && requestId === fetchSeqRef.current) setLoading(false);
      });
    return () => { mounted = false; };
  }, [myId, myRole, refreshKey]);

  const filteredOrders = orders.filter((order) => {
    if (activeTab !== 'All' && order.status !== activeTab) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    const hay = `${order.orderNumber} ${order.buyerName} ${order.supplierName} ${order.items.map((i) => i.productName).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });

  // Buyer cancel: only while the order is still pending (supplier hasn't
  // confirmed yet). The backend enforces the same rule + gives the stock back.
  const handleCancelOrder = async (order: Order) => {
    const ok = window.confirm(
      `Cancel order ${order.orderNumber}?\n\nThe order will be cancelled and the supplier will not receive it.`
    );
    if (!ok) return;
    try {
      await api.updateOrderStatus(order.id, 'cancelled');
      setRefreshKey((k) => k + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel order.');
    }
  };

  // Batch 04 — appends the next page of orders (newest-first, so "more"
  // means older orders).
  const loadMore = () => {
    const nextPage = page + 1;
    if (nextPage > totalPages || loadingMore || !myId) return;
    setLoadingMore(true);
    api.orders({ limit: 50, page: nextPage })
      .then((res) => {
        const myOrders = res.orders.filter((o) =>
          myRole === 'shopkeeper'
            ? String(o.buyerId) === String(myId)
            : String(o.supplierId) === String(myId)
        );
        setOrders((prev) => [...prev, ...(myOrders.length > 0 ? myOrders : res.orders)]);
        setPage(nextPage);
        setTotalPages(res.totalPages ?? 1);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Failed to load more orders');
      })
      .finally(() => setLoadingMore(false));
  };

  const isEmpty = !loading && orders.length === 0 && myId;

  return (
    <div className="space-y-4">
      <PortalHeader
        title="My Orders"
        subtitle="Shopkeeper Portal"
      />

      {/* GROUP5 — Admin Orders-style toolbar: search + Filter dropdown
          ABOVE the fixed-height internal-scroll card (OrderTable). One
          flex row, flex-nowrap: the dropdown stays right of the search
          on mobile too. */}
      <div className="flex flex-nowrap items-center gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search order #, buyer, supplier or product..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 pr-4 py-2 w-full rounded-xl border border-slate-200 bg-white text-xs dark:bg-slate-900 dark:border-slate-800 dark:text-white focus:outline-none focus:border-asan-accent transition"
          />
        </div>
        {/* Filter dropdown — the 7 status pills used to sit in an open row
            below the search (cut off on mobile). Same options and behaviour:
            single-select, exactly what the pill onClick did (setActiveTab —
            no setPage(1); the fetch effect resets the page on a fresh load).
            search={false} per the Users filter precedent; prefix="Filter"
            so the button reads "Filter: All". panelClassName="right-0":
            the shared Dropdown's panel is left-0 below sm, so under a
            right-edge button it would slide off the right edge on mobile
            — with no width + left:0 + right:0 it stretches to the
            button's width instead (shrink-fits right-aligned on sm+).
            listMaxH 260 shows all 7 options without an inner scrollbar. */}
        <div className="shrink-0">
          <Dropdown
            options={(['All', 'pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'] as const).map((t) => ({ value: t, label: t === 'All' ? 'All' : capitalize(t) }))}
            value={activeTab}
            onChange={(v) => setActiveTab(v as 'All' | OrderStatus)}
            prefix="Filter"
            search={false}
            panelClassName="right-0"
            listMaxH={260}
            ariaLabel="Filter by status"
          />
        </div>
      </div>

      {authLoading && (
        <div className="flex items-center justify-center py-16">
          <Loader />
        </div>
      )}

      {loading && myId && (
        <div className="flex items-center justify-center py-16">
          <Loader />
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4 text-sm text-red-700 dark:text-red-300">
          <div className="flex items-center gap-2">
            <span>⚠️</span>
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setRefreshKey((k) => k + 1)}
            className="shrink-0 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition"
          >
            Retry
          </button>
        </div>
      )}

      {isEmpty && (
        <div className="text-center py-16 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800">
          <p className="text-sm text-slate-500">No orders yet.</p>
          <p className="text-xs text-slate-400 mt-1">Browse the marketplace to add items to your cart.</p>
        </div>
      )}

      {!loading && !error && myId !== null && filteredOrders.length === 0 && !isEmpty && (
        <div className="text-center py-16 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800">
          <p className="text-sm text-slate-500">No orders match the selected filter.</p>
        </div>
      )}

      {filteredOrders.length > 0 && (
        <OrderTable
          orders={filteredOrders}
          onCancel={handleCancelOrder}
          onSelect={setSelectedOrder}
          footer={`Showing ${filteredOrders.length} of ${orders.length} order${orders.length === 1 ? '' : 's'}`}
        />
      )}

      {page < totalPages && (
        <div className="flex justify-center pt-2">
          <button
            type="button"
            onClick={loadMore}
            disabled={loadingMore}
            className="px-4 py-2 rounded-xl bg-asan-dark text-white text-xs font-bold shadow-md transition disabled:opacity-50"
          >
            {loadingMore ? 'Loading…' : 'Load more orders'}
          </button>
        </div>
      )}

      {/* GROUP5 — row click / Eye opens the slide-over, not a detail page. */}
      {selectedOrder && (
        <OrderSlideOver
          orderId={selectedOrder.id}
          onClose={() => setSelectedOrder(null)}
          onOrderChanged={() => setRefreshKey((k) => k + 1)}
        />
      )}
    </div>
  );
}
