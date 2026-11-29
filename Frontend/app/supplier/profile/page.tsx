"use client";

// GROUP6-SUPPLIER-FIX 2026-11-29 — Header search removed (hideSearch, bell stays); compact spacing.

import React from 'react';
import { PortalHeader } from '@/components/PortalHeader';
import { ProfileView } from '@/components/ProfileView';

/**
 * Supplier business profile.
 *
 * Previously rendered `INITIAL_USERS.supplier` from `lib/mockData`, so every
 * supplier account saw the same hardcoded demo company. It is now driven by
 * the signed-in session (GET /api/auth/me) and the account's own listings.
 */
export default function SupplierProfilePage() {
  return (
    <div className="space-y-4">
      {/* Bell fix — the bell lives in PortalHeader; ProfileView no longer
          renders its own title block (see components/ProfileView.tsx).
          Group 6 Rev. 1 point 5: header search removed portal-wide,
          bell stays on the right. */}
      <PortalHeader title="Business Profile" subtitle="Supplier Portal" hideSearch />
      <ProfileView role="supplier" />
    </div>
  );
}
