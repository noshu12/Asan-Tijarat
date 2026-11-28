// GROUP5-SHOPKEEPER-FIX 2026-11-29
"use client";

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loader } from '@/components/ui/loader';

/**
 * GROUP5 — there is no shopkeeper order detail page anymore: opening
 * an order shows the slide-over on My Orders instead. This route only
 * redirects there (the supplier route
 * app/supplier/orders/[id]/page.tsx is untouched — Group 6).
 */
export default function ShopkeeperOrderDetailPage() {
  const router = useRouter();

  useEffect(() => {
    router.replace('/shopkeeper/orders');
  }, [router]);

  return (
    <div className="flex items-center justify-center py-20">
      <Loader />
    </div>
  );
}
