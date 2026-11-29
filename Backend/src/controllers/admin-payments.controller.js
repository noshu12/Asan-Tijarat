// ADMIN-PAYMENT-PAGES 2026-11-29
'use strict';

// Admin payment pages — read-only views over the stored Order records
// (Batch 05 payment fields) + the AuditLog trail. No money moves here:
// confirmPayment / releasePayment in payment.controller.js are the only
// writers, and they are untouched. There is NO withdrawal model or
// endpoint here (Shaheem's payment-gateway area).
//
//   GET /api/admin/payments?q=&status=&page=1&limit=20
//   GET /api/admin/payments/:id
//
// Both endpoints are MAIN-ADMIN-ONLY: the route mounts requireRole('admin')
// AND the controller re-checks req.user.role === 'admin' (403 FORBIDDEN
// otherwise), mirroring getSupplierRevenue in analytics.controller.js.
// A sub-admin gets 403 even though sub-admins may confirm/release
// payments — these pages are the money overview, like /stats and
// /trade-volume.
//
// Summary math — STORED fields only, NEVER a computed 2% fee: the fee
// is whatever was snapshotted into platformFee at confirm/release time
// (Batch 18 audit L7), and amountHeld / payoutAmount are the stored
// escrow / payout figures. The sums are aggregated in Mongo ($facet,
// one pipeline) and only bucketed in JS below.
//   escrowTotal   = SUM(amountHeld)      where paymentStatus = 'held_in_escrow'
//   releasedTotal = SUM(payoutAmount)    where paymentStatus IN ('released','paid')
//   feesCollected = SUM(platformFee)     where paymentStatus IN ('released','paid')
//   moneyInTotal  = SUM(totalAmount)     where paymentStatus IN
//                   ('payment_submitted','held_in_escrow','released','paid','frozen_dispute')
// Counts are PER BUCKET, not a partition: a cancelled order still has
// its paymentStatus, so it can sit in `pending` (or `held`) AND in
// `cancelled` at the same time. `total` is the count of ALL orders.
// The summary is GLOBAL (all orders), not filtered by q / status —
// the list below is the filtered, paginated view; the summary is the
// platform-wide money picture the page header shows.
//
// Trail timestamps (detail endpoint) come ONLY from AuditLog:
//   paidAt     = createdAt of the latest AuditLog with entityId = order
//                id and action 'PAYMENT_CONFIRMED' (null if none)
//   releasedAt = createdAt of the latest AuditLog with entityId = order
//                id and action 'PAYMENT_RELEASED' (null if none)
// A date is NEVER invented: when no audit row exists the field is null.
// In particular the shopkeeper-submit step itself is NOT audited —
// submitPaymentReference / submitSavedPayment write no AuditLog row —
// so step 1 of the trail has no stored timestamp and cannot be shown.
// (The delivery-confirmation steps DO have stored timestamps:
// shopkeeperConfirmedAt / supplierConfirmedAt on the order itself.)
//
// Gaps the stored fields cannot answer (honest limits, not bugs):
//   • When the shopkeeper submitted the reference (no audit row, no
//     submittedAt field on the Order) — only that it happened, from
//     paymentStatus = 'payment_submitted'.
//   • When a payment was frozen / refunded / cancelled — no audit row
//     is written for those transitions, and the Order carries no
//     timestamp for them (only createdAt / updatedAt).
//   • Who confirmed / released a payment — the AuditLog row has
//     actorId / actorName, but this endpoint surfaces only the
//     timestamps, per the contract.

const Order = require('../models/Order');
const AuditLog = require('../models/AuditLog');
const { queryString } = require('../utils/safeQuery');

const PAYMENT_STATUSES = ['all', 'held', 'released', 'pending', 'cancelled'];

// Status-filter mapping (contract): the frontend's bucket names are NOT
// stored paymentStatus values — each maps to a stored filter.
const STATUS_FILTERS = {
  held: { paymentStatus: 'held_in_escrow' },
  released: { paymentStatus: { $in: ['released', 'paid'] } },
  pending: { paymentStatus: { $in: ['unpaid', 'payment_submitted'] } },
  cancelled: { status: 'cancelled' },
};

// The paymentStatus values whose totalAmount counts as money in.
const MONEY_IN_STATUSES = ['payment_submitted', 'held_in_escrow', 'released', 'paid', 'frozen_dispute'];
// The paymentStatus values whose payout / fee count as settled.
const SETTLED_STATUSES = ['released', 'paid'];

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function forbidden(res) {
  return res.status(403).json({
    error: { code: 'FORBIDDEN', message: 'Admin payment pages are only available to the main admin.' },
  });
}

/** One list/detail row, from a lean Order doc — stored fields only. */
function toPaymentRow(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  return {
    id: String(order._id || order.id),
    orderNumber: order.orderNumber,
    buyerName: order.buyerName,
    supplierName: order.supplierName,
    productName: items.length > 0 ? items[0].productName : '',
    itemCount: items.length,
    totalAmount: order.totalAmount ?? 0,
    platformFee: order.platformFee ?? 0,
    payoutAmount: order.payoutAmount ?? 0,
    amountHeld: order.amountHeld ?? 0,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    paymentChannel: order.paymentChannel,
    paymentReference: order.paymentReference,
    status: order.status,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt,
  };
}

/**
 * GET /api/admin/payments?q=&status=&page=1&limit=20 — main-admin-only.
 *
 * q searches orderNumber / buyerName / supplierName (safe regex escape,
 * mirroring admin.listOrders — a raw query value never reaches
 * Mongoose: queryString() rejects operator objects with null, and the
 * search text is regex-escaped before it becomes a RegExp).
 * status in {all, held, released, pending, cancelled} (default all);
 * page/limit integers >= 1, limit <= 100. Anything invalid -> 400 and
 * no query runs.
 */
async function listAdminPayments(req, res, next) {
  try {
    if (!req.user || req.user.role !== 'admin') return forbidden(res);

    // Batch 17 (L1) — raw req.query values never reach Mongoose.
    const status = queryString(req.query.status);
    if (status === null || (status !== undefined && !PAYMENT_STATUSES.includes(status))) {
      return res.status(400).json({
        error: { code: 'INVALID_STATUS', message: 'status must be all, held, released, pending or cancelled.' },
      });
    }
    const statusFilter = status && status !== 'all' ? STATUS_FILTERS[status] : {};

    const search = (queryString(req.query.q) || '').trim();

    const pageRaw = queryString(req.query.page);
    const page = pageRaw === undefined ? 1 : Number(pageRaw);
    if (pageRaw === null || !Number.isInteger(page) || page < 1) {
      return res.status(400).json({
        error: { code: 'INVALID_PAGE', message: 'page must be an integer >= 1.' },
      });
    }
    const limitRaw = queryString(req.query.limit);
    const limit = limitRaw === undefined ? 20 : Number(limitRaw);
    if (limitRaw === null || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({
        error: { code: 'INVALID_LIMIT', message: 'limit must be an integer between 1 and 100.' },
      });
    }

    const query = { ...statusFilter };
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      query.$or = [{ orderNumber: rx }, { buyerName: rx }, { supplierName: rx }];
    }

    // Summary (global, unfiltered) + the filtered page, in parallel.
    // One $facet aggregate: per-paymentStatus sums/counts, the
    // cancelled count, and the all-orders count — no order document is
    // ever loaded for the summary.
    const [summaryAgg, total, orders] = await Promise.all([
      Order.aggregate([
        {
          $facet: {
            byPayment: [
              {
                $group: {
                  _id: '$paymentStatus',
                  amountHeld: { $sum: '$amountHeld' },
                  payoutAmount: { $sum: '$payoutAmount' },
                  platformFee: { $sum: '$platformFee' },
                  totalAmount: { $sum: '$totalAmount' },
                  count: { $sum: 1 },
                },
              },
            ],
            cancelled: [{ $match: { status: 'cancelled' } }, { $count: 'count' }],
            total: [{ $count: 'count' }],
          },
        },
      ]),
      Order.countDocuments(query),
      Order.find(query)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .select(
          '_id orderNumber buyerName supplierName items totalAmount platformFee payoutAmount amountHeld ' +
            'paymentStatus paymentMethod paymentChannel paymentReference status createdAt updatedAt'
        )
        .lean(),
    ]);

    const facet = (summaryAgg && summaryAgg[0]) || { byPayment: [], cancelled: [], total: [] };
    const byPayment = new Map((facet.byPayment || []).map((row) => [row._id, row]));
    const sumField = (statuses, field) =>
      statuses.reduce((sum, s) => sum + (((byPayment.get(s) || {})[field]) || 0), 0);
    const countStatuses = (statuses) =>
      statuses.reduce((sum, s) => sum + (((byPayment.get(s) || {}).count) || 0), 0);

    const summary = {
      escrowTotal: sumField(['held_in_escrow'], 'amountHeld'),
      releasedTotal: sumField(SETTLED_STATUSES, 'payoutAmount'),
      feesCollected: sumField(SETTLED_STATUSES, 'platformFee'),
      moneyInTotal: sumField(MONEY_IN_STATUSES, 'totalAmount'),
      counts: {
        held: countStatuses(['held_in_escrow']),
        released: countStatuses(SETTLED_STATUSES),
        pending: countStatuses(['unpaid', 'payment_submitted']),
        cancelled: ((facet.cancelled || [])[0] && facet.cancelled[0].count) || 0,
        total: ((facet.total || [])[0] && facet.total[0].count) || 0,
      },
    };

    const totalPages = Math.max(1, Math.ceil(total / limit));
    res.json({
      summary,
      orders: (orders || []).map(toPaymentRow),
      page,
      totalPages,
      total,
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/admin/payments/:id — main-admin-only.
 *
 * The row fields plus the both-sides delivery-confirmation timestamps
 * (stored on the order), refundAmount / prevPaymentStatus (stored on
 * the order), and the trail timestamps from AuditLog (null when no
 * audit row exists — see the file header; never an invented date).
 * 404 ORDER_NOT_FOUND for an unknown id.
 */
async function getAdminPaymentDetail(req, res, next) {
  try {
    if (!req.user || req.user.role !== 'admin') return forbidden(res);

    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ error: { code: 'ORDER_NOT_FOUND', message: 'No order matches that id.' } });
    }

    const entityId = String(order._id || order.id);
    const [paidRow, releasedRow] = await Promise.all([
      AuditLog.findOne({ entityId, action: 'PAYMENT_CONFIRMED' }).sort({ createdAt: -1 }).lean(),
      AuditLog.findOne({ entityId, action: 'PAYMENT_RELEASED' }).sort({ createdAt: -1 }).lean(),
    ]);

    res.json({
      order: {
        ...toPaymentRow(order),
        shopkeeperConfirmedAt: order.shopkeeperConfirmedAt || null,
        supplierConfirmedAt: order.supplierConfirmedAt || null,
        refundAmount: order.refundAmount ?? 0,
        prevPaymentStatus: order.prevPaymentStatus || '',
        trail: {
          paidAt: paidRow ? paidRow.createdAt : null,
          releasedAt: releasedRow ? releasedRow.createdAt : null,
        },
      },
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { listAdminPayments, getAdminPaymentDetail };
