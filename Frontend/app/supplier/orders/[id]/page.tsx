// GROUP6-SUPPLIER-FIX 2026-11-29
"use client";

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loader } from '@/components/ui/loader';

/**
 * There is no supplier order detail page anymore: opening an order
 * shows the supplier slide-over on Received Orders instead. This route
 * only redirects there (mirrors the shopkeeper [id] route from Group 5).
 * OrderDetail.tsx itself is untouched.
 */
export default function SupplierOrderDetailPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace('/supplier/orders');
  }, [router]);

  return (
    <div className="flex items-center justify-center py-20">
      <Loader />
    </div>
  );
}
