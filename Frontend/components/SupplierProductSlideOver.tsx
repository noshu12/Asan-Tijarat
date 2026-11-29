// GROUP6-SUPPLIER-FIX 2026-11-29
"use client";

import React, { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import type { Product } from '@/lib/types';
import { formatPKR } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Loader } from '@/components/ui/loader';
import { ProductImage } from '@/components/ProductImage';
import { idFromEventLink, PRODUCT_UPDATE_EVENT_TYPES, useRealtime, useRealtimeEvent } from '@/hooks/useRealtime';
import { X, Edit, Trash2 } from 'lucide-react';

/**
 * Supplier product slide-over — product detail ONLY, mirroring
 * AdminProductSlideOver (same shell: 60vw / max 880px desktop, 92vw
 * mobile, 0.55s glide, backdrop / Escape / X close). Plus the
 * supplier's own Edit / Delete actions inside.
 *
 * - Edit opens the EXISTING edit flow: the Edit Product Lot modal on
 *   the My Products page. Props are exactly { product, onClose,
 *   onProductChanged } (same as the admin slide-over), so there is no
 *   onEdit callback — Edit dispatches a 'supplier-product-edit'
 *   CustomEvent with the product id, which the My Products page
 *   listens for and answers by opening its edit modal.
 * - Delete uses the existing api.deleteProduct with an inline confirm
 *   step, then calls onProductChanged so the list refreshes.
 * - The list projection may strip fields (the table shows total sales
 *   from an ordersCount the backend does not even store — see below),
 *   so the full product is loaded here via the existing
 *   api.product(id), exactly like the admin slide-over.
 */

const STATUS_BADGE_VARIANT: Record<Product['status'], 'active' | 'warning' | 'error'> = {
  Active: 'active',
  'Low Stock': 'warning',
  'Out of Stock': 'error',
};

/** Same pack-noun parsing as the My Products table (ProductCard parity). */
function parsePack(unit: string): { pack: string; weight: string | null } {
  const text = (unit || '').trim();
  const weightMatch = text.match(/(\d+(?:\.\d+)?)\s*(kg|g|litre|litres|l|ml)\b/i);
  const weight = weightMatch
    ? `${weightMatch[1]} ${weightMatch[2].toLowerCase().startsWith('lit') ? 'litre' : weightMatch[2].toLowerCase()}`
    : null;
  const nounMatch = text.match(/\b(bag|carton|tin|box|drum|pack|packet|sack|crate|bottle|jar|can|dozen)\b/i);
  if (nounMatch) return { pack: nounMatch[1].toLowerCase(), weight };
  if (weight) return { pack: 'bag', weight };
  return { pack: text || 'unit', weight: null };
}

export function SupplierProductSlideOver({ product, onClose, onProductChanged }: {
  product: Product | null;
  onClose: () => void;
  onProductChanged?: () => void;
}) {
  const [fullProduct, setFullProduct] = useState<Product | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Slide-over open/close animation. visible follows the product id,
  // NOT the mount.
  // SLIDEOVER-REOPEN-FIX 2026-11-29 — copied from AdminProductSlideOver:
  // visible used to be set true only by a mount-only effect ([]). The
  // parent keeps this component mounted and only swaps product, so after
  // the first close visible stayed false forever and the next product
  // rendered off-screen (translate-x-full) — open A, close, open B never
  // showed. Now every new product id cancels a pending close timer (a
  // click during the 550ms close animation wins) and glides in after one
  // frame. Close still glides out, then the parent clears the product
  // after 550ms.
  const [visible, setVisible] = useState(false);
  const closeTimerRef = useRef<number | null>(null);
  const showTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!product) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    const t = window.setTimeout(() => setVisible(true), 20);
    showTimerRef.current = t;
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product?.id]);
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
  // events can no longer resolve out of order and let a stale product win.
  const loadSeqRef = useRef(0);
  const load = async (notifyParent = false) => {
    if (!product) return;
    const requestId = ++loadSeqRef.current;
    setError(null);
    try {
      const data = await api.product(product.id);
      if (requestId !== loadSeqRef.current) return;
      setFullProduct(data.product);
      if (notifyParent) onProductChanged?.();
    } catch (err) {
      if (requestId !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to load product.');
    } finally {
      if (requestId === loadSeqRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    setLoading(true);
    setFullProduct(null);
    setError(null);
    setConfirmingDelete(false);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product?.id]);

  // Batch 24 — live product events for THIS product refetch the
  // slide-over (stock / status / price change while it is open); a
  // reconnect / tab-visible sync does too. Other products' events are
  // ignored.
  useRealtimeEvent(
    PRODUCT_UPDATE_EVENT_TYPES,
    (event) => {
      if (!product) return;
      const productId = idFromEventLink(event.link, 'product');
      if (productId && productId !== product.id) return;
      void load(true);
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

  if (!product) return null;

  const shellBackdrop = `fixed inset-0 z-[60] bg-black/40 transition-opacity duration-[450ms] motion-reduce:transition-none ${visible ? 'opacity-100' : 'opacity-0'}`;
  const shellAside = `fixed inset-y-0 right-0 z-[70] w-[92vw] sm:w-[60vw] sm:max-w-[880px] bg-white dark:bg-slate-900 shadow-2xl flex flex-col transition-transform duration-[550ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${visible ? 'translate-x-0' : 'translate-x-full'}`;

  const handleEdit = () => {
    // No onEdit prop exists (props mirror the admin slide-over exactly),
    // so Edit is delivered as a CustomEvent the My Products page listens
    // for — it opens the same Edit Product Lot modal the table's Edit
    // button opens. Close first so the slide-over glides out.
    window.dispatchEvent(new CustomEvent<string>('supplier-product-edit', { detail: product.id }));
    close();
  };

  const handleDelete = async () => {
    if (!fullProduct || isDeleting) return;
    setIsDeleting(true);
    setError(null);
    try {
      await api.deleteProduct(fullProduct.id);
      onProductChanged?.();
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete product.');
    } finally {
      setIsDeleting(false);
      setConfirmingDelete(false);
    }
  };

  if (loading) {
    return (
      <>
        <div className={shellBackdrop} aria-hidden="true" />
        <aside role="dialog" aria-label="Product details" className={shellAside}>
          <div className="flex items-center justify-center py-20">
            <Loader />
          </div>
        </aside>
      </>
    );
  }

  if (!fullProduct) {
    return (
      <>
        <div className={shellBackdrop} onClick={close} aria-hidden="true" />
        <aside role="dialog" aria-label="Product details" className={shellAside}>
          <div className="flex items-start justify-between gap-3 p-4 border-b border-slate-200 dark:border-slate-800">
            <p className="text-sm font-bold text-slate-900 dark:text-white">Product not found</p>
            <button type="button" onClick={close} aria-label="Close" className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="p-4 space-y-3">
            <p className="text-sm text-slate-500">{error || 'Product not found.'}</p>
            <button
              type="button"
              onClick={() => { setLoading(true); setError(null); void load(); }}
              className="text-xs font-bold text-asan-accent dark:text-asan-accent-light hover:underline"
            >
              Retry
            </button>
          </div>
        </aside>
      </>
    );
  }

  const p = fullProduct;
  const { pack } = parsePack(p.unit);
  const description = p.description?.trim() ? p.description : '—';
  // Total sales: the table reads ordersCount ?? 0. The backend Product
  // model stores no ordersCount, so this is 0 until the backend reports
  // one — same value as the table row, never invented here.
  const totalSales = (p as unknown as { ordersCount?: number }).ordersCount ?? 0;

  return (
    <>
      <div
        className={shellBackdrop}
        onClick={close}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-label={`Product ${p.name}`}
        className={shellAside}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 p-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900 dark:text-white break-words">{p.name}</h2>
              <Badge variant={STATUS_BADGE_VARIANT[p.status]}>{p.status}</Badge>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {p.category}{p.supplierCity ? ` • ${p.supplierCity}` : ''}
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

          {/* Photo — cover + additional images (same as the photo Modal) */}
          <div className="space-y-3">
            <ProductImage
              src={p.image}
              alt={`${p.name} — product photo`}
              className="w-full max-h-[40vh] object-contain rounded-xl bg-slate-100 dark:bg-slate-800"
              natural
            />
            {(p.additionalImages?.length || 0) > 0 && (
              <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                {(p.additionalImages || []).map((url, index) => (
                  <ProductImage
                    key={url}
                    src={url}
                    alt={`${p.name} — photo ${index + 2}`}
                    className="w-full h-20 rounded-lg object-cover border border-slate-200 dark:border-slate-800"
                    fill
                    sizes="(max-width: 640px) 33vw, 25vw"
                  />
                ))}
              </div>
            )}
          </div>

          {/* Details */}
          <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
            {([
              ['Price', `${formatPKR(p.price)} / ${pack}`],
              ['Available Stock', `${p.stock} ${pack}`],
              ['Pack (MOQ)', `${p.moq} ${pack}`],
              ['Status', p.status],
              ['Category', p.category],
              ['Total Sales', `${totalSales}`],
            ] as const).map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs font-bold uppercase tracking-wider text-slate-400">{label}</dt>
                <dd className="text-xs font-semibold text-slate-700 dark:text-slate-200 break-words">{value}</dd>
              </div>
            ))}
          </dl>

          {/* Description — full text; the list projection strips it,
              which is why this slide-over loads the full product. */}
          <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm space-y-2">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Description</h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 break-words whitespace-pre-wrap">{description}</p>
          </div>
        </div>

        {/* Edit / Delete — same actions as the table row buttons */}
        <div className="flex items-center justify-end gap-2 p-4 border-t border-slate-200 dark:border-slate-800 shrink-0">
          {confirmingDelete ? (
            <>
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 mr-auto">Delete this listing? This cannot be undone.</span>
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                disabled={isDeleting}
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDelete}
                disabled={isDeleting}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition disabled:opacity-50"
              >
                <Trash2 className="w-4 h-4" />
                {isDeleting ? 'Deleting…' : 'Confirm Delete'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleEdit}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-asan-accent hover:bg-asan-accent-hover text-white text-xs font-bold transition"
              >
                <Edit className="w-4 h-4" />
                Edit Product
              </button>
              <button
                type="button"
                onClick={() => setConfirmingDelete(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-red-200 dark:border-red-900 text-red-600 dark:text-red-400 text-xs font-bold hover:bg-red-50 dark:hover:bg-red-950/50 transition"
              >
                <Trash2 className="w-4 h-4" />
                Delete
              </button>
            </>
          )}
        </div>
      </aside>
    </>
  );
}
