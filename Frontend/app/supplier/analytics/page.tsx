"use client";

// GROUP6-SUPPLIER-FIX 2026-11-29
import React, { useState, useEffect } from 'react';
import { StatsCard } from '@/components/StatsCard';
import { PortalHeader } from '@/components/PortalHeader';
import { ShoppingCart, Clock, TrendingUp, Package, PackageCheck, XCircle } from 'lucide-react';
import { cn, capitalize, formatPKR } from '@/lib/utils';
import { api, SupplierAnalytics, SupplierRevenuePoint } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Loader } from '@/components/ui/loader';

const STATUS_ORDER = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'];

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

export default function SupplierAnalyticsPage() {
  const { user, loading: authLoading } = useAuth();
  const [data, setData] = useState<SupplierAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Revenue chart — daily revenue from /api/analytics/supplier/revenue.
  // Fetches on mount and whenever the 7d / 14d / 30d toggle changes.
  // A failed fetch never clears the hero total; it only shows a quiet
  // note under the chart area. Default 14 keeps the old page's
  // "Last 14 Days" view.
  const [revRange, setRevRange] = useState<7 | 14 | 30>(14);
  const [revPoints, setRevPoints] = useState<RevenuePoint[] | null>(null);
  const [revPrevTotal, setRevPrevTotal] = useState<number | null>(null);
  const [revLoading, setRevLoading] = useState(false);
  const [revError, setRevError] = useState(false);
  // Active Listings (bottom row) — the supplier analytics response has
  // no listings count, so the count comes from the same own-listings
  // fetch the dashboard uses (backend filters by supplierId). Failure
  // leaves it at 0; it never blocks the analytics below.
  const [activeListings, setActiveListings] = useState(0);

  useEffect(() => {
    if (authLoading) return;
    let mounted = true;
    if (!user) {
      if (mounted) setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api.supplierAnalytics()
      .then((res) => { if (mounted) setData(res); })
      .catch((err) => { if (mounted) setError(err instanceof Error ? err.message : 'Failed to load analytics'); })
      .finally(() => { if (mounted) setLoading(false); });
    api.products({ supplierId: user.id, limit: 100 })
      .then((productsRes) => {
        if (!mounted) return;
        setActiveListings((productsRes.products ?? []).filter((p) => p.status === 'Active').length);
      })
      .catch(() => { /* listings count is secondary — analytics still show */ });
    return () => { mounted = false; };
  }, [user, authLoading, refreshKey]);

  // Revenue chart fetch (see state above). Not wired into any live
  // refetch path on purpose — the live handler would capture a stale
  // range value; mount + toggle refetch is enough (same call as the
  // admin Trade Volume chart).
  useEffect(() => {
    if (authLoading || !user || user.role !== 'supplier') return;
    let mounted = true;
    setRevLoading(true);
    setRevError(false);
    api.supplier.revenue(revRange)
      .then((res) => {
        if (!mounted) return;
        setRevPoints(res.points ?? []);
        setRevPrevTotal(typeof res.prevTotal === 'number' ? res.prevTotal : null);
      })
      .catch(() => { if (mounted) setRevError(true); })
      .finally(() => { if (mounted) setRevLoading(false); });
    return () => { mounted = false; };
  }, [authLoading, user, revRange]);

  const pendingCount = (data?.ordersByStatus.pending ?? 0) + (data?.ordersByStatus.confirmed ?? 0);

  // Vs-previous-period change for the Total Revenue hero card: the
  // current period total comes from the chart points, prevTotal from
  // the endpoint. prevTotal 0 → "No previous data", never Infinity/NaN.
  // Recomputed per range — never a constant.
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
    ? `vs previous ${revRange} days`
    : '';

  return (
    <div className="space-y-4">
      {/* Bell fix — heading block replaced by the header (same title).
          Header search is hidden on this page (Revision 1: bell on the
          right, no search bar) — the bell stays. */}
      <PortalHeader title="Analytics" subtitle="Supplier Portal" hideSearch />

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

      {loading ? (
        <div className="flex items-center justify-center py-20">
          <Loader />
        </div>
      ) : !data || data.totalOrders === 0 ? (
        <div className="p-6 rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm text-center">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">
            No analytics yet
          </h3>
          <p className="text-xs text-slate-500 mt-2">
            No orders or sales data to show yet. Once real orders are placed, your analytics will appear here automatically.
          </p>
        </div>
      ) : (
        <>
          {/* Total Revenue hero (2 cols) + side stats (1 col) — admin
              dashboard layout, supplier data only. The hero total is
              the all-time backend figure; the full graph inside it is
              the selected range from the revenue endpoint. The old
              4 KPI cards are these same backend values, rearranged —
              no stat was lost. */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <StatsCard
              title="Total Revenue"
              value={formatPKR(data.revenueTotal)}
              valueClassName="whitespace-nowrap"
              change={revChange}
              changeSuffix={revSuffix}
              isPositive={revPositive}
              size="lg"
              className="lg:col-span-2 p-3 lg:flex lg:flex-col"
            >
              <div className="mt-2 flex flex-1 flex-col min-h-0">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">Revenue — Last {revRange} Days</p>
                  <div className="flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden shrink-0" role="group" aria-label="Chart range">
                    {([7, 14, 30] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRevRange(r)}
                        aria-pressed={revRange === r}
                        className={cn(
                          'px-2.5 py-1 text-xs font-bold transition',
                          revRange === r
                            ? 'bg-asan-accent text-white'
                            : 'bg-white dark:bg-slate-900 text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                        )}
                      >
                        {r}d
                      </button>
                    ))}
                  </div>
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
                value={String(data.totalOrders)}
                icon={ShoppingCart}
                className="p-3"
              />
              <StatsCard
                title="Pending / Confirmed"
                value={String(pendingCount)}
                icon={Clock}
                className="p-3"
              />
              <StatsCard
                title="Delivered Orders"
                value={String(data.ordersByStatus.delivered ?? 0)}
                icon={PackageCheck}
                className="p-3 col-span-2 sm:col-span-1"
              />
            </div>
          </div>

          {/* Bottom row — 3 equal-height cards, backend values only
              (Active Listings counted from the own-listings fetch, same
              as the dashboard). */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <StatsCard
              title="Delivered Revenue"
              value={formatPKR(data.revenueDelivered)}
              valueClassName="text-xl sm:text-xl whitespace-nowrap"
              icon={TrendingUp}
              className="p-3 h-full"
            />
            <StatsCard
              title="Cancelled Orders"
              value={String(data.ordersByStatus.cancelled ?? 0)}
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

          {/* Orders by status */}
          <div className="space-y-3">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Orders by Status</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {STATUS_ORDER.map((s) => (
                <div
                  key={s}
                  className="p-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-center"
                >
                  <p className="text-xl font-bold text-slate-900 dark:text-white whitespace-nowrap">
                    {data.ordersByStatus[s] ?? 0}
                  </p>
                  <p className="text-[11px] text-slate-500 mt-1 whitespace-nowrap">{capitalize(s)}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Top products */}
          <div className="space-y-3">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Top Products by Revenue</h3>
            {data.topProducts.length === 0 ? (
              <p className="text-xs text-slate-500">No completed sales yet.</p>
            ) : (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="min-w-[480px] w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wide text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <th className="px-4 py-3 font-bold">Product</th>
                      <th className="px-4 py-3 font-bold text-right">Qty Sold</th>
                      <th className="px-4 py-3 font-bold text-right">Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topProducts.map((p) => (
                      <tr key={p.productId} className="border-b border-slate-100 dark:border-slate-800/60 last:border-0">
                        <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                          <Package className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="truncate">{p.productName}</span>
                        </td>
                        <td className="px-4 py-3 text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">{p.quantity}</td>
                        <td className="px-4 py-3 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap">{formatPKR(p.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
