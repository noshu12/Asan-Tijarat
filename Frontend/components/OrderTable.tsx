// GROUP5-SHOPKEEPER-FIX 2026-11-29
"use client";

import React, { useState } from 'react';
import Link from 'next/link';
import { Order, OrderStatus } from '@/lib/types';
import { formatPKR, formatDate, capitalize, orderGoogleMapsUrl } from '@/lib/utils';
import { printInvoice } from '@/lib/invoice';
import { Badge } from '@/components/ui/badge';
import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import { ProductImage } from '@/components/ProductImage';
import { Eye, Truck, Download, MapPin, Navigation, X, ExternalLink } from 'lucide-react';

// GROUP5 — the ExternalLink arrow renders ONLY when `detailsHref` is
// passed (supplier tables — their detail page still exists; Group 6
// wires the supplier slide-over). Shopkeeper pages pass `onSelect`
// instead and never pass `detailsHref`, so no arrow renders for them:
// row click + Eye open the slide-over. Callers without `onSelect` keep
// the old Eye → quick-view Modal (admin dashboard Recent Orders).
export function OrderTable({ orders, onCancel, onSelect, detailsHref, footer }: {
  orders: Order[];
  onCancel?: (order: Order) => void;
  onSelect?: (order: Order) => void;
  detailsHref?: (order: Order) => string;
  footer?: React.ReactNode;
}) {
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);

  const getStatusVariant = (status: OrderStatus) => {
    switch (status) {
      case 'delivered': return 'delivered';
      case 'shipped': return 'shipped';
      case 'confirmed': return 'confirmed';
      case 'pending': return 'pending';
      default: return 'outline';
    }
  };

  // Eye opens the slide-over when one is wired, else the quick-view Modal.
  const handleView = (order: Order) => {
    if (onSelect) {
      onSelect(order);
      return;
    }
    setSelectedOrder(order);
  };

  return (
    <>
      {/* GROUP5 — Admin Orders-style fixed-height box: internal scroll
          only, sticky header, ≥6 orders visible (500px ≈ 7 rows). */}
      <div className="overflow-x-auto overflow-y-auto max-h-[500px] rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm">
        <table className="min-w-[720px] w-full text-left text-sm">
          <thead className="sticky top-0 z-10 bg-slate-50 dark:bg-slate-800/60 text-xs font-semibold uppercase text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th className="px-5 py-3.5">Order ID</th>
              <th className="px-5 py-3.5">Party / Product</th>
              <th className="px-5 py-3.5">Amount</th>
              <th className="px-5 py-3.5">Status</th>
              <th className="px-5 py-3.5">Date</th>
              <th className="px-5 py-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {orders.map((order) => (
              <tr
                key={order.id}
                onClick={onSelect ? () => onSelect(order) : undefined}
                className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition ${onSelect ? 'cursor-pointer' : ''}`}
              >
                <td className="px-5 py-4 font-mono font-bold text-xs text-asan-accent dark:text-asan-accent-light whitespace-nowrap">
                  {order.orderNumber}
                </td>
                <td className="px-5 py-4">
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {order.items[0]?.productName || 'Wholesale Goods'}
                  </div>
                  <div className="text-xs text-slate-400">
                    Buyer: {order.buyerName} • Supplier: {order.supplierName}
                  </div>
                </td>
                <td className="px-5 py-4 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                  {formatPKR(order.totalAmount)}
                </td>
                <td className="px-5 py-4">
                  <Badge variant={getStatusVariant(order.status)}>
                    {capitalize(order.status)}
                  </Badge>
                </td>
                <td className="px-5 py-4 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {formatDate(order.createdAt)}
                </td>
                <td className="px-5 py-4 text-right">
                  <div className="inline-flex items-center gap-1 justify-end">
                    {onCancel && order.status === 'pending' && (
                      <button
                        onClick={(e) => { e.stopPropagation(); onCancel(order); }}
                        className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950/40 transition"
                        title="Cancel this order"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      onClick={(e) => { e.stopPropagation(); handleView(order); }}
                      className="p-1.5 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:text-asan-dark hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                      title="View Order Details"
                    >
                      <Eye className="w-4 h-4" />
                    </button>
                    {detailsHref && (
                      <Link
                        href={detailsHref(order)}
                        className="p-1.5 min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-asan-accent hover:text-asan-accent-hover hover:bg-asan-accent-light dark:hover:bg-asan-dark/40 transition"
                        title="Open order page — payment, chat, dispute, rating"
                      >
                        <ExternalLink className="w-4 h-4" />
                      </Link>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {footer && (
          <div className="sticky bottom-0 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-5 py-2.5 text-xs text-slate-500">
            {footer}
          </div>
        )}
      </div>

      <Modal
        isOpen={!!selectedOrder}
        onClose={() => setSelectedOrder(null)}
        title={`Order Details: ${selectedOrder?.orderNumber}`}
        description="Complete breakdown of wholesale transaction"
        maxWidth="max-w-xl"
      >
        {selectedOrder && (
          <div className="space-y-4">
            <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50">
              <div>
                <p className="text-xs text-slate-400">Status</p>
                <Badge variant={getStatusVariant(selectedOrder.status)} className="mt-1">
                  {capitalize(selectedOrder.status)}
                </Badge>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase text-slate-500">Ordered Products</p>
              <div className="max-h-[40vh] space-y-2 overflow-y-auto pr-1">
              {selectedOrder.items.map((item, idx) => (
                <div key={idx} className="flex items-center justify-between p-3 rounded-xl border border-slate-100 dark:border-slate-800">
                  <div className="flex min-w-0 items-center gap-3">
                    <ProductImage src={item.productImage} alt={item.productName} className="w-12 h-12 shrink-0 rounded-lg object-cover" width={48} height={48} />
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">{item.productName}</p>
                      <p className="text-xs text-slate-400">{item.quantity} x {formatPKR(item.unitPrice)} / {item.unit}</p>
                    </div>
                  </div>
                  <p className="text-sm font-bold text-slate-900 dark:text-white shrink-0">
                    {formatPKR(item.unitPrice * item.quantity)}
                  </p>
                </div>
              ))}
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-500">
                <span>Subtotal</span>
                <span>{formatPKR(selectedOrder.subtotal)}</span>
              </div>
              <div className="flex justify-between text-sm font-bold text-slate-900 dark:text-white pt-1 border-t">
                <span>Total Amount</span>
                <span className="text-asan-accent dark:text-asan-accent-light">{formatPKR(selectedOrder.totalAmount)}</span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-asan-accent-light dark:bg-asan-dark/40 border border-asan-border dark:border-asan-mid text-xs space-y-2">
              <div>
                <p className="font-bold text-asan-dark dark:text-asan-accent-light flex items-center gap-1.5">
                  <Truck className="w-4 h-4" /> Shipping Address
                </p>
                <p className="text-slate-600 dark:text-slate-300 mt-1">{selectedOrder.shippingAddress}</p>
              </div>

              {/* Buyer's delivery location — tapping the link opens Google
                  Maps at the shopkeeper's exact GPS point for navigation. */}
              {(() => {
                const mapsUrl = orderGoogleMapsUrl(selectedOrder);
                if (!mapsUrl) return null;
                const hasGps = Boolean(selectedOrder.buyerLocation);
                return (
                  <div className="pt-2 border-t border-asan-border dark:border-asan-mid">
                    <p className="font-bold text-asan-dark dark:text-asan-accent-light flex items-center gap-1.5">
                      <MapPin className="w-4 h-4" /> Shopkeeper&apos;s Live Location
                    </p>
                    {hasGps && selectedOrder.buyerLocation && (
                      <p className="text-xs text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                        📍 {selectedOrder.buyerLocation.lat}, {selectedOrder.buyerLocation.lng}
                      </p>
                    )}
                    <a
                      href={mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-asan-accent hover:bg-asan-accent-hover text-white text-xs font-bold transition"
                      title="Opens Google Maps at the shopkeeper's exact location"
                    >
                      <Navigation className="w-3.5 h-3.5" />
                      Open in Google Maps &amp; Navigate
                    </a>
                  </div>
                );
              })()}
            </div>

            {/* Receipt actions — printable/savable invoice */}
            <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                variant="outline"
                size="sm"
                onClick={() => printInvoice(selectedOrder)}
              >
                <Download className="w-4 h-4" />
                Download Invoice
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
