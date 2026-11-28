export type UserRole = 'shopkeeper' | 'supplier' | 'admin' | 'subadmin';

/**
 * One file stored by the API's upload helpers (KYC documents, product photos).
 * `url` is served by the backend at `/uploads/...` — use `fileUrl()` from
 * `lib/api.ts` to build the absolute URL for <img>/<a> tags.
 */
export interface UploadedFile {
  url: string;
  originalName?: string;
  mimeType?: string;
  size?: number;
  uploadedAt?: string;
}

/** A registration KYC document (CNIC front/back, NTN certificate, or shop utility bill). */
export type KycDocument = UploadedFile;

/**
 * GPS point captured from the trader's device via the browser Geolocation API.
 * Stored on the account as `currentLocation` and rendered in the Admin
 * Dashboard as a clickable Google Maps link.
 */
export interface DeviceLocation {
  lat: number;
  lng: number;
  capturedAt?: string;
}

/**
 * The compliance documents submitted at registration —
 * supplier: CNIC front/back + NTN certificate;
 * shopkeeper: CNIC front/back + shop utility bill (no NTN).
 */
export interface KycDocuments {
  cnicFront?: KycDocument;
  cnicBack?: KycDocument;
  ntn?: KycDocument;
  utilityBill?: KycDocument;
}

/** A photo the supplier uploaded with a listing (mirrors Product.imageUploads). */
export interface ProductImageUpload extends UploadedFile {}

/** Which of the registration uploads a UI element refers to. */
export type KycDocumentKey = 'cnicFront' | 'cnicBack' | 'ntn' | 'utilityBill';

export interface User {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: UserRole;
  businessName?: string;
  city?: string;
  /** Complete residential address submitted at registration. */
  houseAddress?: string;
  /** Where the trader is currently living (area/city reference for admins). */
  currentHouseLocation?: string;
  /** GPS point captured from the device — shown as a Google Maps link. */
  currentLocation?: DeviceLocation | null;
  /** Supplier only — shopkeepers have no NTN since the 2026-10-29 redesign. */
  ntn?: string;
  /** Shopkeeper only — one of the 10 shop types; never a product category. */
  shopType?: string;
  /** Shopkeeper only — the shop's address/market. */
  shopLocation?: string;
  /** Shopkeeper only — must match the account number on the uploaded utility bill. */
  utilityBillAccountNumber?: string;
  category?: string;
  /** Supplier only — the 14 master categories (multi-select). */
  categories?: string[];
  avatar?: string;
  /** Registration KYC uploads — rendered in the Admin Dashboard. */
  documents?: KycDocuments;
  verified?: boolean;
  /** Admin only — true once TOTP two-factor authentication is enabled. */
  twoFactorEnabled?: boolean;
}

export interface Product {
  id: string;
  name: string;
  category: string;
  price: number;
  unit: string;
  moq: number; // Minimum Order Quantity
  stock: number;
  supplierId: string;
  supplierName: string;
  supplierCity: string;
  image: string;
  additionalImages?: string[];
  /** Metadata of the photos the supplier uploaded for this listing (mirrors the backend). */
  imageUploads?: ProductImageUpload[];
  description: string;
  status: 'Active' | 'Low Stock' | 'Out of Stock';
}

/** Backend order status — lowercase, with processing as a real stage. Must match the Backend Order model. */
export type OrderStatus = 'pending' | 'confirmed' | 'processing' | 'shipped' | 'delivered' | 'cancelled';

export interface OrderItem {
  productId: string;
  productName: string;
  productImage: string;
  unitPrice: number;
  quantity: number;
  unit: string;
  supplierName: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  buyerId: string;
  buyerName: string;
  buyerRole: UserRole;
  supplierId: string;
  supplierName: string;
  items: OrderItem[];
  subtotal: number;
  totalAmount: number;
  status: OrderStatus;
  createdAt: string;
  deliveryDate?: string;
  shippingAddress: string;
  /**
   * Shopkeeper's GPS point captured at checkout — sent with the order so the
   * supplier can navigate to the exact delivery spot.
   */
  buyerLocation?: DeviceLocation | null;
  /** Prebuilt Google Maps URL for `buyerLocation` (clickable by suppliers). */
  buyerLocationLink?: string | null;
  // Batch 05 — payment (records + status only, no gateway integration).
  paymentMethod?: PaymentMethod | null;
  paymentChannel?: PaymentChannel | null;
  paymentStatus?: PaymentStatus;
  paymentReference?: string;
  platformFee?: number;
  amountHeld?: number;
  payoutAmount?: number;
  refundAmount?: number;
  deliveryProof?: DeliveryProof | null;
  disputeId?: string | null;
  // ADMIN-ORDERS-SLIDEOVER 2026-11-29
  // Both-sides delivery confirmation (ISO date strings, null until that
  // side confirms). The count is DERIVED, never stored or incremented:
  // (shopkeeperConfirmedAt ? 1 : 0) + (supplierConfirmedAt ? 1 : 0).
  // Payment releases only at 2/2; the same side pressing twice cannot
  // make it 2. Set by POST /api/orders/:id/confirm-delivery (shopkeeper)
  // and POST /api/orders/:id/confirm-delivery-supplier (supplier).
  shopkeeperConfirmedAt?: string | null;
  supplierConfirmedAt?: string | null;
}

/** Batch 05 — the two payment methods (COD was dropped). */
export type PaymentMethod = 'online_advance' | 'online_at_delivery';
/**
 * Batch 06 — one shared label for the advance method (audit finding 9):
 * the cart said "Pay online now (advance)" while the order detail said
 * "Pay online now (advance, held in escrow)". Both screens use this now.
 */
export const PAYMENT_METHOD_LABEL: Record<PaymentMethod, string> = {
  online_advance: 'Pay online now (advance, held in escrow)',
  online_at_delivery: 'Pay online at delivery',
};
/** Batch 05 — channel the shopkeeper paid through (own bank/JazzCash/Raast app). */
export type PaymentChannel = 'bank' | 'raast' | 'jazzcash';
/** Batch 05 — payment lifecycle. `paid` = online_at_delivery confirmed;
 * `released` = escrow released to the supplier; `refunded` = money back to
 * the shopkeeper (full or partial — see refundAmount). */
export type PaymentStatus =
  | 'unpaid'
  | 'payment_submitted'
  | 'held_in_escrow'
  | 'released'
  | 'frozen_dispute'
  | 'refunded'
  | 'paid';

/** Batch 05 — one delivery-proof photo stored on the order. */
export interface DeliveryProof {
  url: string;
  storage?: string;
  publicId?: string | null;
  originalName?: string;
  mimeType?: string;
  size?: number;
  uploadedAt?: string;
}

/**
 * Batch 05 — dispute reasons (ALL 15, exactly these). Late delivery is
 * deliberately NOT a reason — deliveries are normally late in Pakistan.
 * Reasons 1-13 are raised by the shopkeeper, 14-15 by the supplier.
 */
export type DisputeReason =
  | 'wrong_goods'
  | 'wrong_quantity'
  | 'defective'
  | 'expired'
  | 'fake'
  | 'damaged'
  | 'different_listing'
  | 'wrong_pack'
  | 'never_arrived'
  | 'partial_delivery'
  | 'supplier_cancelled'
  | 'payment_dispute'
  | 'overcharge'
  | 'refuses_delivery'
  | 'refuses_payment';

export type DisputeStatus = 'open' | 'in_review' | 'resolved';
export type DisputeDecision = 'release' | 'refund_full' | 'refund_partial' | 'return_goods';

export interface Dispute {
  id: string;
  orderId: string;
  orderNumber: string;
  reason: DisputeReason;
  reasonLabel: string;
  description: string;
  raisedBy: string;
  raisedByRole: 'shopkeeper' | 'supplier';
  raisedByName?: string;
  status: DisputeStatus;
  resolution?: {
    decision: DisputeDecision | null;
    refundAmount: number;
    note: string;
    decidedBy?: string | null;
    decidedByName?: string;
    decidedAt?: string | null;
  } | null;
  createdAt: string;
  updatedAt?: string;
}

/** Batch 05 — one in-app notification row (replaces the fake bell badge). */
export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  link: string;
  orderId?: string | null;
  read: boolean;
  createdAt: string;
}

/** Batch 05 — one shopkeeper rating of a delivered order. */
export interface Rating {
  id: string;
  orderId: string;
  supplierId: string;
  shopkeeperId: string;
  shopkeeperName?: string;
  stars: number;
  comment: string;
  createdAt: string;
}

/** Batch 05 — a supplier's live average rating + latest reviews. */
export interface SupplierRatingSummary {
  supplierId: string;
  average: number;
  count: number;
  reviews: Rating[];
}

/** Batch 05 — one chat line inside a per-order thread. */
export interface ChatMessage {
  id: string;
  orderId: string;
  senderId: string;
  senderRole: UserRole;
  senderName?: string;
  text: string;
  createdAt: string;
}
