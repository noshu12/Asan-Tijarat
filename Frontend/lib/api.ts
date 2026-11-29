import type { ChatMessage, DeviceLocation, Dispute, DisputeDecision, DisputeReason, KycDocuments, NotificationItem, Order, OrderStatus, PaymentChannel, PaymentMethod, PaymentStatus, Product, ProductImageUpload, Rating, SupplierRatingSummary, User, UserRole } from './types';

/**
 * API client — every call mirrors an Express endpoint on the backend
 * (Express + MongoDB, `Backend/` folder):
 *
 *   Auth      POST /api/auth/login | /register | GET /api/auth/me
 *   Products  GET/POST /api/products | GET/PATCH/DELETE /api/products/:id
 *   Orders    POST/GET /api/orders | GET /api/orders/:id | PATCH /api/orders/:id/status
 *
 * Success: returns the parsed JSON payload.
 * Failure: throws ApiError with `code` + `message` from the server envelope.
 */

export const API_URL: string =
  (typeof process !== 'undefined' && process.env.NEXT_PUBLIC_API_URL) || 'http://localhost:5000';

/**
 * True when this page is served from the admin subdomain
 * (NEXT_PUBLIC_ADMIN_HOST, e.g. admin.asantijarat.com).
 * On the admin host every API call is routed through the same-origin
 * /backend-api/* proxy (Next.js rewrites) so the host-only asan_admin_token
 * cookie is sent. Anywhere else the backend is called directly.
 */
export function isAdminHost(): boolean {
  if (typeof window === 'undefined') return false;
  const adminHost = process.env.NEXT_PUBLIC_ADMIN_HOST || '';
  return Boolean(adminHost) && window.location.host === adminHost;
}

/**
 * Turns a stored document path (`/uploads/kyc/cnicFront-…jpg`) into the URL an
 * <img>/<iframe> can load. Absolute http(s) URLs pass through untouched;
 * `data:` URLs do NOT (Batch 17, L2) — stored file URLs are /uploads paths
 * or http(s) (Cloudinary) only, so a data: URL here is never a real
 * product/delivery-proof image. (Avatars are rendered directly, not via
 * fileUrl, and keep their own image-data-URL allow-list on the backend.)
 */
export function fileUrl(pathname?: string | null): string {
  if (!pathname) return '';
  if (/^(https?:|blob:)/i.test(pathname)) return pathname;
  return `${API_URL}${pathname.startsWith('/') ? '' : '/'}${pathname}`;
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  auth?: boolean;
}

/* ── CSRF double-submit token (New audit #20) ───────────────────────── */

/**
 * The backend sets a non-httpOnly `asan_csrf` cookie on every /api GET and
 * verifies `x-csrf-token` == cookie on every state-changing call.
 * Same-origin (localhost) the token is read straight from document.cookie;
 * cross-origin (Vercel → Render) the cookie is not readable from JS, so
 * GET /api/auth/csrf-token returns the same value in its JSON body. The
 * value is cached in memory for the page lifetime; a 403
 * CSRF_TOKEN_INVALID clears it and the request is retried once with a
 * fresh token (safe: the 403 means the server never ran the handler).
 */
const CSRF_COOKIE = 'asan_csrf';
const CSRF_HEADER = 'x-csrf-token';
let csrfTokenCache: string | null = null;
let csrfTokenInflight: Promise<string> | null = null;

function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${CSRF_COOKIE}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

async function ensureCsrfToken(): Promise<string> {
  if (csrfTokenCache) return csrfTokenCache;
  const fromCookie = readCsrfCookie();
  if (fromCookie) {
    csrfTokenCache = fromCookie;
    return fromCookie;
  }
  if (!csrfTokenInflight) {
    csrfTokenInflight = (async () => {
      const url = isAdminHost() ? '/backend-api/auth/csrf-token' : `${API_URL}/api/auth/csrf-token`;
      const res = await fetch(url, { credentials: 'include' });
      const data = (await res.json().catch(() => null)) as { csrfToken?: string } | null;
      const token = data?.csrfToken || readCsrfCookie() || '';
      csrfTokenInflight = null;
      if (!token) {
        throw new ApiError(
          0,
          'CSRF_TOKEN_UNAVAILABLE',
          'Could not obtain a CSRF token. Refresh the page and try again.'
        );
      }
      csrfTokenCache = token;
      return token;
    })();
  }
  return csrfTokenInflight;
}

/** Headers for the one direct fetch() POST outside this client (contact form). */
export async function csrfHeaders(): Promise<Record<string, string>> {
  const token = await ensureCsrfToken();
  return { [CSRF_HEADER]: token };
}

/**
 * Batch 17 (L7) — drops the cached CSRF token so the next state-changing
 * call re-reads the fresh cookie. Called after login/logout (and the 2FA
 * completions that issue a session), because the server rotates the token
 * on those boundaries. Without this, the first call after sign-in would
 * 403 once and then retry — harmless, but avoidable.
 */
export function clearCsrfTokenCache(): void {
  csrfTokenCache = null;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, auth = true } = options;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  // Admin host: same-origin proxy so the host-only admin cookie is sent.
  // path is always /api/... here → /backend-api/... (see next.config.js).
  const url = isAdminHost() ? `/backend-api${path.replace(/^\/api/, '')}` : `${API_URL}${path}`;

  const isStateChanging = method !== 'GET';
  // One retry only, and only for a stale CSRF token (see below).
  let retried = false;

  for (;;) {
    // State-changing calls carry the double-submit token (New audit #20).
    // GETs never need it. Server-side calls never reach here — every
    // request() caller is a client component.
    if (isStateChanging && typeof window !== 'undefined') {
      headers[CSRF_HEADER] = await ensureCsrfToken();
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers,
        credentials: 'include',
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(
        0,
        'NETWORK_ERROR',
        'Cannot reach the API server. Start the backend (npm start in Backend/) and refresh. ' +
          'If it is already running, this page’s origin is probably not allowed by the server’s ' +
          'CORS config (CLIENT_ORIGIN in Backend/.env) — open the app on http://localhost:3000.'
      );
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      /* empty body */
    }

    if (!response.ok) {
      const errorPayload = (payload as { error?: { code?: string; message?: string } } | null)?.error;
      // The token went stale (e.g. its 24 h expired while the tab was
      // open). The server rejected the call before running the handler,
      // so retrying once with a fresh token is safe.
      if (!retried && response.status === 403 && errorPayload?.code === 'CSRF_TOKEN_INVALID') {
        csrfTokenCache = null;
        retried = true;
        continue;
      }
      throw new ApiError(
        response.status,
        errorPayload?.code || 'REQUEST_FAILED',
        errorPayload?.message || `Request failed with status ${response.status}`
      );
    }

    return payload as T;
  }
}

/* ── Payload types ─────────────────────────────────────────────────── */

/** One uploaded file as sent to the API: a base64 data URL + the original name. */
export interface UploadPayload {
  dataUrl: string;
  name: string;
}

/** Back-compat alias used by the registration (KYC) flow. */
export type KycDocumentPayload = UploadPayload;

export interface RegisterPayload {
  name: string;
  email: string;
  phone: string;
  password: string;
  role: UserRole;
  businessName?: string;
  city?: string;
  /** Supplier only — shopkeepers have no NTN since the 2026-10-29 redesign. */
  ntn?: string;
  /** Supplier only — multi-select from the 14 master categories. */
  categories?: string[];
  category?: string;
  /** Shopkeeper only — one of the 10 shop types. */
  shopType?: string;
  /** Shopkeeper only — the shop's address/market. */
  shopLocation?: string;
  /** Shopkeeper only — must match the account number on the uploaded utility bill. */
  utilityBillAccountNumber?: string;
  avatar?: string;
  /** Residential details collected in Step 1 of registration. */
  houseAddress?: string;
  currentHouseLocation?: string;
  /** GPS point captured from the device via the browser Geolocation API. */
  currentLocation?: DeviceLocation;
  /** Step-3 uploads: CNIC front/back + NTN certificate (supplier) or shop utility bill (shopkeeper). */
  documents?: Partial<Record<'cnicFront' | 'cnicBack' | 'ntn' | 'utilityBill', KycDocumentPayload>>;
}

/** Editable fields on PATCH /api/auth/me — role/verified are admin-only. */
export interface ProfileUpdatePayload {
  name?: string;
  email?: string;
  phone?: string;
  businessName?: string;
  city?: string;
  ntn?: string;
  /** Shopkeeper only — one of the 10 shop types. */
  shopType?: string;
  /** Shopkeeper only — the shop's address/market. */
  shopLocation?: string;
  /** Shopkeeper only — must match the account number on the uploaded utility bill. */
  utilityBillAccountNumber?: string;
  category?: string;
  /** Supplier only — the 14 master categories (multi-select). */
  categories?: string[];
  avatar?: string;
  houseAddress?: string;
  currentHouseLocation?: string;
  /** GPS point — `null` clears the stored coordinates. */
  currentLocation?: DeviceLocation | null;
  /**
   * Batch 17 (L5) — required when email or phone changes: the current
   * password must be proven before the contact details move, and every
   * other session is killed. Sent only on a contact change.
   */
  currentPassword?: string;
}

export interface CreateOrderPayload {
  items: { productId: string; quantity: number }[];
  shippingAddress: string;
  /**
   * Batch 05 — payment choice at checkout: online_advance (pay now, held
   * in escrow) or online_at_delivery (pay online when the goods arrive).
   * No money moves through an API — the shopkeeper pays via their own
   * bank/JazzCash/Raast app and submits the reference afterwards.
   */
  paymentMethod?: PaymentMethod;
  /** Batch 05 — bank | raast | jazzcash (wholesale amounts are large). */
  paymentChannel?: PaymentChannel;
  /**
   * Shopkeeper's GPS point captured at checkout — stored on the order and
   * rendered for the supplier as a Google Maps link (buyerLocationLink).
   */
  currentLocation?: { lat: number; lng: number } | null;
}

export interface ProductQuery {
  search?: string;
  category?: string;
  sort?: 'price-asc' | 'price-desc';
  city?: string;
  minPrice?: number;
  maxPrice?: number;
  inStock?: boolean;
  page?: number;
  limit?: number;
  // Batch 04 — the backend filters by supplierId (own listings incl. Out of
  // Stock); the supplier dashboard / my-products pages use it so their lists
  // are never cut off by the catalogue page size.
  supplierId?: string;
}

/**
 * Body of POST/PATCH /api/products. `images` carries photos picked from the
 * supplier's device (base64 data URLs); plain strings are treated as already
 * stored URLs. Photo #1 becomes the listing's cover image.
 */
export interface ProductWritePayload {
  name?: string;
  category?: string;
  price?: number;
  unit?: string;
  moq?: number;
  stock?: number;
  status?: Product['status'];
  description?: string;
  image?: UploadPayload | string;
  images?: Array<UploadPayload | string>;
}

/**
 * Group 1 — public supplier profile (GET /api/public/suppliers/:id).
 * Powers the /suppliers/[id] page and the supplier Rating / Reviews
 * sections on the product page. Ratings live per-supplier on delivered
 * orders — there are no product-level ratings in this codebase.
 */
export interface PublicSupplierProfile {
  id: string;
  businessName: string;
  city: string;
  categories: string[];
  joinedAt: string; // ISO date string
  rating: { average: number; count: number };
  productsSold: number;
  products: Product[];
  reviews: { stars: number; comment: string; shopkeeperName: string; createdAt: string }[];
}

/* ── Admin payload types (mirror Backend /api/admin/*) ─────────────── */

export interface AdminStats {
  users: number;
  suppliers: number;
  shopkeepers: number;
  pendingVerifications: number;
  products: number;
  orders: number;
  revenue: number;
  /** All-time sum of order.platformFee (non-cancelled only). Optional:
      older backends do not send it; the dashboard only uses it as a
      loading fallback for the range fee line. */
  feeTotal?: number;
  /** Staff counts for the Total Users breakdown line. Optional: older
      backends do not send them. */
  admins?: number;
  subadmins?: number;
  /** Month-over-month counts for the count-card % lines. All optional:
      a missing field hides that card's sub-line quietly, never NaN. */
  joinedThisMonth?: JoinedCounts;
  joinedLastMonth?: JoinedCounts;
  ordersThisMonth?: number;
  ordersLastMonth?: number;
  productsThisMonth?: number;
  productsLastMonth?: number;
  pendingNewThisMonth?: number;
}

/** New joins in one calendar month, split by role. */
export interface JoinedCounts {
  users: number;
  suppliers: number;
  shopkeepers: number;
}

export interface AdminUser extends User {
  createdAt?: string;
  updatedAt?: string;
  /** Account lifecycle status from the backend User model. */
  status?: 'pending' | 'active' | 'suspended' | 'rejected';
  /** Admin-written reason for the last suspend, if any. */
  suspensionReason?: string;
  /** Admin-written reason for the rejection, if any. */
  rejectionReason?: string;
}

/** One contact-form message as stored in the `contacts` collection (newest first in the admin inbox). */
export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  subject: string;
  message: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
}

// ADMIN-PAYMENT-PAGES 2026-11-29
/**
 * Admin payments (GET /api/admin/payments + /:id) — the platform
 * account's money trail: what came in, what is held in escrow, what
 * was released to suppliers, and the 2% fee kept on each order.
 * The fee and payout are always the STORED values from the backend —
 * the frontend never computes 2% itself.
 */
export type AdminPaymentFilterStatus = 'held' | 'released' | 'pending' | 'cancelled';

/** One row of GET /api/admin/payments (one order, one money trail). */
export interface AdminPaymentRow {
  id: string;
  orderNumber: string;
  buyerName: string;
  supplierName: string;
  productName: string;
  itemCount: number;
  totalAmount: number;
  /** Stored 2% platform fee — displayed only, never computed here. */
  platformFee: number;
  /** Stored supplier payout (totalAmount − platformFee). */
  payoutAmount: number;
  amountHeld: number;
  paymentStatus: PaymentStatus;
  paymentMethod?: PaymentMethod | null;
  paymentChannel?: PaymentChannel | null;
  paymentReference?: string | null;
  /** Order status (pending / confirmed / … / cancelled). */
  status: string;
  createdAt: string;
  updatedAt: string;
}

/** Summary block of GET /api/admin/payments. */
export interface AdminPaymentSummary {
  escrowTotal: number;
  releasedTotal: number;
  feesCollected: number;
  moneyInTotal: number;
  counts: { held: number; released: number; pending: number; cancelled: number; total: number };
}

export interface AdminPaymentsResponse {
  summary: AdminPaymentSummary;
  orders: AdminPaymentRow[];
  page: number;
  totalPages: number;
  total: number;
}

/** GET /api/admin/payments/:id — the row plus the trail detail. */
export interface AdminPaymentDetail extends AdminPaymentRow {
  shopkeeperConfirmedAt?: string | null;
  supplierConfirmedAt?: string | null;
  refundAmount?: number | null;
  prevPaymentStatus?: PaymentStatus | null;
  /** Trail dates may be null (not stored) — render steps without a
      date when null, never invent one. */
  trail?: { paidAt?: string | null; releasedAt?: string | null };
}

/* ── API surface ──────────────────────────────────────────────────── */

/** Real analytics from the backend — no mock data. Cancelled orders are excluded. */
export interface AnalyticsDayBucket {
  date: string; // YYYY-MM-DD
  revenue: number;
  orders: number;
}
export interface SupplierAnalytics {
  totalOrders: number;
  ordersByStatus: Record<string, number>;
  revenueTotal: number;
  revenueDelivered: number;
  topProducts: { productId: string; productName: string; quantity: number; revenue: number }[];
  dailyRevenue: AnalyticsDayBucket[];
}
export interface ShopkeeperAnalytics {
  totalOrders: number;
  ordersByStatus: Record<string, number>;
  spentTotal: number;
  spentDelivered: number;
  topSuppliers: { supplierId: string; supplierName: string; orders: number; spent: number }[];
  dailySpent: AnalyticsDayBucket[];
}

/** Daily spend for the shopkeeper dashboard/analytics charts — one
    point per day in the window, oldest first, zero-filled. prevTotal
    is the previous equal-length period's spend, for the
    vs-previous-period pill. Mirrors the admin trade-volume shape,
    with `spent` instead of `revenue`/`fee`. */
export interface ShopkeeperSpendingPoint {
  date: string; // YYYY-MM-DD
  spent: number;
  orders: number;
}
export interface ShopkeeperSpending {
  range: number;
  prevTotal: number;
  points: ShopkeeperSpendingPoint[];
}

/** Daily revenue for the supplier dashboard/analytics charts — one
    point per day in the window, oldest first, zero-filled. prevTotal
    is the previous equal-length period's revenue, for the
    vs-previous-period pill. Mirrors the shopkeeper spending shape,
    with `revenue` instead of `spent` (same key as
    getSupplierAnalytics' dailyRevenue). */
export interface SupplierRevenuePoint {
  date: string; // YYYY-MM-DD
  revenue: number;
  orders: number;
}
export interface SupplierRevenue {
  range: number;
  prevTotal: number;
  points: SupplierRevenuePoint[];
}

export const api = {
  /**
   * Sign-in step 1. Admins with 2FA enabled get `{ requires2FA: true, tempToken }`
   * instead of a session — the signin page must then call verifyTwoFactorLogin().
   * Everyone else gets `{ user }` and the httpOnly session cookie as before.
   */
  login: (identifier: string, password: string, turnstileToken?: string) =>
    request<{ user: User } | { requires2FA: true; tempToken: string } | { requires2FASetup: true; tempToken: string }>('/api/auth/login', {
      method: 'POST',
      body: { identifier, password, turnstileToken },
      auth: false,
    }).then((res) => {
      // Batch 17 (L7) — a fresh session comes with a fresh CSRF token.
      clearCsrfTokenCache();
      return res;
    }),

  /** Clears the httpOnly session cookie on the server. */
  logout: () => request<{ ok: boolean }>('/api/auth/logout', {
    method: 'POST',
    auth: false,
  }).then((res) => {
    // Batch 17 (L7) — logout rotates the CSRF token too.
    clearCsrfTokenCache();
    return res;
  }),

  /* ── Admin 2FA (TOTP authenticator app) ─────────────────────────── */

  /**
   * Step 1 of setup: generates a secret and returns the QR image for the
   * authenticator app. 2FA stays OFF until verifyTwoFactorSetup() confirms
   * the first code — a wrongly scanned QR can never lock the admin out.
   */
  setupTwoFactor: () =>
    request<{ otpauthUrl: string; qrDataUrl: string }>('/api/auth/2fa/setup', {
      method: 'POST',
    }),

  /** Step 2 of setup: confirm the first 6-digit code to enable 2FA. */
  verifyTwoFactorSetup: (token: string) =>
    request<{ enabled: boolean; message: string }>('/api/auth/2fa/verify-setup', {
      method: 'POST',
      body: { token },
    }),

  /** Disable 2FA — requires the current password. */
  disableTwoFactor: (password: string) =>
    request<{ disabled: boolean; message: string }>('/api/auth/2fa/disable', {
      method: 'POST',
      body: { password },
    }),

  /**
   * Step 2 of admin sign-in: exchanges the short-lived tempToken from login()
   * plus the 6-digit authenticator code for the normal session cookie.
   * Batch 17 (M3) — /2fa/login is Turnstile-guarded now, so the caller
   * passes a fresh token from its own widget (the login token is
   * single-use and already spent on step 1).
   */
  verifyTwoFactorLogin: (tempToken: string, token: string, turnstileToken?: string) =>
    request<{ user: User }>('/api/auth/2fa/login', {
      method: 'POST',
      body: { tempToken, token, turnstileToken },
      auth: false,
    }).then((res) => {
      // Batch 17 (L7) — a fresh session comes with a fresh CSRF token.
      clearCsrfTokenCache();
      return res;
    }),

  /* ── Admin subdomain login (host-only asan_admin_token cookie) ────── */

  /**
   * Admin sign-in step 1 — on the admin host this goes through the
   * same-origin proxy so the Set-Cookie comes from the admin host
   * (host-only cookie). Admins with 2FA get
   * `{ requires2FA: true, tempToken }`; sub-admins without 2FA get
   * `{ requires2FASetup: true, tempToken }`; everyone else gets `{ user }`.
   */
  adminLogin: (identifier: string, password: string, turnstileToken?: string) =>
    request<{ user: User } | { requires2FA: true; tempToken: string } | { requires2FASetup: true; tempToken: string }>('/api/auth/admin/login', {
      method: 'POST',
      body: { identifier, password, turnstileToken },
      auth: false,
    }).then((res) => {
      // Batch 17 (L7) — a fresh session comes with a fresh CSRF token.
      clearCsrfTokenCache();
      return res;
    }),

  /**
   * Admin sign-in step 2: exchanges the tempToken + 6-digit authenticator
   * code for the host-only asan_admin_token session cookie.
   * Batch 17 (M3) — /admin/2fa/login is Turnstile-guarded now; the caller
   * passes a fresh token from its own widget (see verifyTwoFactorLogin).
   */
  adminVerifyTwoFactorLogin: (tempToken: string, token: string, turnstileToken?: string) =>
    request<{ user: User }>('/api/auth/admin/2fa/login', {
      method: 'POST',
      body: { tempToken, token, turnstileToken },
      auth: false,
    }).then((res) => {
      // Batch 17 (L7) — a fresh session comes with a fresh CSRF token.
      clearCsrfTokenCache();
      return res;
    }),

  /**
   * Sub-admin FIRST-TIME 2FA setup (mandatory — no session exists yet, so
   * these are public and gated by the setup tempToken from login()).
   */
  setupTwoFactorFirst: (tempToken: string) =>
    request<{ otpauthUrl: string; qrDataUrl: string }>('/api/auth/2fa/setup-first', {
      method: 'POST',
      body: { tempToken },
      auth: false,
    }),

  /** Confirm the first 6-digit code to enable 2FA for the sub-admin. */
  verifyTwoFactorSetupFirst: (tempToken: string, token: string) =>
    request<{ enabled: boolean; message: string }>('/api/auth/2fa/verify-setup-first', {
      method: 'POST',
      body: { tempToken, token },
      auth: false,
    }),

  /**
   * Creates a PENDING account (no JWT returned). The shopkeeper/supplier must
   * be verified by an admin before they can sign in.
   */
  register: (payload: RegisterPayload & { turnstileToken?: string }) =>
    request<{ user: User; verified: boolean; message: string; documents?: KycDocuments }>('/api/auth/register', {
      method: 'POST',
      body: payload,
      auth: false,
    }),

  me: () => request<{ user: User }>('/api/auth/me'),

  /**
   * Self-service profile update — PATCH /api/auth/me.
   * `role` and `verified` are not accepted here (admin-only fields).
   */
  updateProfile: (payload: ProfileUpdatePayload) =>
    request<{ user: User; contactChanged?: boolean }>('/api/auth/me', { method: 'PATCH', body: payload }),

  /** Verifies the current password server-side before replacing it. */
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ updated: boolean }>('/api/auth/me/password', {
      method: 'PATCH',
      body: { currentPassword, newPassword },
    }),

  /** Sends a password-reset request — token is emailed, never returned here. */
  forgotPassword: (email: string, turnstileToken?: string) =>
    request<{ message: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: { email, turnstileToken },
      auth: false,
    }),

  /** Resets the password with the token from the forgot-password request.
   * Batch 17 (M3) — /reset-password is Turnstile-guarded now; the caller
   * passes a fresh token from its own widget. */
  resetPassword: (token: string, newPassword: string, turnstileToken?: string) =>
    request<{ reset: boolean; message: string }>('/api/auth/reset-password', {
      method: 'POST',
      body: { token, newPassword, turnstileToken },
      auth: false,
    }),

  /** Sends a 6-digit email OTP via SMTP. */
  sendOtp: (email: string) =>
    request<{ message: string }>('/api/auth/send-otp', {
      method: 'POST',
      body: { email },
      auth: false,
    }),

  /** Verifies the 6-digit email OTP — sets emailVerified only, admin approval still required.
   * Batch 17 (M3) — /verify-otp is Turnstile-guarded now; the caller
   * passes a fresh token from its own widget (the register token is
   * single-use and already spent). */
  verifyOtp: (email: string, otp: string, turnstileToken?: string) =>
    request<{ emailVerified: boolean; message: string }>('/api/auth/verify-otp', {
      method: 'POST',
      body: { email, otp, turnstileToken },
      auth: false,
    }),

  products: (query: ProductQuery = {}) => {
    const params = new URLSearchParams();
    const search = (query.search || '').trim();
    if (search) params.set('search', search);
    if (query.category && query.category !== 'all') params.set('category', query.category);
    // Backend sort keys differ slightly from the UI dropdown labels.
    const SORT_MAP = {
      'price-asc': 'price_asc',
      'price-desc': 'price_desc',
    } as const;
    if (query.sort) params.set('sort', SORT_MAP[query.sort]);
    const city = (query.city || '').trim();
    if (city) params.set('city', city);
    if (query.minPrice !== undefined && Number.isFinite(query.minPrice) && query.minPrice >= 0)
      params.set('minPrice', String(query.minPrice));
    if (query.maxPrice !== undefined && Number.isFinite(query.maxPrice) && query.maxPrice >= 0)
      params.set('maxPrice', String(query.maxPrice));
    if (query.inStock) params.set('inStock', 'true');
    if (query.page !== undefined) params.set('page', String(Math.max(1, Math.floor(query.page))));
    if (query.limit !== undefined)
      params.set('limit', String(Math.min(100, Math.max(1, Math.floor(query.limit)))));
    // Batch 04 — supplier's own listings (see ProductQuery.supplierId).
    if (query.supplierId) params.set('supplierId', query.supplierId);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return request<{
      products: Product[];
      count: number;
      total?: number;
      page?: number;
      limit?: number;
      totalPages?: number;
    }>(`/api/products${suffix}`, { auth: false });
  },

  /** Distinct supplier cities with live listings — feeds the marketplace city filter. */
  productCities: () =>
    request<{ cities: string[] }>('/api/products/cities', { auth: false }),

  /**
   * Batch 19 (audit L10) — lightweight catalogue summary for the
   * homepage: distinct live categories + live product count + distinct
   * live-supplier count, no product documents. The homepage fetches 8
   * products for its cards plus this, instead of 100 products.
   */
  productCategories: () =>
    request<{ categories: string[]; total: number; suppliers: number }>('/api/products/categories', { auth: false }),

  product: (id: string) =>
    request<{ product: Product }>(`/api/products/${id}`, { auth: false }),

  /**
   * Group 1 — one supplier's public profile (business, categories,
   * rating + reviews from delivered orders, products). Public: no auth.
   */
  publicSupplier: (id: string) =>
    request<{ supplier: PublicSupplierProfile }>(`/api/public/suppliers/${id}`, { auth: false }),

  createProduct: (payload: ProductWritePayload) =>
    request<{ product: Product }>('/api/products', { method: 'POST', body: payload }),

  updateProduct: (id: string, payload: ProductWritePayload) =>
    request<{ product: Product }>(`/api/products/${id}`, { method: 'PATCH', body: payload }),

  deleteProduct: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/products/${id}`, { method: 'DELETE' }),

  // Batch 04 — GET /api/orders is paginated now (default 50, max 100), so
  // callers pass the page they need. The response carries total / page /
  // limit / totalPages next to the page of orders.
  orders: (query: { limit?: number; page?: number; status?: string } = {}) => {
    const params = new URLSearchParams();
    if (query.limit !== undefined)
      params.set('limit', String(Math.min(100, Math.max(1, Math.floor(query.limit)))));
    if (query.page !== undefined) params.set('page', String(Math.max(1, Math.floor(query.page))));
    if (query.status) params.set('status', query.status);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return request<{ orders: Order[]; count: number; total?: number; page?: number; limit?: number; totalPages?: number }>(`/api/orders${suffix}`);
  },

  createOrder: (payload: CreateOrderPayload) =>
    request<{ orders: Order[]; count: number }>('/api/orders', { method: 'POST', body: payload }),

  updateOrderStatus: (id: string, status: OrderStatus) =>
    request<{ order: Order }>(`/api/orders/${id}/status`, { method: 'PATCH', body: { status } }),

  /** One order by id — buyer, supplier or admin. */
  order: (id: string) =>
    request<{ order: Order }>(`/api/orders/${id}`),

  /* ── Batch 05 — payment (records + status only, no gateway) ─────── */

  /** Shopkeeper submits the bank/JazzCash/Raast transaction reference. */
  submitPaymentReference: (id: string, payload: { reference: string; channel: PaymentChannel }) =>
    request<{ order: Order }>(`/api/orders/${id}/payment-reference`, { method: 'POST', body: payload }),

  /**
   * Group 5 (2026-11-29) — shopkeeper confirms payment with a SAVED payment
   * method (slide-over Confirm Payment). Records the payment as submitted
   * for the admin to confirm — same flow as submitPaymentReference, no new
   * payment status, no gateway. Only the method's display label is sent.
   */
  submitSavedPayment: (id: string, payload: { label: string }) =>
    request<{ order: Order }>(`/api/orders/${id}/payment-saved-method`, { method: 'POST', body: payload }),

  /** Shopkeeper confirms the goods arrived — records shopkeeperConfirmedAt
      (one side of the both-sides delivery confirmation). It does NOT release
      the payment on its own: the escrow releases only once the supplier
      also confirms AND the admin releases it. */
  confirmDelivery: (id: string) =>
    request<{ order: Order }>(`/api/orders/${id}/confirm-delivery`, { method: 'POST' }),

  // ADMIN-ORDERS-SLIDEOVER 2026-11-29
  /** Supplier confirms the delivery — records supplierConfirmedAt (the
      other side of the both-sides confirmation). Same rule as above: no
      release until the shopkeeper also confirms and the admin releases. */
  confirmDeliverySupplier: (id: string) =>
    request<{ order: Order }>(`/api/orders/${id}/confirm-delivery-supplier`, { method: 'POST' }),

  /** Supplier uploads one delivery-proof photo (base64 data URL). */
  uploadDeliveryProof: (id: string, payload: { dataUrl: string; name?: string }) =>
    request<{ order: Order }>(`/api/orders/${id}/delivery-proof`, { method: 'POST', body: payload }),

  /* ── Batch 05 — real notifications ───────────────────────────────── */

  notifications: {
    list: (query: { limit?: number; page?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.limit !== undefined) params.set('limit', String(Math.min(50, Math.max(1, Math.floor(query.limit)))));
      if (query.page !== undefined) params.set('page', String(Math.max(1, Math.floor(query.page))));
      const suffix = params.toString() ? `?${params.toString()}` : '';
      return request<{ notifications: NotificationItem[]; count: number; total: number; unreadCount: number; page: number; limit: number; totalPages: number }>(`/api/notifications${suffix}`);
    },
    markRead: (id: string) =>
      request<{ notification: NotificationItem }>(`/api/notifications/${id}/read`, { method: 'PATCH' }),
    markAllRead: () =>
      request<{ updated: number }>('/api/notifications/read-all', { method: 'POST' }),
  },

  /* ── Batch 05 — disputes ─────────────────────────────────────────── */

  disputes: {
    create: (payload: { orderId: string; reason: DisputeReason; description: string }) =>
      request<{ dispute: Dispute }>('/api/disputes', { method: 'POST', body: payload }),
    get: (id: string) =>
      request<{ dispute: Dispute }>(`/api/disputes/${id}`),
    /** Batch 06 — the latest dispute on one order (both parties see it). */
    forOrder: (orderId: string) =>
      request<{ dispute: Dispute | null }>(`/api/disputes/order/${orderId}`),
  },

  /* ── Batch 05 — ratings ──────────────────────────────────────────── */

  ratings: {
    create: (payload: { orderId: string; stars: number; comment?: string }) =>
      request<{ rating: Rating }>('/api/ratings', { method: 'POST', body: payload }),
    forOrder: (orderId: string) =>
      request<{ rating: Rating | null }>(`/api/ratings/order/${orderId}`),
    supplier: (supplierId: string) =>
      request<SupplierRatingSummary>(`/api/ratings/supplier/${supplierId}`),
  },

  /* ── Batch 05 — per-order chat ───────────────────────────────────── */

  messages: {
    /**
     * Batch 19 (Round-5 audit M2) — the server pages NEWEST-first
     * (sort createdAt: -1, _id: -1) with an optional `before` cursor,
     * so threads over 100 messages still reach the newest ones. The
     * page is reversed back to chat order HERE, so every caller still
     * receives oldest-first display order and nobody changes. `hasMore`
     * says whether older messages exist beyond this page.
     */
    list: async (orderId: string, query: { limit?: number; before?: string } = {}) => {
      const params = new URLSearchParams();
      if (query.limit !== undefined) params.set('limit', String(Math.min(200, Math.max(1, Math.floor(query.limit)))));
      if (query.before) params.set('before', query.before);
      const suffix = params.toString() ? `?${params.toString()}` : '';
      const res = await request<{ messages: ChatMessage[]; count: number; hasMore?: boolean }>(`/api/orders/${orderId}/messages${suffix}`);
      return { ...res, messages: [...(res.messages ?? [])].reverse() };
    },
    send: (orderId: string, text: string) =>
      request<{ message: ChatMessage }>(`/api/orders/${orderId}/messages`, { method: 'POST', body: { text } }),
  },

  supplierAnalytics: () =>
    request<SupplierAnalytics>('/api/analytics/supplier'),

  shopkeeperAnalytics: () =>
    request<ShopkeeperAnalytics>('/api/analytics/shopkeeper'),

  shopkeeper: {
    // GROUP5-SHOPKEEPER-FIX 2026-11-29 — daily spend for the shopkeeper
    // dashboard/analytics charts; range clamps to 7 / 14 / 30 (default
    // 7), modelled on api.admin.tradeVolume. Points are zero-filled,
    // oldest first; prevTotal is the previous equal-length period's
    // spend, for the vs-previous change on the card.
    spending: (range: number) => {
      const valid = [7, 14, 30].includes(range) ? range : 7;
      return request<ShopkeeperSpending>(`/api/analytics/shopkeeper/spending?range=${valid}`);
    },
  },

  supplier: {
    // GROUP6-SUPPLIER-FIX 2026-11-29 — daily revenue for the supplier
    // dashboard/analytics charts; range clamps to 7 / 14 / 30 (default
    // 14, the old "Last 14 Days" view), modelled on
    // api.shopkeeper.spending. Points are zero-filled, oldest first;
    // prevTotal is the previous equal-length period's revenue, for
    // the vs-previous change on the card.
    revenue: (range: number) => {
      const valid = [7, 14, 30].includes(range) ? range : 14;
      return request<SupplierRevenue>(`/api/analytics/supplier/revenue?range=${valid}`);
    },
  },

  /* ── Admin API (requires an admin session) ────────────────────────── */
  admin: {
    stats: () => request<{ stats: AdminStats; recentOrders: Order[] }>('/api/admin/stats'),

    // GROUP3-ADMIN-FIX 2026-11-28 — daily revenue for the Trade Volume
    // hero chart; range clamps to 7 / 30 / 90 (default 7). prevTotal is
    // the previous equal-length period's revenue, for the vs-previous
    // change on the card. Points are zero-filled, oldest first.
    // `fee` is the exact per-day sum of order.platformFee (never 2% of
    // revenue) and prevFeeTotal the previous period's fee total, for
    // the "Aapki kamai" line in the hero.
    tradeVolume: (range: number) => {
      const valid = [7, 30, 90].includes(range) ? range : 7;
      return request<{ range: number; prevTotal: number; prevFeeTotal: number; points: { date: string; revenue: number; fee: number; orders: number }[] }>(`/api/admin/trade-volume?range=${valid}`);
    },

    users: (query: { role?: string; verified?: string; search?: string; page?: number; limit?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.role && query.role !== 'all') params.set('role', query.role);
      if (query.verified === 'true' || query.verified === 'false') params.set('verified', query.verified);
      if (query.search) params.set('search', query.search);
      if (query.page !== undefined) params.set('page', String(Math.max(1, Math.floor(query.page))));
      if (query.limit !== undefined) params.set('limit', String(Math.min(100, Math.max(1, Math.floor(query.limit)))));
      const suffix = params.toString() ? `?${params.toString()}` : '';
      // Batch 19 (audit H2) — paginated: total / page / limit / totalPages.
      return request<{ users: AdminUser[]; count: number; total?: number; page?: number; limit?: number; totalPages?: number }>(`/api/admin/users${suffix}`);
    },

    verifyUser: (id: string, verified: boolean) =>
      request<{ user: AdminUser }>(`/api/admin/users/${id}/verify`, { method: 'PATCH', body: { verified } }),

    suspendUser: (id: string, reason: string) =>
      request<{ user: AdminUser }>(`/api/admin/users/${id}/suspend`, { method: 'PATCH', body: { reason } }),

    activateUser: (id: string) =>
      request<{ user: AdminUser }>(`/api/admin/users/${id}/activate`, { method: 'PATCH' }),

    rejectUser: (id: string, reason: string) =>
      request<{ user: AdminUser }>(`/api/admin/users/${id}/reject`, { method: 'PATCH', body: { reason } }),

    deleteUser: (id: string) =>
      request<{ deleted: boolean; id: string }>(`/api/admin/users/${id}`, { method: 'DELETE' }),

    /** Sub-admin accounts — main admin only (max 10). */
    subadmins: () =>
      request<{ subadmins: AdminUser[]; count: number; max: number }>('/api/admin/subadmins'),

    createSubadmin: (name: string, email: string, password: string, phone?: string) =>
      request<{ subadmin: AdminUser }>(`/api/admin/subadmins`, {
        method: 'POST',
        body: { name, email, password, phone },
      }),

    deleteSubadmin: (id: string) =>
      request<{ deleted: boolean; id: string }>(`/api/admin/subadmins/${id}`, { method: 'DELETE' }),

    /**
     * Decrypt-and-view a user's identity numbers (CNIC / NTN / utility bill
     * account). Admin only; every view is written to the audit log.
     */
    getDecryptedIdentity: (id: string) =>
      request<{ identity: { cnic: string; ntn: string; utilityBillAccountNumber: string } }>(
        `/api/admin/users/${id}/identity`
      ),

    products: (query: { search?: string; status?: string; page?: number; limit?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.status && query.status !== 'all') params.set('status', query.status);
      if (query.search) params.set('search', query.search);
      if (query.page !== undefined) params.set('page', String(Math.max(1, Math.floor(query.page))));
      if (query.limit !== undefined) params.set('limit', String(Math.min(100, Math.max(1, Math.floor(query.limit)))));
      const suffix = params.toString() ? `?${params.toString()}` : '';
      // Batch 19 (audit H2) — paginated: total / page / limit / totalPages.
      return request<{ products: Product[]; count: number; total?: number; page?: number; limit?: number; totalPages?: number }>(`/api/admin/products${suffix}`);
    },

    deleteProduct: (id: string) =>
      request<{ product: Product }>(`/api/admin/products/${id}`, { method: 'DELETE' }),

    orders: (query: { status?: string; search?: string; page?: number; limit?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.status && query.status !== 'all') params.set('status', query.status);
      if (query.search) params.set('search', query.search);
      if (query.page !== undefined) params.set('page', String(Math.max(1, Math.floor(query.page))));
      if (query.limit !== undefined) params.set('limit', String(Math.min(100, Math.max(1, Math.floor(query.limit)))));
      const suffix = params.toString() ? `?${params.toString()}` : '';
      // Batch 19 (audit H2) — paginated: total / page / limit / totalPages.
      return request<{ orders: Order[]; count: number; total?: number; page?: number; limit?: number; totalPages?: number }>(`/api/admin/orders${suffix}`);
    },

    /* ── Batch 05 — admin confirms a submitted payment (escrow / paid) ── */
    confirmPayment: (orderId: string) =>
      request<{ order: Order }>(`/api/admin/orders/${orderId}/confirm-payment`, { method: 'POST' }),

    /**
     * Admin payments — the platform account's money trail. listPayments
     * powers the Payments page (summary cards + table) and the Platform
     * Management history; paymentDetail powers the payment slide-over. `status` is one
     * of held / released / pending / cancelled ('all' = no filter);
     * `q` searches order number / shopkeeper / supplier names only.
     */
    listPayments: (query: { q?: string; status?: string; page?: number; limit?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.q) params.set('q', query.q);
      if (query.status && query.status !== 'all') params.set('status', query.status);
      if (query.page !== undefined) params.set('page', String(Math.max(1, Math.floor(query.page))));
      if (query.limit !== undefined) params.set('limit', String(Math.min(100, Math.max(1, Math.floor(query.limit)))));
      const suffix = params.toString() ? `?${params.toString()}` : '';
      return request<AdminPaymentsResponse>(`/api/admin/payments${suffix}`);
    },

    /** One order's full money trail for the payment slide-over. */
    paymentDetail: (id: string) =>
      request<{ order: AdminPaymentDetail }>(`/api/admin/payments/${encodeURIComponent(id)}`),

    /** Admin releases escrowed payment to the supplier — allowed only once
        BOTH sides confirmed delivery (shopkeeperConfirmedAt +
        supplierConfirmedAt, i.e. 2/2). The backend enforces the gate; the
        slide-over only disables the button early with the reason. */
    releasePayment: (orderId: string) =>
      request<{ order: Order }>(`/api/admin/orders/${orderId}/release-payment`, { method: 'POST' }),

    /* ── Batch 18 — admin cancels a stuck order (escrow held, supplier
       unresponsive). Body is optional ({ reason? }) — the UI sends none,
       so this is a bare POST like confirmPayment above. ── */
    cancelOrder: (orderId: string) =>
      request<{ order: Order }>(`/api/admin/orders/${orderId}/cancel`, { method: 'POST' }),

    /* ── Batch 05 — admin dispute queue + decisions ─────────────────── */
    disputes: (query: { status?: string; limit?: number; page?: number } = {}) => {
      const params = new URLSearchParams();
      if (query.status) params.set('status', query.status);
      if (query.limit !== undefined) params.set('limit', String(Math.min(100, Math.max(1, Math.floor(query.limit)))));
      if (query.page !== undefined) params.set('page', String(Math.max(1, Math.floor(query.page))));
      const suffix = params.toString() ? `?${params.toString()}` : '';
      return request<{ disputes: Dispute[]; count: number; total: number; page: number; limit: number; totalPages: number }>(`/api/admin/disputes${suffix}`);
    },

    decideDispute: (id: string, payload: { decision: DisputeDecision; refundAmount?: number; note?: string }) =>
      request<{ dispute: Dispute; order: Order }>(`/api/admin/disputes/${id}/decide`, { method: 'POST', body: payload }),

    /** Newest-first contact messages from the public contact form. */
    contacts: (page = 1, limit = 50) => {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', String(limit));
      // Batch 19 (audit L2) — total / totalPages now come back too.
      return request<{ contacts: ContactMessage[]; count: number; total?: number; page: number; limit: number; totalPages?: number }>(
        `/api/admin/contacts?${params.toString()}`
      );
    },

    deleteContact: (id: string) =>
      request<{ deleted: boolean; id: string }>(`/api/admin/contacts/${id}`, { method: 'DELETE' }),

    /**
     * Reply to a contact message from the /admin/messages page.
     * The branded email goes out from the platform address — the admin
     * never leaves the site.
     */
    replyContact: (id: string, subject: string, message: string) =>
      request<{ sent: boolean; to: string }>(`/api/admin/contacts/${id}/reply`, {
        method: 'POST',
        body: { subject, message },
      }),

  },
};
