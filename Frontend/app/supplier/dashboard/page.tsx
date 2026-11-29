"use client";

// GROUP6-SUPPLIER-FIX 2026-11-29
import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { PortalHeader } from '@/components/PortalHeader';
import { StatsCard } from '@/components/StatsCard';
import { OrderTable } from '@/components/OrderTable';
import { SupplierOrderSlideOver } from '@/components/SupplierOrderSlideOver';
import { ProductImage } from '@/components/ProductImage';
import { Package, ShoppingCart, Clock, Boxes, PackageCheck, XCircle, TrendingUp } from 'lucide-react';
import { formatPKR } from '@/lib/utils';
import { api, SupplierRevenuePoint } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Order, Product, User } from '@/lib/types';
import { Loader } from '@/components/ui/loader';
import { ORDER_EVENT_TYPES, PAYMENT_EVENT_TYPES, useLiveRefreshKey } from '@/hooks/useRealtime';

type RevenuePoint = SupplierRevenuePoint;

// Dependency-free SVG line/area chart for the Total Revenue hero card —
// mirrors the admin Trade Volume chart (Frontend/app/admin/dashboard/
// page.tsx) and the Group 5 shopkeeper SpendingChart: Nectar green
// (#53B175) line + pale area fill, gridlines + sparse date labels,
// per-point values on hover via <title>. A day with no revenue plots
// at 0; an all-zero period is a flat line at the baseline (the parent
// adds the "No revenue" note).
function RevenueChart({ points }: { points: RevenuePoint[] }) {
  const W = 600;
  // H 120 + flex-fill: the chart fills the hero card (svg h-full +
  // preserveAspectRatio none on lg+ only; natural height on mobile).
  // The row height is driven by the side column, so the bottom row
  // does not move.
  const H = 120;
  const PAD = { l: 62, r: 8, t: 8, b: 18 };
  const n = points.length;
  const max = Math.max(0, ...points.map((p) => p.revenue));
  const plotW = W - PAD.l - PAD.r;
  const plotH = H - PAD.t - PAD.b;
  const x = (i: number) => (n <= 1 ? PAD.l + plotW / 2 : PAD.l + (i * plotW) / (n - 1));
  const y = (v: number) => (max === 0 ? PAD.t + plotH : PAD.t + (1 - v / max) * plotH);
  const ticks = [...new Set([0, 1 / 3, 2 / 3, 1].map((f) => Math.round(max * f)))];
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.revenue).toFixed(1)}`).join(' ');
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
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto lg:h-full" preserveAspectRatio="none" role="img" aria-label="Daily revenue chart">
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
        <circle key={p.date} cx={x(i)} cy={y(p.revenue)} r="3" fill="#ffffff" stroke="#53B175" strokeWidth="2" />
      ))}
      {points.map((p, i) => (
        <circle key={`hit-${p.date}`} cx={x(i)} cy={y(p.revenue)} r="12" fill="transparent">
          <title>{`${shortDate(p.date)} — ${formatPKR(p.revenue)} • ${p.orders} order${p.orders === 1 ? '' : 's'}`}</title>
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

export default function SupplierDashboardPage() {
  // Recent received orders (latest 3) + own listings. GET /api/orders and
  // GET /api/products are paginated, so the dashboard only fetches the rows
  // it renders; the KPIs come from the analytics API (see below).
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  // Batch 04 — KPI numbers from the analytics API (single source of truth:
  // non-cancelled orders only), so they stay correct no matter how many
  // orders the supplier has.
  const [analytics, setAnalytics] = useState<{
    totalOrders: number;
    revenueTotal: number;
    revenueDelivered: number;
    pendingOrders: number;
    deliveredOrders: number;
    cancelledOrders: number;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { user, loading: authLoading } = useAuth();
  const [refreshKey, setRefreshKey] = useState(0);
  // Slide-over for a Recent Received Order (same pattern as the
  // shopkeeper dashboard): row click / Eye opens the supplier
  // slide-over, not the detail page. The slide-over component itself
  // is built by Worker B — this page only renders it with its exact
  // props interface.
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  // Revenue chart — daily revenue from /api/analytics/supplier/revenue
  // (default range 7; the dashboard keeps the COMPACT graph, the full
  // graph with the range toggle lives on the Analytics page). A failed
  // fetch never clears the hero total; it only shows a quiet note.
  const [revPoints, setRevPoints] = useState<RevenuePoint[] | null>(null);
  const [revPrevTotal, setRevPrevTotal] = useState<number | null>(null);
  const [revLoading, setRevLoading] = useState(false);
  const [revError, setRevError] = useState(false);
  // Batch 13 — live KPIs + recent orders: a matching event (or a
  // reconnect sync) bumps refreshKey; the fetch effect below refetches
  // silently on a bump, so the stats stay visible and nothing resets.
  const prevRefreshKeyRef = useRef(refreshKey);
  useLiveRefreshKey(
    [...ORDER_EVENT_TYPES, ...PAYMENT_EVENT_TYPES, 'rating_received', 'dispute_opened', 'dispute_resolved'],
    () => setRefreshKey((k) => k + 1),
  );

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

    api.supplierAnalytics()
      .then((data) => {
        if (!mounted) return;
        setAnalytics({
          totalOrders: data.totalOrders,
          revenueTotal: data.revenueTotal,
          revenueDelivered: data.revenueDelivered,
          pendingOrders: data.ordersByStatus.pending || 0,
          deliveredOrders: data.ordersByStatus.delivered || 0,
          cancelledOrders: data.ordersByStatus.cancelled || 0,
        });
      })
      .catch(() => {
        /* KPIs stay at 0 — the orders and listings below still load */
      });

    // Recent orders only — the full list lives on the Received Orders page.
    api.orders({ limit: 3 })
      .then((ordersRes) => {
        if (!mounted) return;
        const mine = ordersRes.orders.filter((o: Order) => String(o.supplierId) === String(user.id));
        // Loose (string) comparison + server-list fallback: if the id shapes
        // ever diverge we still show the orders instead of an empty table.
        setOrders(mine.length > 0 ? mine : ordersRes.orders);
      })
      .catch((err) => {
        if (mounted) setError(err instanceof Error ? err.message : 'Failed to load dashboard');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    // Own listings only — the backend filters by supplierId, so a supplier
    // with many listings is no longer cut off by the catalogue page size.
    api.products({ supplierId: user.id, limit: 100 })
      .then((productsRes) => {
        if (!mounted) return;
        setProducts(productsRes.products);
      })
      .catch(() => {
        /* listings are secondary — never hide the orders because of this */
      });

    return () => { mounted = false; };
  }, [user, refreshKey, authLoading]);

  // Revenue chart fetch (range 7, fixed on the dashboard). Wired into
  // the live refreshKey too — the range never changes here, so there is
  // no stale-closure risk like the admin toggle has.
  useEffect(() => {
    if (authLoading || !user || user.role !== 'supplier') return;
    let mounted = true;
    setRevLoading(true);
    setRevError(false);
    api.supplier.revenue(7)
      .then((res) => {
        if (!mounted) return;
        setRevPoints(res.points ?? []);
        setRevPrevTotal(typeof res.prevTotal === 'number' ? res.prevTotal : null);
      })
      .catch(() => { if (mounted) setRevError(true); })
      .finally(() => { if (mounted) setRevLoading(false); });
    return () => { mounted = false; };
  }, [authLoading, user, refreshKey]);

  // Header title — the LOGGED-IN supplier's real name from useAuth()
  // (user.name, like the shopkeeper dashboard's `Welcome back,
  // {displayName}`). Never hardcoded — the business name below is the
  // data-driven subtitle the page already showed (businessName, city,
  // orders received), not the title.
  const displayName = user?.name?.trim() || '';

  if (!user) {
    return (
      <div className="flex items-center justify-center py-20">
        <svg className="animate-spin h-8 w-8 text-asan-accent" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path>
        </svg>
      </div>
    );
  }

  // KPI values come from the analytics API (non-cancelled orders only) —
  // the same definition as the shopkeeper dashboard and the admin Trade
  // Volume, so the numbers can never drift between pages.
  const totalRevenue = analytics?.revenueTotal ?? 0;
  const totalOrders = analytics?.totalOrders ?? 0;
  const pendingOrders = analytics?.pendingOrders ?? 0;
  const deliveredOrders = analytics?.deliveredOrders ?? 0;
  const cancelledOrders = analytics?.cancelledOrders ?? 0;
  const deliveredRevenue = analytics?.revenueDelivered ?? 0;
  const activeListings = products.filter((p) => p.status === 'Active').length;
  const recentOrders = orders.slice(0, 3);

  // Vs-previous-period change for the Total Revenue hero card: the
  // current period total comes from the chart points, prevTotal from
  // the endpoint. prevTotal 0 → "No previous data", never Infinity/NaN.
  const currentRevenue = revPoints ? revPoints.reduce((sum, p) => sum + p.revenue, 0) : null;
  let revChange: string | undefined;
  let revPositive = true;
  if (currentRevenue !== null && revPrevTotal !== null) {
    if (revPrevTotal === 0) {
      if (currentRevenue > 0) revChange = 'No previous data';
    } else {
      const pct = ((currentRevenue - revPrevTotal) / revPrevTotal) * 100;
      revChange = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
      revPositive = pct >= 0;
    }
  }
  const revSuffix = revChange && revChange !== 'No previous data'
    ? 'vs previous 7 days'
    : '';

  return (
    <div className="space-y-4">
      {/* Bell fix — this page imported PortalHeader but never rendered it,
          so suppliers saw no bell. The heading block is replaced by the
          header (welcome title + the business subtitle it already showed).
          Header search is hidden on this page (Revision 1: bell on the
          right, no search bar) — the bell stays. */}
      <PortalHeader
        title={displayName ? `Welcome back, ${displayName}` : 'Welcome back'}
        subtitle={`${user.businessName || user.name}${user.city ? ` • ${user.city}` : ''} • ${totalOrders} order${totalOrders === 1 ? '' : 's'} received`}
        hideSearch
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

      {/* Total Revenue hero (2 cols) + side stats (1 col) — admin
          dashboard layout, supplier data only. The hero total is the
          all-time backend figure; the compact graph inside it is the
          last 7 days from the revenue endpoint. */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <StatsCard
          title="Total Revenue"
          value={formatPKR(totalRevenue)}
          valueClassName="whitespace-nowrap"
          change={revChange}
          changeSuffix={revSuffix}
          isPositive={revPositive}
          size="lg"
          className="lg:col-span-2 p-3 lg:flex lg:flex-col"
        >
          <div className="mt-2 flex flex-1 flex-col min-h-0">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Revenue per day</p>
              <p className="text-xs font-bold text-slate-400">Last 7 days</p>
            </div>
            <div className="mt-1 flex-1 min-h-0">
              {revLoading && !revPoints ? (
                <div className="h-full min-h-[96px] rounded-xl bg-slate-100 dark:bg-slate-800 animate-pulse flex items-center justify-center">
                  <span className="text-xs text-slate-400">Loading chart…</span>
                </div>
              ) : revPoints && revPoints.length > 0 ? (
                <RevenueChart points={revPoints} />
              ) : (
                <div className="h-full min-h-[96px] rounded-xl border border-dashed border-slate-200 dark:border-slate-700 flex items-center justify-center">
                  <span className="text-xs text-slate-400">
                    {revError ? 'Chart unavailable — daily revenue couldn’t be loaded.' : 'No revenue in this period.'}
                  </span>
                </div>
              )}
            </div>
            {revError && revPoints && revPoints.length > 0 && (
              <p className="mt-1.5 text-xs text-slate-400">Chart may be out of date — daily revenue couldn’t be refreshed.</p>
            )}
            {revPoints && revPoints.length > 0 && revPoints.every((p) => p.revenue === 0) && (
              <p className="mt-1.5 text-xs text-slate-400">No revenue in this period.</p>
            )}
          </div>
        </StatsCard>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1 gap-3">
          <StatsCard
            title="Total Orders"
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

      {/* Bottom row — 3 equal-height cards, backend values only. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <StatsCard
          title="Delivered Revenue"
          value={formatPKR(deliveredRevenue)}
          valueClassName="text-xl sm:text-xl whitespace-nowrap"
          icon={TrendingUp}
          className="p-3 h-full"
        />
        <StatsCard
          title="Cancelled Orders"
          value={String(cancelledOrders)}
          icon={XCircle}
          className="p-3 h-full"
        />
        <StatsCard
          title="Active Listings"
          value={String(activeListings)}
          icon={Package}
          className="p-3 h-full col-span-2 sm:col-span-1"
        />
      </div>

      {/* ── My Listings ────────────────────────────────────────────────────
          Every row renders the photo the supplier uploaded in Add Product
          (the API returns it as `image` = /uploads/products/<file>), so the
          dashboard always shows the real product picture — never a stock
          placeholder. */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">My Listings</h3>
          <Link href="/supplier/my-products" className="text-xs font-bold text-asan-accent dark:text-asan-accent-light hover:underline">
            Manage all →
          </Link>
        </div>

        {products.length === 0 ? (
          <div className="text-center py-10 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800">
            <Boxes className="w-8 h-8 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
            <p className="text-sm text-slate-500">No listings yet — add your first product to see it here.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {products.map((p) => (
              <Link
                key={p.id}
                href="/supplier/my-products"
                className="flex items-center gap-3 p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm hover:shadow-md transition"
              >
                <ProductImage
                  src={p.image}
                  alt={p.name}
                  className="w-16 h-16 rounded-xl object-cover shrink-0"
                  width={64}
                  height={64}
                />
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{p.name}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                    {formatPKR(p.price)} / {p.unit} • {p.stock} in stock
                  </p>
                  <span
                    className={`inline-block mt-1 px-2 py-0.5 rounded-full text-xs font-bold ${
                      p.status === 'Active'
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                        : p.status === 'Low Stock'
                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                          : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                    }`}
                  >
                    {p.status}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">Recent Received Orders</h3>
          <Link href="/supplier/orders" className="text-xs font-bold text-asan-accent dark:text-asan-accent-light hover:underline">
            Manage Orders
          </Link>
        </div>
        {loading && recentOrders.length === 0 && !error && (
          <div className="flex items-center justify-center py-16">
            <Loader />
          </div>
        )}
        {!loading && !error && recentOrders.length === 0 && (
          <div className="text-center py-16 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800">
            <p className="text-sm text-slate-500">
              No received orders yet. Orders placed by shopkeepers will appear here.
            </p>
          </div>
        )}
        {recentOrders.length > 0 && (
          <OrderTable orders={recentOrders} onSelect={(o) => setSelectedOrderId(o.id)} />
        )}
      </div>

      {/* Supplier slide-over for a Recent Received Order (same pattern
          as the shopkeeper dashboard's OrderSlideOver). Built by
          Worker B — this page only renders it with its exact props
          interface; onOrderChanged bumps the live refreshKey. */}
      {selectedOrderId && (
        <SupplierOrderSlideOver
          orderId={selectedOrderId}
          onClose={() => setSelectedOrderId(null)}
          onOrderChanged={() => setRefreshKey((k) => k + 1)}
        />
      )}

    </div>
  );
}
