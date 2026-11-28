"use client";

// GROUP5-SHOPKEEPER-FIX 2026-11-29
import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { PortalHeader } from '@/components/PortalHeader';
import { StatsCard } from '@/components/StatsCard';
import { OrderTable } from '@/components/OrderTable';
import { OrderSlideOver } from '@/components/OrderSlideOver';
import { ShoppingCart, Clock, Sparkles, ArrowRight, ShieldCheck, PackageCheck, XCircle, TrendingUp } from 'lucide-react';
import { formatPKR } from '@/lib/utils';
import { api, ShopkeeperAnalytics, ShopkeeperSpendingPoint } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Order, Product } from '@/lib/types';
import { Loader } from '@/components/ui/loader';
import { AIRecommendationCard } from '@/components/AIRecommendationCard';
import { ORDER_EVENT_TYPES, PAYMENT_EVENT_TYPES, useLiveRefreshKey } from '@/hooks/useRealtime';
import { getCart, CART_UPDATED_EVENT, CartEntry } from '@/lib/cart';

type SpendingPoint = ShopkeeperSpendingPoint;

// Dependency-free SVG line/area chart for the Total Spent hero card —
// mirrors the admin Trade Volume chart (Frontend/app/admin/dashboard/
// page.tsx): Nectar green (#53B175) line + pale area fill, gridlines +
// sparse date labels, per-point values on hover via <title>. A day with
// no spend plots at 0; an all-zero period is a flat line at the baseline
// (the parent adds the "No spending" note).
function SpendingChart({ points }: { points: SpendingPoint[] }) {
  const W = 600;
  // H 120 + flex-fill: the chart fills the hero card (svg h-full +
  // preserveAspectRatio none on lg+ only; natural height on mobile).
  // The row height is driven by the side column, so the bottom row
  // does not move.
  const H = 120;
  const PAD = { l: 62, r: 8, t: 8, b: 18 };
  const n = points.length;
  const max = Math.max(0, ...points.map((p) => p.spent));
  const plotW = W - PAD.l - PAD.r;
  const plotH = H - PAD.t - PAD.b;
  const x = (i: number) => (n <= 1 ? PAD.l + plotW / 2 : PAD.l + (i * plotW) / (n - 1));
  const y = (v: number) => (max === 0 ? PAD.t + plotH : PAD.t + (1 - v / max) * plotH);
  const ticks = [...new Set([0, 1 / 3, 2 / 3, 1].map((f) => Math.round(max * f)))];
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.spent).toFixed(1)}`).join(' ');
  const areaPath = n > 0
    ? `${linePath} L${x(n - 1).toFixed(1)},${(PAD.t + plotH).toFixed(1)} L${x(0).toFixed(1)},${(PAD.t + plotH).toFixed(1)} Z`
    : '';
  // Short period (7d = 7 points): show every day's label. Longer
  // periods keep 5 sparse labels so they never overlap.
  const labelIdx = n <= 10
    ? points.map((_, i) => i)
    : [...new Set([0, Math.floor((n - 1) / 4), Math.floor((n - 1) / 2), Math.floor((3 * (n - 1)) / 4), n - 1])]
        .filter((i) => i >= 0 && i < n);
  const shortDate = (iso: string) => {
    const d = new Date(`${iso}T00:00:00`);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  };

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto lg:h-full" preserveAspectRatio="none" role="img" aria-label="Daily spending chart">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth="1" />
          <text x={PAD.l - 6} y={y(t) + 3} textAnchor="end" fontSize="10" fill="#94a3b8">
            {formatPKR(t)}
          </text>
        </g>
      ))}
      {areaPath && <path d={areaPath} fill="#53B175" opacity="0.12" />}
      {linePath && (
        <path d={linePath} fill="none" stroke="#53B175" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      )}
      {n <= 31 && points.map((p, i) => (
        <circle key={p.date} cx={x(i)} cy={y(p.spent)} r="3" fill="#ffffff" stroke="#53B175" strokeWidth="2" />
      ))}
      {points.map((p, i) => (
        <circle key={`hit-${p.date}`} cx={x(i)} cy={y(p.spent)} r="12" fill="transparent">
          <title>{`${shortDate(p.date)} — ${formatPKR(p.spent)} • ${p.orders} order${p.orders === 1 ? '' : 's'}`}</title>
        </circle>
      ))}
      {labelIdx.map((i) => (
        <text
          key={`x-${points[i].date}`}
          x={x(i)}
          y={H - 5}
          textAnchor={i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}
          fontSize="10"
          fill="#94a3b8"
        >
          {shortDate(points[i].date)}
        </text>
      ))}
    </svg>
  );
}

export default function ShopkeeperDashboardPage() {
  const { user, loading: authLoading } = useAuth();
  const [data, setData] = useState<ShopkeeperAnalytics | null>(null);
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  // GROUP5 — slide-over for Recent Orders (same as My Orders): row click /
  // Eye opens the slide-over, not a detail page.
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [recommended, setRecommended] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Spending chart — daily spend from /api/analytics/shopkeeper/spending
  // (default range 7; the dashboard keeps the COMPACT graph, the full
  // graph with the range toggle lives on the Analytics page). A failed
  // fetch never clears the hero total; it only shows a quiet note.
  const [spendPoints, setSpendPoints] = useState<SpendingPoint[] | null>(null);
  const [spendPrevTotal, setSpendPrevTotal] = useState<number | null>(null);
  const [spendLoading, setSpendLoading] = useState(false);
  const [spendError, setSpendError] = useState(false);
  // In Cart — count + total from the local cart store (lib/cart.ts),
  // kept live via the same CART_UPDATED_EVENT the navbar badge uses.
  const [cartItems, setCartItems] = useState<CartEntry[]>(() => getCart());
  // Batch 13 — live KPIs + recent orders: a matching event (or a
  // reconnect sync) bumps refreshKey; the fetch effect below refetches
  // silently on a bump, so the stats stay visible and nothing resets.
  const prevRefreshKeyRef = useRef(refreshKey);
  useLiveRefreshKey(
    [...ORDER_EVENT_TYPES, ...PAYMENT_EVENT_TYPES, 'dispute_opened', 'dispute_resolved'],
    () => setRefreshKey((k) => k + 1),
  );

  useEffect(() => {
    const refresh = () => setCartItems(getCart());
    refresh();
    window.addEventListener(CART_UPDATED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(CART_UPDATED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  useEffect(() => {
    // Wait for the auth provider to finish restoring the session from the httpOnly cookie.
    if (authLoading) return;

    // Batch 13 — silent on a live refreshKey bump (see above).
    const silent = prevRefreshKeyRef.current !== refreshKey;
    prevRefreshKeyRef.current = refreshKey;

    let mounted = true;

    if (!user) {
      if (mounted) setLoading(false);
      return;
    }

    if (!silent) setLoading(true);
    setError(null);

    // Batch 04 — KPIs come from the analytics API now (the single source of
    // truth: non-cancelled orders only — same definition as the supplier
    // side and the admin Trade Volume). GET /api/orders is paginated, so the
    // dashboard no longer fetches the full order history for its stats.
    api.shopkeeperAnalytics()
      .then((res) => {
        if (!mounted) return;
        setData(res);
      })
      .catch(() => {
        /* stats stay at 0 — the recent orders below still load */
      });

    // Recent orders only — the full list lives on the My Orders page.
    api.orders({ limit: 3 })
      .then((ordersRes) => {
        if (mounted) setRecentOrders(ordersRes.orders ?? []);
      })
      .catch((err) => {
        if (mounted) setError(err instanceof Error ? err.message : 'Failed to load dashboard');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    // Recommendations are non-critical — their failure must not mask order errors.
    api.products({ category: user.role === 'shopkeeper' ? undefined : 'all' })
      .then((productsRes) => {
        if (mounted && productsRes) setRecommended(productsRes.products.slice(0, 3));
      })
      .catch(() => {});

    return () => { mounted = false; };
  }, [user, refreshKey, authLoading]);

  // Spending chart fetch (range 7, fixed on the dashboard). Wired into
  // the live refreshKey too — the range never changes here, so there is
  // no stale-closure risk like the admin toggle has.
  useEffect(() => {
    if (authLoading || !user || user.role !== 'shopkeeper') return;
    let mounted = true;
    setSpendLoading(true);
    setSpendError(false);
    api.shopkeeper.spending(7)
      .then((res) => {
        if (!mounted) return;
        setSpendPoints(res.points ?? []);
        setSpendPrevTotal(typeof res.prevTotal === 'number' ? res.prevTotal : null);
      })
      .catch(() => { if (mounted) setSpendError(true); })
      .finally(() => { if (mounted) setSpendLoading(false); });
    return () => { mounted = false; };
  }, [authLoading, user, refreshKey]);

  // Header title — the logged-in shopkeeper's real name from useAuth()
  // (like the admin dashboard's `Welcome ${displayName}`; user.name,
  // NOT businessName — that is what the navbar shows). No "Dashboard"
  // heading, no subtitle, no mint welcome banner (see the header row
  // below: title + search + bell in one row, admin-style).
  const displayName = user?.name?.trim() || '';

  if (loading) {
    return (
      <div className="space-y-4">
        <PortalHeader
          title={displayName ? `Welcome back, ${displayName}` : 'Welcome back'}
        />
        <div className="flex items-center justify-center py-20">
          <Loader />
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="text-center py-20 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-800 p-8">
        <ShieldCheck className="w-10 h-10 text-red-400 mx-auto mb-3" />
        <h3 className="text-lg font-bold text-slate-900 dark:text-white">Please sign in</h3>
        <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
          Sign in with a shopkeeper account to continue.
        </p>
      </div>
    );
  }

  // All numbers below come from the backend (api.shopkeeperAnalytics()
  // + the spending endpoint); nothing is calculated on the frontend
  // except the vs-previous pill, which compares the endpoint's own
  // range total against its prevTotal (same pattern as the admin
  // Trade Volume hero). prevTotal 0 → "No previous data", never
  // Infinity/NaN.
  const totalOrders = data?.totalOrders ?? 0;
  const totalSpent = data?.spentTotal ?? 0;
  const pendingOrders = (data?.ordersByStatus.pending ?? 0) + (data?.ordersByStatus.confirmed ?? 0);
  const deliveredOrders = data?.ordersByStatus.delivered ?? 0;
  const cancelledOrders = data?.ordersByStatus.cancelled ?? 0;
  const deliveredSpend = data?.spentDelivered ?? 0;
  const currentSpend = spendPoints ? spendPoints.reduce((sum, p) => sum + p.spent, 0) : null;
  let spendChange: string | undefined;
  let spendPositive = true;
  if (currentSpend !== null && spendPrevTotal !== null) {
    if (spendPrevTotal === 0) {
      if (currentSpend > 0) spendChange = 'No previous data';
    } else {
      const pct = ((currentSpend - spendPrevTotal) / spendPrevTotal) * 100;
      spendChange = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
      spendPositive = pct >= 0;
    }
  }
  const spendSuffix = spendChange && spendChange !== 'No previous data'
    ? 'vs previous 7 days'
    : '';

  // In Cart — from the local cart store only (same subtotal definition
  // as the cart page: unit price × quantity).
  const cartCount = cartItems.reduce((sum, entry) => sum + entry.quantity, 0);
  const cartTotal = cartItems.reduce((sum, entry) => sum + entry.product.price * entry.quantity, 0);

  return (
    <div className="space-y-4">
      <PortalHeader
        title={displayName ? `Welcome back, ${displayName}` : 'Welcome back'}
      />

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

      {/* Total Spent hero (2 cols) + side stats (1 col) — admin
          dashboard layout, shopkeeper data only. The hero total is the
          all-time backend figure; the compact graph inside it is the
          last 7 days from the spending endpoint. */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <StatsCard
          title="Total Spent"
          value={formatPKR(totalSpent)}
          change={spendChange}
          changeSuffix={spendSuffix}
          isPositive={spendPositive}
          size="lg"
          className="lg:col-span-2 p-3 lg:flex lg:flex-col"
        >
          <div className="mt-2 flex flex-1 flex-col min-h-0">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Spending per day</p>
              <p className="text-xs font-bold text-slate-400">Last 7 days</p>
            </div>
            <div className="mt-1 flex-1 min-h-0">
              {spendLoading && !spendPoints ? (
                <div className="h-full min-h-[96px] rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse flex items-center justify-center">
                  <span className="text-xs text-slate-400">Loading chart…</span>
                </div>
              ) : spendPoints && spendPoints.length > 0 ? (
                <SpendingChart points={spendPoints} />
              ) : (
                <div className="h-full min-h-[96px] rounded-xl border border-dashed border-slate-200 dark:border-slate-700 flex items-center justify-center">
                  <span className="text-xs text-slate-400">
                    {spendError ? 'Chart unavailable — daily spending couldn’t be loaded.' : 'No spending in this period.'}
                  </span>
                </div>
              )}
            </div>
            {spendError && spendPoints && spendPoints.length > 0 && (
              <p className="mt-1.5 text-xs text-slate-400">Chart may be out of date — daily spending couldn’t be refreshed.</p>
            )}
            {spendPoints && spendPoints.length > 0 && spendPoints.every((p) => p.spent === 0) && (
              <p className="mt-1.5 text-xs text-slate-400">No spending in this period.</p>
            )}
          </div>
        </StatsCard>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1 gap-3">
          <StatsCard
            title="Total Wholesale Orders"
            value={String(totalOrders)}
            icon={ShoppingCart}
            className="p-3"
          />
          <StatsCard
            title="Pending Orders"
            value={String(pendingOrders)}
            icon={Clock}
            className="p-3"
          />
          <StatsCard
            title="Delivered Orders"
            value={String(deliveredOrders)}
            icon={PackageCheck}
            className="p-3 col-span-2 sm:col-span-1"
          />
        </div>
      </div>

      {/* Bottom row — 3 equal-height cards, backend values only (In Cart
          from the cart store). */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <StatsCard
          title="Delivered Spend"
          value={formatPKR(deliveredSpend)}
          icon={TrendingUp}
          className="p-3 h-full"
        />
        <StatsCard
          title="Cancelled Orders"
          value={String(cancelledOrders)}
          icon={XCircle}
          className="p-3 h-full"
        />
        <Link href="/shopkeeper/cart" className="block h-full col-span-2 sm:col-span-1">
          <StatsCard
            title="In Cart"
            value={`${cartCount} item${cartCount === 1 ? '' : 's'}`}
            subline={formatPKR(cartTotal)}
            icon={ShoppingCart}
            className="p-3 h-full"
          />
        </Link>
      </div>

      {/* AI Recommendations Section */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-asan-accent" />
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Recommended for You</h3>
            <span className="text-xs text-slate-400 hidden sm:inline">Products from the marketplace</span>
          </div>
          <Link href="/marketplace" className="text-xs font-bold text-asan-accent dark:text-asan-accent-light hover:underline flex items-center gap-1">
            <span>Browse all</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {recommended.map((product) => (
            <AIRecommendationCard key={product.id} product={product} />
          ))}
        </div>
      </div>

      {/* Recent Orders Section */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">Recent Orders</h3>
          <Link href="/shopkeeper/orders" className="text-xs font-bold text-asan-accent dark:text-asan-accent-light hover:underline">
            View all
          </Link>
        </div>
        <OrderTable orders={recentOrders} onSelect={setSelectedOrder} />
      </div>

      {/* GROUP5 — slide-over for a Recent Order (same as My Orders). */}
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
