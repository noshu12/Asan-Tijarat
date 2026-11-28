"use client";

// GROUP5-SHOPKEEPER-FIX 2026-11-29
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { StatsCard } from '@/components/StatsCard';
import { PortalHeader } from '@/components/PortalHeader';
import { ShoppingCart, Clock, TrendingUp, Store, PackageCheck, XCircle } from 'lucide-react';
import { cn, capitalize, formatPKR } from '@/lib/utils';
import { api, ShopkeeperAnalytics, ShopkeeperSpendingPoint } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Loader } from '@/components/ui/loader';
import { getCart, CART_UPDATED_EVENT, CartEntry } from '@/lib/cart';

const STATUS_ORDER = ['pending', 'confirmed', 'processing', 'shipped', 'delivered', 'cancelled'];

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

export default function ShopkeeperAnalyticsPage() {
  const { user, loading: authLoading } = useAuth();
  const [data, setData] = useState<ShopkeeperAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Spending chart — daily spend from /api/analytics/shopkeeper/spending.
  // Fetches on mount and whenever the 7d / 14d / 30d toggle changes.
  // A failed fetch never clears the hero total; it only shows a quiet
  // note under the chart area. Default 14 keeps the old page's
  // "Last 14 Days" view.
  const [spendRange, setSpendRange] = useState<7 | 14 | 30>(14);
  const [spendPoints, setSpendPoints] = useState<SpendingPoint[] | null>(null);
  const [spendPrevTotal, setSpendPrevTotal] = useState<number | null>(null);
  const [spendLoading, setSpendLoading] = useState(false);
  const [spendError, setSpendError] = useState(false);
  // In Cart — count + total from the local cart store (lib/cart.ts),
  // kept live via the same CART_UPDATED_EVENT the navbar badge uses.
  const [cartItems, setCartItems] = useState<CartEntry[]>(() => getCart());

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
    if (authLoading) return;
    let mounted = true;
    if (!user) {
      if (mounted) setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    api.shopkeeperAnalytics()
      .then((res) => { if (mounted) setData(res); })
      .catch((err) => { if (mounted) setError(err instanceof Error ? err.message : 'Failed to load analytics'); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [user, authLoading, refreshKey]);

  // Spending chart fetch (see state above). Not wired into any live
  // refetch path on purpose — the live handler would capture a stale
  // range value; mount + toggle refetch is enough (same call as the
  // admin Trade Volume chart).
  useEffect(() => {
    if (authLoading || !user || user.role !== 'shopkeeper') return;
    let mounted = true;
    setSpendLoading(true);
    setSpendError(false);
    api.shopkeeper.spending(spendRange)
      .then((res) => {
        if (!mounted) return;
        setSpendPoints(res.points ?? []);
        setSpendPrevTotal(typeof res.prevTotal === 'number' ? res.prevTotal : null);
      })
      .catch(() => { if (mounted) setSpendError(true); })
      .finally(() => { if (mounted) setSpendLoading(false); });
    return () => { mounted = false; };
  }, [authLoading, user, spendRange]);

  const pendingCount = (data?.ordersByStatus.pending ?? 0) + (data?.ordersByStatus.confirmed ?? 0);

  // Vs-previous-period change for the Total Spent hero card: the
  // current period total comes from the chart points, prevTotal from
  // the endpoint. prevTotal 0 → "No previous data", never Infinity/NaN.
  // Recomputed per range — never a constant.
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
    ? `vs previous ${spendRange} days`
    : '';

  // In Cart — from the local cart store only (same subtotal definition
  // as the cart page: unit price × quantity).
  const cartCount = cartItems.reduce((sum, entry) => sum + entry.quantity, 0);
  const cartTotal = cartItems.reduce((sum, entry) => sum + entry.product.price * entry.quantity, 0);

  return (
    <div className="space-y-4">
      {/* Bell fix — heading block replaced by the header (same title). */}
      <PortalHeader title="Analytics" subtitle="Shopkeeper Portal" />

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
            No orders or spending data to show yet. Once real orders are placed, your analytics will appear here automatically.
          </p>
        </div>
      ) : (
        <>
          {/* Total Spent hero (2 cols) + side stats (1 col) — admin
              dashboard layout, shopkeeper data only. The hero total is
              the all-time backend figure; the full graph inside it is
              the selected range from the spending endpoint. The old
              4 KPI cards are these same backend values, rearranged —
              no stat was lost. */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            <StatsCard
              title="Total Spent"
              value={formatPKR(data.spentTotal)}
              change={spendChange}
              changeSuffix={spendSuffix}
              isPositive={spendPositive}
              size="lg"
              className="lg:col-span-2 p-3 lg:flex lg:flex-col"
            >
              <div className="mt-2 flex flex-1 flex-col min-h-0">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">Spending — Last {spendRange} Days</p>
                  <div className="flex rounded-lg border border-slate-200 dark:border-slate-700 overflow-hidden shrink-0" role="group" aria-label="Chart range">
                    {([7, 14, 30] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setSpendRange(r)}
                        aria-pressed={spendRange === r}
                        className={spendRange === r
                          ? 'px-2.5 py-1 text-xs font-bold bg-asan-accent text-white transition'
                          : 'px-2.5 py-1 text-xs font-bold bg-white dark:bg-slate-900 text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200 transition'}
                      >
                        {r}d
                      </button>
                    ))}
                  </div>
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
              (In Cart from the cart store). */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <StatsCard
              title="Delivered Spend"
              value={formatPKR(data.spentDelivered)}
              icon={TrendingUp}
              className="p-3 h-full"
            />
            <StatsCard
              title="Cancelled Orders"
              value={String(data.ordersByStatus.cancelled ?? 0)}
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

          {/* Top suppliers */}
          <div className="space-y-3">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Top Suppliers by Spend</h3>
            {data.topSuppliers.length === 0 ? (
              <p className="text-xs text-slate-500">No completed orders yet.</p>
            ) : (
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto">
                <table className="min-w-[480px] w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wide text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <th className="px-4 py-3 font-bold">Supplier</th>
                      <th className="px-4 py-3 font-bold text-right">Orders</th>
                      <th className="px-4 py-3 font-bold text-right">Spent</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.topSuppliers.map((s) => (
                      <tr key={s.supplierId} className="border-b border-slate-100 dark:border-slate-800/60 last:border-0">
                        <td className="px-4 py-3 font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                          <Store className="w-4 h-4 text-slate-400 shrink-0" />
                          <span className="truncate">{s.supplierName}</span>
                        </td>
                        <td className="px-4 py-3 text-right text-slate-600 dark:text-slate-300 whitespace-nowrap">{s.orders}</td>
                        <td className="px-4 py-3 text-right font-bold text-slate-900 dark:text-white whitespace-nowrap">{formatPKR(s.spent)}</td>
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
