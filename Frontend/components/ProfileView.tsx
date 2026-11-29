"use client";

// GROUP5-SHOPKEEPER-FIX 2026-11-29 — "Edit in Settings" removed; profile info/stat boxes no longer cut off or overlapped.
// GROUP6-SUPPLIER-FIX 2026-11-29 — Supplier-only compacting (role-scoped): tighter identity/info/stat boxes, 6-col product grid; shopkeeper rendering unchanged.

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ProductCard } from '@/components/ProductCard';
import { StatsCard } from '@/components/StatsCard';
import { Badge } from '@/components/ui/badge';
import { Loader } from '@/components/ui/loader';
import { api } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Order, Product, SupplierRatingSummary, User } from '@/lib/types';
import { formatDate, formatPKR, googleMapsUrl } from '@/lib/utils';
import {
  Building2,
  Clock,
  CreditCard,
  Home,
  Mail,
  MapPin,
  Navigation,
  Package,
  Phone,
  ShieldCheck,
  ShoppingCart,
} from 'lucide-react';

/**
 * Shared business-profile screen for the shopkeeper and supplier portals.
 *
 * Everything on this page comes from the signed-in session
 * (GET /api/auth/me) plus that account's own rows — no mock data. The supplier
 * variant additionally renders the live catalogue owned by the account.
 */

type ProfileUser = User & { createdAt?: string };

interface ProfileViewProps {
  role: 'shopkeeper' | 'supplier';
}

const ROLE_LABEL: Record<ProfileViewProps['role'], string> = {
  shopkeeper: 'Shopkeeper',
  supplier: 'Supplier',
};

export function ProfileView({ role }: ProfileViewProps) {
  const [profile, setProfile] = useState<ProfileUser | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  // Batch 05 — the supplier's live average rating (from delivered orders).
  const [rating, setRating] = useState<SupplierRatingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // 1) Paint the cached session immediately, then refresh it from the server
  //    (GET /api/auth/me) so the page never shows stale profile details.
  useEffect(() => {
    let mounted = true;

    api
      .me()
      .then((res) => {
        if (!mounted) return;
        setProfile(res.user);
        setUserId(res.user.id);
      })
      .catch(() => {
        /* offline or expired token — no cached session to render */
      });

    return () => {
      mounted = false;
    };
  }, []);

  // 2) Live rows for this account. `userId` (not `profile`) is the dependency
  //    so refreshing the profile above cannot trigger a second fetch loop.
  useEffect(() => {
    if (!userId) return;
    let mounted = true;
    setLoading(true);
    setError(null);

    api
      .orders()
      .then((res) => {
        if (mounted) setOrders(res.orders ?? []);
      })
      .catch((err) => {
        if (mounted) {
          setError(err instanceof Error ? err.message : 'Could not load your trade records.');
        }
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    if (role === 'supplier') {
      api
        .products()
        .then((res) => {
          if (mounted) {
            setProducts(
              (res.products ?? []).filter((p) => String(p.supplierId) === String(userId))
            );
          }
        })
        .catch(() => {
          /* catalogue is secondary — never hide the rest of the profile */
        });

      // Batch 05 — average rating from delivered orders (one rating each).
      api
        .ratings
        .supplier(userId)
        .then((res) => {
          if (mounted) setRating(res);
        })
        .catch(() => {
          /* no ratings yet — the profile still renders */
        });
    }

    return () => {
      mounted = false;
    };
  }, [userId, role]);

  if (!profile) {
    return <Loader />;
  }

  const businessName = profile.businessName || profile.name;
  // Clickable map for the trader's own profile — GPS point, or a maps search
  // on the written location when no coordinates were captured.
  const locationMapsUrl = googleMapsUrl(profile);
  const isSupplier = role === 'supplier';
  // Group 6 — supplier-only compacting. Every ternary below leaves the
  // shopkeeper rendering byte-identical to the Group 5 version.
  const pad = isSupplier ? 'p-4 sm:p-5' : 'p-6 sm:p-8';
  const boxPad = isSupplier ? 'p-3' : 'p-4';
  const gridGap = isSupplier ? 'gap-3' : 'gap-4';
  const sectionGap = isSupplier ? 'space-y-4' : 'space-y-8';
  const titleSize = isSupplier ? 'text-xl' : 'text-2xl';
  const avatarSize = isSupplier ? 'w-16 h-16' : 'w-20 h-20';

  const settledOrders = orders.filter((o) => o.status !== 'cancelled');
  const totalSpent = settledOrders.reduce((sum, o) => sum + (o.totalAmount || 0), 0);
  const pendingOrders = orders.filter((o) => o.status === 'pending' || o.status === 'confirmed').length;
  const activeListings = products.filter((p) => p.status === 'Active').length;

  return (
    <div className={`${sectionGap} max-w-5xl`}>
      {/* The profile pages render PortalHeader themselves (same as the other
          portal pages), so this component renders no title block. There is
          no edit button here: editing happens via Settings in the sidebar,
          which already exists. */}

      {error && (
        <div className="rounded-2xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 p-4 text-sm text-red-700 dark:text-red-300">
          ⚠️ {error}
        </div>
      )}
      {/* Identity card */}
      <div className={`${pad} rounded-3xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm`}>
        <div className={`flex flex-col sm:flex-row sm:items-center justify-between ${isSupplier ? 'gap-4' : 'gap-6'}`}>
          <div className={`flex flex-col sm:flex-row items-start sm:items-center ${isSupplier ? 'gap-4' : 'gap-5'} min-w-0`}>
            {profile.avatar ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={profile.avatar}
                alt={businessName}
                className={`${avatarSize} rounded-2xl object-cover border-2 border-asan-accent shrink-0`}
              />
            ) : (
              <div className={`${avatarSize} rounded-2xl bg-asan-accent-light text-asan-accent flex items-center justify-center text-2xl font-extrabold border-2 border-asan-accent shrink-0`}>
                {businessName.charAt(0).toUpperCase()}
              </div>
            )}

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className={`${titleSize} font-bold text-slate-900 dark:text-white truncate`}>
                  {businessName}
                </h2>
                {profile.verified ? (
                  <Badge variant="verified">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    KYC Approved
                  </Badge>
                ) : (
                  <Badge variant="pending">
                    <Clock className="w-3.5 h-3.5" />
                    KYC pending
                  </Badge>
                )}
              </div>

              <p className="text-xs text-slate-500 mt-1">
                Owner: {profile.name}
                {profile.category ? ` • ${profile.category}` : ''}
              </p>

              <div className="flex flex-wrap items-center gap-3 mt-2 text-xs text-slate-600 dark:text-slate-300">
                {profile.city && (
                  <span className="flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                    {profile.city}, Pakistan
                  </span>
                )}
                {profile.houseAddress && (
                  <span className="flex items-start gap-1 min-w-0" title="House address">
                    <Home className="w-3.5 h-3.5 text-slate-400 mt-0.5 shrink-0" />
                    <span className="break-words">{profile.houseAddress}</span>
                  </span>
                )}
                {profile.currentHouseLocation && (
                  <span className="flex items-center gap-1 min-w-0" title="Current house location">
                    <Navigation className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    {locationMapsUrl ? (
                      <a
                        href={locationMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="break-words hover:text-asan-accent hover:underline"
                        title={
                          profile.currentLocation
                            ? `Captured GPS: ${profile.currentLocation.lat}, ${profile.currentLocation.lng}`
                            : undefined
                        }
                      >
                        {profile.currentHouseLocation}
                      </a>
                    ) : (
                      <span className="break-words">{profile.currentHouseLocation}</span>
                    )}
                  </span>
                )}
                {profile.ntn && (
                  <span className="font-mono text-asan-accent font-bold">NTN: {profile.ntn}</span>
                )}
              </div>
            </div>
          </div>

          <div className={`${isSupplier ? 'p-3' : 'p-4'} rounded-2xl bg-asan-accent-light dark:bg-asan-dark/50 border border-asan-border dark:border-asan-mid text-center sm:text-right shrink-0`}>
            <p className={`${isSupplier ? 'text-base' : 'text-lg'} font-extrabold text-asan-dark dark:text-asan-accent-light capitalize`}>
              {ROLE_LABEL[role]}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isSupplier
                ? `${products.length} listing${products.length === 1 ? '' : 's'}`
                : `${orders.length} order${orders.length === 1 ? '' : 's'} placed`}
            </p>
            {/* Batch 05 — supplier rating from delivered orders. */}
            {isSupplier && rating && rating.count > 0 && (
              <p className="text-xs text-amber-600 dark:text-amber-400 font-bold mt-1">
                ★ {rating.average.toFixed(1)} · {rating.count} rating{rating.count === 1 ? '' : 's'}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Contact & account details */}
      <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 ${gridGap}`}>
        <div className={`${boxPad} rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-3 min-w-0`}>
          <Mail className="w-5 h-5 text-asan-accent shrink-0" />
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-900 dark:text-white">Email</p>
            {/* Group 5 fix kept: break-all so a long email never splits
                mid-word ("alamnoushad081@gmai l.com"). */}
            <p className="text-xs text-slate-400 break-all">{profile.email || '—'}</p>
          </div>
        </div>

        <div className={`${boxPad} rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-3 min-w-0`}>
          <Phone className="w-5 h-5 text-asan-accent shrink-0" />
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-900 dark:text-white">Phone</p>
            <p className="text-xs text-slate-400">{profile.phone || '—'}</p>
          </div>
        </div>

        <div className={`${boxPad} rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-3 min-w-0`}>
          <Building2 className="w-5 h-5 text-asan-accent shrink-0" />
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-900 dark:text-white">Account Type</p>
            <p className="text-xs text-slate-400">{ROLE_LABEL[role]}</p>
          </div>
        </div>

        <div className={`${boxPad} rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm flex items-center gap-3 min-w-0`}>
          <ShieldCheck className="w-5 h-5 text-asan-accent shrink-0" />
          <div className="min-w-0">
            <p className="text-xs font-bold text-slate-900 dark:text-white">
              {profile.verified ? 'KYC Approved' : 'KYC Pending'}
            </p>
            <p className="text-xs text-slate-400 leading-snug">
              {profile.createdAt ? `Member since ${formatDate(profile.createdAt)}` : '—'}
            </p>
          </div>
        </div>
      </div>
      {/* Trade summary — derived from the same rows the portal tables render */}
      <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 ${gridGap}`}>
        {isSupplier ? (
          <>
            <StatsCard title="Total Revenue" value={formatPKR(totalSpent)} icon={CreditCard} valueClassName="text-xl sm:text-xl" />
            <StatsCard title="Active Listings" value={String(activeListings)} icon={Package} valueClassName="text-xl sm:text-xl" />
            <StatsCard title="Orders Received" value={String(orders.length)} icon={ShoppingCart} valueClassName="text-xl sm:text-xl" />
            <StatsCard title="Pending Orders" value={String(pendingOrders)} icon={Clock} valueClassName="text-xl sm:text-xl" />
          </>
        ) : (
          <>
            <StatsCard title="Orders Placed" value={String(orders.length)} icon={ShoppingCart} valueClassName="text-xl sm:text-xl" />
            <StatsCard title="Total Spent" value={formatPKR(totalSpent)} icon={CreditCard} valueClassName="text-xl sm:text-xl" />
            <StatsCard title="Pending Orders" value={String(pendingOrders)} icon={Clock} valueClassName="text-xl sm:text-xl" />
            <StatsCard
              title="Delivered"
              value={String(orders.filter((o) => o.status === 'delivered').length)}
              icon={Package}
              valueClassName="text-xl sm:text-xl"
            />
          </>
        )}
      </div>

      {isSupplier && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Active Wholesale Products from this Supplier
            </h3>
            <Link
              href="/supplier/my-products"
              className="text-xs font-bold text-asan-accent dark:text-asan-accent-light hover:underline shrink-0"
            >
              Manage listings →
            </Link>
          </div>

          {loading && products.length === 0 && (
            <div className="flex items-center justify-center py-10">
              <Loader />
            </div>
          )}

          {!loading && products.length === 0 && (
            <div className="text-center py-12 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800">
              <p className="text-sm text-slate-500">
                No listings yet. Add your first bulk lot to appear in the marketplace.
              </p>
            </div>
          )}

          {/* Group 6 Rev. 1 point 8 (Ustad: "product card") — 6 product
              cards per row on desktop, 3 on tablet, 2 on phone. This
              grid only renders for suppliers, so the shopkeeper profile
              is untouched. ProductCard itself is shared (marketplace)
              and unchanged; the density comes from the grid. */}
          {products.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {products.map((p) => (
                <ProductCard key={p.id} product={p} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
