"use client";
// GROUP6-SUPPLIER-FIX 2026-11-29

import React, { useEffect, useRef, useState, useCallback } from 'react';
import Link from 'next/link';
import { formatPKR } from '@/lib/utils';
import { api } from '@/lib/api';
import { useAuth } from '@/context/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ProductImage } from '@/components/ProductImage';
import { PortalHeader } from '@/components/PortalHeader';
import { SupplierProductSlideOver } from '@/components/SupplierProductSlideOver';
import { Loader } from '@/components/ui/loader';
import { Product } from '@/lib/types';
import { PlusCircle, Edit, Trash2, Search, Save } from 'lucide-react';
import { idFromEventLink, useLiveRefreshKey, useRealtimeEvent } from '@/hooks/useRealtime';

interface EditProductFormState {
  name: string;
  price: string;
  stock: string;
  moq: string;
  status: Product['status'];
}

const EMPTY_EDIT_FORM: EditProductFormState = {
  name: '',
  price: '',
  stock: '',
  moq: '',
  status: 'Active',
};

/**
 * Turns the product's free-text unit into the buyer-friendly pack noun.
 * Copied from ProductCard so this table always matches the marketplace:
 * - Weight = the first number + kg/g/litre found in the unit, if any.
 * - Pack noun = a pack word found in the unit (bag/carton/tin/box/drum/
 *   pack/sack/bottle/jar/can/dozen), else "bag" when a weight exists, else
 *   the unit itself.
 * - Nothing is invented: no weight shown unless one was parsed.
 */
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

export default function SupplierMyProductsPage() {
  const { user, loading: authLoading } = useAuth();
  const myId = user?.id;
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleteModalId, setDeleteModalId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  // Slide-over: the selected row opens SupplierProductSlideOver (row tap).
  // Null = closed. Same parent wiring as the admin products page.
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<EditProductFormState>(EMPTY_EDIT_FORM);
  const [editErrors, setEditErrors] = useState<Partial<Record<keyof EditProductFormState, string>>>({});
  const [isSaving, setIsSaving] = useState(false);
  // Batch 13 — before Batch 24 no product event type existed in the
  // agreed SSE list, so this page only refetched on a reconnect /
  // tab-visible sync (bump below); the fetch effect refetches silently
  // on a bump, so an open edit modal and the search text never reset.
  // Batch 24 keeps that sync AND adds the live product_approved /
  // product_rejected listeners below.
  const [refreshKey, setRefreshKey] = useState(0);
  const prevRefreshKeyRef = useRef(refreshKey);
  useLiveRefreshKey([], () => setRefreshKey((k) => k + 1));
  const productsRef = useRef<Product[]>([]);
  productsRef.current = products;

  // Batch 24 — product_approved / product_rejected (Batch 23 types).
  // NOTE: no backend emits these yet — there is no approve/reject
  // endpoint and Product.status is only Active / Low Stock / Out of
  // Stock, so NO status value is invented here. When the flow is
  // built and an event fires, the row is refreshed from a GET of that
  // one product and replaced in place (whatever status the backend
  // then reports); the open edit modal and search text never reset.
  // A failed single fetch is live-only noise — the row stays as-is.
  useRealtimeEvent(['product_approved', 'product_rejected'], (event) => {
    const productId = idFromEventLink(event.link, 'product');
    if (!productId) return;
    if (!productsRef.current.some((p) => p.id === productId)) return;
    void api.product(productId).then((data) => {
      const p = data.product;
      if (!p) return;
      setProducts((prev) => prev.map((x) => (x.id === p.id ? p : x)));
    }).catch(() => {});
  });

  useEffect(() => {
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
    // Batch 04 — own listings only, via the backend supplierId filter
    // (incl. Out of Stock), so the list is never cut off by the catalogue
    // page size.
    api.products({ supplierId: user.id, limit: 100 })
      .then((res) => {
        if (mounted) {
          const myProducts = res.products.filter((p: Product) => String(p.supplierId) === String(user.id));
          setProducts(myProducts);
        }
      })
      .catch((err) => {
        if (mounted) setError(err instanceof Error ? err.message : 'Failed to load products');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => { mounted = false; };
  }, [authLoading, user, refreshKey]);

  useEffect(() => {
    if (!editingId) return;
    if (!products.some((product) => product.id === editingId)) {
      setEditingId(null);
    }
  }, [editingId, products]);

  const openEditModal = useCallback((product: Product) => {
    setEditingId(product.id);
    setEditForm({
      name: product.name,
      price: String(product.price),
      stock: String(product.stock),
      moq: String(product.moq),
      status: product.status,
    });
    setEditErrors({});
  }, []);

  // GROUP6 — the slide-over's props are exactly { product, onClose,
  // onProductChanged } (mirroring AdminProductSlideOver), so it has no
  // onEdit callback. Its Edit button instead dispatches a
  // 'supplier-product-edit' CustomEvent with the product id, and this
  // page opens the SAME existing Edit Product Lot modal. The 600ms
  // delay lets the slide-over glide out first (550ms) so the modal
  // never overlaps it.
  useEffect(() => {
    const onEditRequest = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const target = productsRef.current.find((p) => p.id === id);
      if (!target) return;
      window.setTimeout(() => openEditModal(target), 600);
    };
    window.addEventListener('supplier-product-edit', onEditRequest);
    return () => window.removeEventListener('supplier-product-edit', onEditRequest);
  }, [openEditModal]);

  const handleEditSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingId || isSaving || !user) return;
    const name = editForm.name.trim();
    const price = Number(editForm.price);
    const stock = Number(editForm.stock);
    const moq = Number(editForm.moq);
    const errors: Partial<Record<keyof EditProductFormState, string>> = {};
    if (!name) errors.name = 'Product name is required';
    else if (name.length < 3) errors.name = 'Name must be at least 3 characters';
    if (!Number.isFinite(price) || price <= 0) errors.price = 'Enter a valid unit price';
    if (!Number.isFinite(stock) || stock < 0) errors.stock = 'Stock must be zero or more';
    if (!Number.isFinite(moq) || moq <= 0) errors.moq = 'MOQ must be at least 1';
    else if (stock > 0 && moq > stock) errors.moq = 'MOQ cannot exceed available stock';
    if (Object.keys(errors).length > 0) {
      setEditErrors(errors);
      return;
    }
    setIsSaving(true);
    try {
      await api.updateProduct(editingId, {
        name,
        price,
        stock,
        moq,
        status: editForm.status,
      });
      const updated = await api.products({ supplierId: user.id, limit: 100 });
      setProducts(updated.products.filter((p: Product) => String(p.supplierId) === String(user.id)));
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save product');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteModalId) return;
    try {
      await api.deleteProduct(deleteModalId);
      setProducts((prev) => prev.filter((p) => p.id !== deleteModalId));
      setDeleteModalId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete product');
    }
  };

  // Name-only search: filters by product name only (not category or
  // status) — the page keeps its own search; the header search is
  // hidden via hideSearch on PortalHeader below.
  const filtered = products.filter((product) =>
    product.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  if (authLoading || !user) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader />
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Bell fix — heading block replaced by the header (same title);
          the Add New Product button stays, in its own row below. */}
      <PortalHeader title="My Product Listings" subtitle="Supplier Portal" hideSearch />

      <div className="flex justify-end">
        <Link
          href="/supplier/add-product"
          className="inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-asan-accent hover:bg-asan-accent-hover text-white text-xs font-bold shadow-md shadow-asan-accent-hover/20 transition self-start sm:self-auto"
        >
          <PlusCircle className="w-4 h-4" />
          <span>Add New Product</span>
        </Link>
      </div>
      <div className="relative max-w-md">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          placeholder="Filter by product name..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 bg-white text-xs dark:bg-slate-900 dark:border-slate-800 dark:text-white focus:outline-none focus:border-asan-accent"
        />
      </div>
      {error && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-2.5 text-xs text-red-700">
          ⚠️ {error}
        </div>
      )}
      <div className="overflow-x-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
        <table className="min-w-[720px] w-full text-left text-xs">
          <thead className="bg-slate-50 dark:bg-slate-800/60 text-[11px] font-semibold uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th className="px-3 py-2.5">Product Lot</th>
              <th className="px-3 py-2.5">Price / Unit</th>
              <th className="px-3 py-2.5">MOQ</th>
              <th className="px-3 py-2.5">Available Stock</th>
              <th className="px-3 py-2.5">Status</th>
              <th className="px-3 py-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {filtered.map((prod) => {
              const { pack } = parsePack(prod.unit);
              return (
              <tr key={prod.id} onClick={() => setSelectedProduct(prod)} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition cursor-pointer">
                <td className="px-3 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <ProductImage src={prod.image} alt={prod.name} className="w-10 h-10 rounded-xl object-cover" width={40} height={40} />
                    <div>
                      <p className="font-bold text-xs text-slate-900 dark:text-white">{prod.name}</p>
                      <p className="text-[11px] text-slate-400">{prod.category} • {((prod as unknown as { ordersCount?: number }).ordersCount ?? 0)} total sales</p>
                    </div>
                  </div>
                </td>
                <td className="px-3 py-2.5 font-bold text-slate-900 dark:text-white">
                  {formatPKR(prod.price)} / {pack}
                </td>
                <td className="px-3 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {prod.moq} {pack}
                </td>
                <td className="px-3 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {prod.stock} {pack}
                </td>
                <td className="px-3 py-2.5">
                  <Badge variant={prod.status === 'Active' ? 'active' : 'warning'}>
                    {prod.status}
                  </Badge>
                </td>
                <td className="px-3 py-2.5 text-right">
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      onClick={(e) => { e.stopPropagation(); openEditModal(prod); }}
                      className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-asan-accent hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                      title="Edit Product"
                    >
                      <Edit className="w-4 h-4" />
                    </button>
                    <button
                      onClick={(e) => { e.stopPropagation(); setDeleteModalId(prod.id); }}
                      className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-950/50 transition"
                      title="Delete Product"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </td>
              </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-xs text-slate-400">
                  No products yet. Add your first product to start selling.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <Modal
        isOpen={!!deleteModalId}
        onClose={() => setDeleteModalId(null)}
        title="Delete Product Listing?"
        description="Are you sure you want to remove this product from the marketplace? This action cannot be undone."
      >
        <div className="flex justify-end gap-2 mt-4">
          <Button variant="outline" onClick={() => setDeleteModalId(null)}>Cancel</Button>
          <Button variant="danger" onClick={() => handleDelete()}>Delete Listing</Button>
        </div>
      </Modal>
      <Modal
        isOpen={!!editingId}
        onClose={() => setEditingId(null)}
        title="Edit Product Lot"
        description="Update trade terms for this listing. Buyers always see your latest prices."
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleEditSubmit} className="space-y-4 pt-1" noValidate>
          <Input
            label="Product Name"
            value={editForm.name}
            error={editErrors.name}
            onChange={(e) => setEditForm((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="e.g. Premium Basmati Rice — 10kg Bag"
            required
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input
              label="Price (PKR)"
              type="number"
              min={1}
              step={0.01}
              inputMode="decimal"
              value={editForm.price}
              error={editErrors.price}
              onChange={(e) => setEditForm((prev) => ({ ...prev, price: e.target.value }))}
              placeholder="450"
              required
            />
            <Input
              label={`Stock Quantity (${filtered.find((p) => p.id === editingId)?.unit ?? 'units'})`}
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={editForm.stock}
              error={editErrors.stock}
              onChange={(e) =>
                setEditForm((prev) => ({
                  ...prev,
                  stock: e.target.value,
                  status: Number(e.target.value) > 0 ? 'Active' : 'Out of Stock',
                }))
              }
              placeholder="1200"
              required
            />
          </div>
          <Input
            label="Minimum Order Quantity (MOQ)"
            type="number"
            min={1}
            step={1}
            inputMode="numeric"
            value={editForm.moq}
            error={editErrors.moq}
            onChange={(e) => setEditForm((prev) => ({ ...prev, moq: e.target.value }))}
            placeholder="50"
            helperText="Smallest bulk quantity a shopkeeper can order at once."
            required
          />
          <div className="space-y-1.5 w-full">
            <label
              htmlFor="edit-product-status"
              className="block text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-slate-300"
            >
              Status
            </label>
            <select
              id="edit-product-status"
              value={editForm.status}
              onChange={(e) => setEditForm((prev) => ({ ...prev, status: e.target.value as Product['status'] }))}
              className="w-full h-11 px-4 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 transition-all focus:border-asan-accent focus:outline-none focus:ring-2 focus:ring-asan-accent/20 dark:border-slate-800 dark:bg-slate-900 dark:text-white dark:focus:border-asan-accent disabled:opacity-50"
            >
              <option value="Active">Active — visible &amp; buyable</option>
              <option value="Out of Stock">Out of Stock — hidden from buyers</option>
            </select>
            {editForm.status === 'Active' && editForm.stock !== '' && Number(editForm.stock) === 0 && (
              <p className="text-xs text-asan-warning font-medium">
                Stock is 0 — this lot will be listed as Out of Stock.
              </p>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="outline" onClick={() => setEditingId(null)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={isSaving}>
              <Save className="w-4 h-4" />
              Save Changes
            </Button>
          </div>
        </form>
      </Modal>
      <SupplierProductSlideOver
        product={selectedProduct}
        onClose={() => setSelectedProduct(null)}
        onProductChanged={() => setRefreshKey((k) => k + 1)}
      />
    </div>
  );
}
