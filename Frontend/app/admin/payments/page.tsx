// ADMIN-PAYMENT-PAGES 2026-11-29
"use client";

import React, { useEffect, useState } from 'react';
import { PortalHeader } from '@/components/PortalHeader';
import { Loader } from '@/components/ui/loader';
import { Badge } from '@/components/ui/badge';
import { Search, ShieldCheck, Package, Eye, Wallet, Banknote, Percent } from 'lucide-react';
import { AdminPaymentSlideOver } from '@/components/AdminPaymentSlideOver';
import { api, type AdminPaymentRow, type AdminPaymentSummary, type AdminPaymentFilterStatus } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Button } from '@/components/ui/button';
import { Dropdown } from '@/components/ui/dropdown';
import { formatPKR, formatDate } from '@/lib/utils';

/**
 * Admin Payments — the PLATFORM account's money trail: what came in,
 * what is held in escrow, what was released to suppliers, and the 2%
 * fee kept on each order. One row per order; row click / Eye opens
 * the payment slide-over with the full 3-step trail.
 *
 * Only the platform's account is shown here — no supplier payout
 * accounts (those live on the supplier's own Account Management
 * page). The fee and payout in every row are the STORED values from
 * the backend, never computed here.
 *
 * Pattern mirrors the admin orders page: PortalHeader with
 * hideSearch (bell only), search + Filter dropdown above the card,
 * internal scroll, sticky header, 400ms debounce + Enter flush.
 * This view is read-only — there are no payment actions here.
 */

const FILTERS: { value: 'all' | AdminPaymentFilterStatus; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'held', label: 'Held' },
  { value: 'released', label: 'Released' },
  { value: 'pending', label: 'Pending' },
  { value: 'cancelled', label: 'Cancelled' },
];

/** The payment-status word shown on a row (from paymentStatus). */
const paymentStatusLabel = (ps: string): string => {
  switch (ps) {
    case 'unpaid': return 'Unpaid';
    case 'payment_submitted': return 'Submitted';
    case 'held_in_escrow': return 'Held';
    case 'released': return 'Released';
    case 'paid': return 'Paid';
    case 'frozen_dispute': return 'Frozen';
    case 'refunded': return 'Refunded';
    default: return ps;
  }
};

/** The filter-status word for the STATUS badge (order cancelled wins). */
const filterStatusOf = (row: AdminPaymentRow): string => {
  if (row.status === 'cancelled') return 'Cancelled';
  switch (row.paymentStatus) {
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

export default function AdminPaymentsPage() {
  const { user, loading: authLoading } = useAuth();
  const [orders, setOrders] = useState<AdminPaymentRow[]>([]);
  const [summary, setSummary] = useState<AdminPaymentSummary | null>(null);
  const [activeFilter, setActiveFilter] = useState<'all' | AdminPaymentFilterStatus>('all');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  // Search is name-only (order number / shopkeeper / supplier names),
  // 400ms debounced like the admin orders page; Enter flushes it.
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Slide-over: the selected row opens AdminPaymentSlideOver (row click
  // or the Eye button). Null = closed.
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 400);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (authLoading) return;
    let mounted = true;
    if (!user || (user.role !== 'admin' && user.role !== 'subadmin')) {
      if (mounted) setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api.admin
      .listPayments({ q: debouncedSearch || undefined, status: activeFilter === 'all' ? undefined : activeFilter, page, limit: 20 })
      .then((res) => {
        if (!mounted) return;
        setOrders(res.orders ?? []);
        setSummary(res.summary ?? null);
        setTotalPages(res.totalPages ?? 1);
        setTotal(res.total ?? res.orders?.length ?? 0);
        // The backend clamps out-of-range pages (safePage): sync the UI
        // to the page it actually served.
        if (res.page !== undefined && res.page !== page) setPage(res.page);
      })
      .catch((err) => { if (mounted) setError(err instanceof Error ? err.message : 'Failed to load payments.'); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, activeFilter, debouncedSearch, authLoading, page]);

  if (authLoading) {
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
        <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">Sign in with an admin or sub-admin account to view platform payments.</p>
      </div>
    );
  }

  const counts = summary?.counts;

  return (
    <div className="space-y-4">
      <PortalHeader
        title="Payments"
        subtitle="Platform account — money in, held, released"
        hideSearch
      />

      {error && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
          ⚠️ {error}
        </div>
      )}

      {/* Summary cards — totals straight from the endpoint summary. */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <div className="flex items-center gap-2">
            <Wallet className="w-4 h-4 text-asan-accent shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Money in Escrow</p>
          </div>
          <p className="text-xl font-bold text-slate-900 dark:text-white mt-2 whitespace-nowrap">{formatPKR(summary?.escrowTotal ?? 0)}</p>
          <p className="text-xs text-slate-400 mt-1">{counts ? `${counts.held} order${counts.held === 1 ? '' : 's'} held` : '—'}</p>
        </div>
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <div className="flex items-center gap-2">
            <Banknote className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Released to Suppliers</p>
          </div>
          <p className="text-xl font-bold text-slate-900 dark:text-white mt-2 whitespace-nowrap">{formatPKR(summary?.releasedTotal ?? 0)}</p>
          <p className="text-xs text-slate-400 mt-1">{counts ? `${counts.released} order${counts.released === 1 ? '' : 's'} released` : '—'}</p>
        </div>
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <div className="flex items-center gap-2">
            <Percent className="w-4 h-4 text-asan-accent shrink-0" />
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">Fees Collected</p>
          </div>
          <p className="text-xl font-bold text-slate-900 dark:text-white mt-2 whitespace-nowrap">{formatPKR(summary?.feesCollected ?? 0)}</p>
          <p className="text-xs text-slate-400 mt-1">{counts ? `${counts.total} order${counts.total === 1 ? '' : 's'} in total` : '—'}</p>
        </div>
      </div>

      <div className="flex flex-nowrap items-center gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search order #, shopkeeper or supplier..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              // Enter flushes the 400ms debounce (searches at once);
              // the filter stays exactly as it is.
              if (e.key === 'Enter') {
                setDebouncedSearch(search.trim());
              }
            }}
            className="pl-9 pr-4 py-2 w-full rounded-xl border border-slate-200 bg-white text-xs dark:bg-slate-900 dark:border-slate-800 dark:text-white focus:outline-none focus:border-asan-accent transition"
          />
        </div>
        {/* Filter dropdown — same shared Dropdown as the admin orders
            filter: prefix="Filter", search={false} (5 options fit
            without one), panelClassName="right-0" so the panel never
            slides off the right edge on mobile. Page resets to 1 on
            change. */}
        <div className="shrink-0">
          <Dropdown
            options={FILTERS.map((f) => ({ value: f.value, label: f.label }))}
            value={activeFilter}
            onChange={(v) => { setPage(1); setActiveFilter(v as 'all' | AdminPaymentFilterStatus); }}
            prefix="Filter"
            search={false}
            panelClassName="right-0"
            listMaxH={260}
            ariaLabel="Filter by payment status"
          />
        </div>
      </div>

      {loading ? (
        <Loader />
      ) : orders.length === 0 ? (
        <div className="text-center py-16 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800">
          <Package className="w-8 h-8 text-slate-400 mx-auto mb-2" />
          <p className="text-sm text-slate-500">No payments match the selected filter.</p>
        </div>
      ) : (
        <div className="max-h-[500px] overflow-y-auto overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
          <table className="min-w-[980px] w-full text-left text-sm">
            <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-800 text-xs font-semibold uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-4 py-3">Order ID</th>
                <th className="px-4 py-3">Shopkeeper</th>
                <th className="px-4 py-3">Supplier</th>
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3">Amount</th>
                <th className="px-4 py-3">Fee (2%)</th>
                <th className="px-4 py-3">Supplier Got</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {orders.map((o) => {
                const status = filterStatusOf(o);
                // Paid when the payment status is anything but unpaid;
                // the word in brackets says which state it is in.
                const paidMarker = o.paymentStatus === 'unpaid'
                  ? 'Unpaid'
                  : `Paid · ${paymentStatusLabel(o.paymentStatus)}`;
                return (
                  <tr key={o.id} onClick={() => setSelectedOrderId(o.id)} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition cursor-pointer">
                    <td className="px-4 py-3 font-mono font-bold text-xs text-asan-accent dark:text-asan-accent-light whitespace-nowrap">
                      {o.orderNumber}
                    </td>
                    <td className="px-4 py-3 text-xs font-bold text-slate-900 dark:text-white whitespace-nowrap">
                      {o.buyerName}
                    </td>
                    <td className="px-4 py-3 text-xs font-bold text-slate-900 dark:text-white whitespace-nowrap">
                      {o.supplierName}
                    </td>
                    <td className="px-4 py-3 min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">{o.productName}</p>
                      <p className="text-xs text-slate-400 whitespace-nowrap">{o.itemCount} item{o.itemCount === 1 ? '' : 's'}</p>
                    </td>
                    <td className="px-4 py-3 text-xs font-bold text-slate-900 dark:text-white whitespace-nowrap">
                      {formatPKR(o.totalAmount)}
                    </td>
                    {/* Fee (2%) + Supplier Got are the STORED values —
                        never computed here. */}
                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatPKR(o.platformFee ?? 0)}
                    </td>
                    <td className="px-4 py-3 text-xs font-bold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                      {formatPKR(o.payoutAmount ?? 0)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <Badge variant={statusVariant(status)}>{status}</Badge>
                      <p className="text-xs text-slate-400 mt-1">{paidMarker}</p>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatDate(o.createdAt)}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      {/* stopPropagation: the row click opens the
                          slide-over; the Eye button must not double it. */}
                      <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          aria-label={`View ${o.orderNumber}`}
                          onClick={() => setSelectedOrderId(o.id)}
                        >
                          <Eye className="w-4 h-4" />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!loading && totalPages > 1 && (
        <div className="flex items-center justify-between gap-3 pt-2">
          <p className="text-xs text-slate-500">
            Page {page} of {totalPages} • {total} order{total === 1 ? '' : 's'}
          </p>
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              Previous
            </Button>
            <Button type="button" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
              Next
            </Button>
          </div>
        </div>
      )}

      <AdminPaymentSlideOver
        orderId={selectedOrderId}
        onClose={() => setSelectedOrderId(null)}
      />
    </div>
  );
}
