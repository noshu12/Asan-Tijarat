// ────────────────────────────────────────────────────────────
//  Analytics — real numbers from real orders (no mock data).
//
//  GET /api/analytics/supplier    (supplier only)
//  GET /api/analytics/supplier/revenue?range=7|14|30  (supplier only)
//  GET /api/analytics/shopkeeper  (shopkeeper only)
//
//  Both endpoints scope to the signed-in user server-side, so a user can
//  never see another account's numbers. Cancelled orders are excluded from
//  every money/quantity total — a cancelled order is not a sale.
//
//  Batch 19 (Round-5 audit H1) — these endpoints used to load the WHOLE
//  order history into Node (Order.find({ party }).lean(), no limit, no
//  date filter, no projection) and filter/group/sum in JS. Memory, CPU
//  and response size grew with every order, while the 14-day daily
//  buckets only ever needed 14 days of data. Everything is now
//  aggregated in Mongo — three small pipelines per endpoint, each
//  returning a handful of rows; no order document is ever loaded:
//    1. totals:    all-time counts + sums, grouped by status
//                  (totalOrders / ordersByStatus / revenueTotal /
//                  revenueDelivered keep their old all-time meaning)
//    2. top list:  top 5 products (supplier) / suppliers (shopkeeper),
//                  live orders only, grouped + sorted in Mongo
//    3. daily:     live orders from the last 14 days only, grouped by
//                  UTC calendar day — the daily buckets still need
//                  zero-filling in JS (a day with no orders has no row),
//                  so the dayBuckets() loop below is KEPT as-is; only
//                  its input changed (aggregated rows, not orders).
//  Batch 22 (Round-5 audit h-L4) finished the dedupe: both handlers
//  now call the shared bucketDaily() helper (dayBuckets + row-map +
//  fillDaily) instead of repeating that call.
// ────────────────────────────────────────────────────────────
const mongoose = require('mongoose');
const Order = require('../models/Order');
const { queryString } = require('../utils/safeQuery');

const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_DAYS = 14;

/** Midnight-aligned (UTC) day buckets for the last WINDOW_DAYS days, oldest first.
 * UTC, not local midnight: Mongo's $dateToString groups by UTC day, and the
 * bucket dates are formatted with toISOString() (UTC). Using local midnight
 * here shifted every bucket a day back in any non-UTC timezone (e.g. PKT),
 * so today's UTC bucket was missing and today's sales were dropped. */
function dayBuckets() {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const buckets = [];
  for (let i = WINDOW_DAYS - 1; i >= 0; i--) {
    const d = new Date(utcMidnight - i * DAY_MS);
    buckets.push({ date: d.toISOString().slice(0, 10), revenue: 0, orders: 0 });
  }
  return buckets;
}

/** Start of the 14-day window (UTC midnight, 13 days ago) — the daily $match. */
function windowStart() {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(utcMidnight - (WINDOW_DAYS - 1) * DAY_MS);
}

// GROUP5-SHOPKEEPER-FIX 2026-11-29 — range-parameterised versions of
// dayBuckets()/windowStart() for the shopkeeper spending endpoint
// (7/14/30 days; the 14-day helpers above stay untouched for
// getShopkeeperAnalytics, whose dailySpent response shape must not
// change). Same UTC-midnight rule: buckets oldest first, zero-filled.
function dayBucketsFor(range) {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const buckets = [];
  for (let i = range - 1; i >= 0; i--) {
    const d = new Date(utcMidnight - i * DAY_MS);
    buckets.push({ date: d.toISOString().slice(0, 10), spent: 0, orders: 0 });
  }
  return buckets;
}

function windowStartFor(range) {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(utcMidnight - (range - 1) * DAY_MS);
}

// Revenue buckets for the supplier revenue endpoint (same UTC-midnight
// rule as dayBucketsFor above, but the value key is `revenue` — the
// supplier shape mirrors getSupplierAnalytics' dailyRevenue, while the
// shopkeeper spending endpoint uses `spent`).
function dayBucketsRevenueFor(range) {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const buckets = [];
  for (let i = range - 1; i >= 0; i--) {
    const d = new Date(utcMidnight - i * DAY_MS);
    buckets.push({ date: d.toISOString().slice(0, 10), revenue: 0, orders: 0 });
  }
  return buckets;
}

/** Fills the zero-filled day buckets from one aggregated row per day. */
function fillDaily(daily, rows) {
  const index = new Map(daily.map((b, i) => [b.date, i]));
  for (const row of rows || []) {
    const i = index.get(row.date);
    if (i === undefined) continue;
    daily[i].revenue += row.revenue || 0;
    daily[i].orders += row.orders || 0;
  }
  return daily;
}

/**
 * Builds the 14-day daily-bucket series from the daily pipeline's rows.
 * Batch 22 (Round-5 audit h-L4) — both handlers used to repeat the same
 * dayBuckets() + row-map + fillDaily() call; the loop now lives here.
 * (Batch 19 had already shared the fill loop itself as fillDaily —
 * this finishes the dedupe it left for Batch 22.)
 */
function bucketDaily(rows) {
  return fillDaily(
    dayBuckets(),
    (rows || []).map((r) => ({ date: r._id, revenue: r.revenue, orders: r.orders }))
  );
}

/**
 * GET /api/analytics/supplier
 * The signed-in supplier's sales summary: revenue, order breakdown,
 * top products by revenue, and daily revenue for the last 14 days.
 */
async function getSupplierAnalytics(req, res, next) {
  try {
    if (req.user.role !== 'supplier') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Supplier analytics are only available to suppliers.' },
      });
    }

    const supplierId = new mongoose.Types.ObjectId(req.user._id);
    const start = windowStart();

    const [totals, topProducts, dailyRows] = await Promise.all([
      // All-time totals, grouped by status in Mongo.
      Order.aggregate([
        { $match: { supplierId } },
        {
          $group: {
            _id: '$status',
            orders: { $sum: 1 },
            revenue: { $sum: '$totalAmount' },
          },
        },
      ]),
      // Top 5 products by revenue, live orders only, grouped in Mongo.
      Order.aggregate([
        { $match: { supplierId, status: { $ne: 'cancelled' } } },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.productId',
            productName: { $first: '$items.productName' },
            quantity: { $sum: '$items.quantity' },
            revenue: { $sum: { $multiply: ['$items.unitPrice', '$items.quantity'] } },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 5 },
      ]),
      // Daily revenue for the last 14 days only — older orders never load.
      Order.aggregate([
        { $match: { supplierId, status: { $ne: 'cancelled' }, createdAt: { $gte: start } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            revenue: { $sum: '$totalAmount' },
            orders: { $sum: 1 },
          },
        },
      ]),
    ]);

    const ordersByStatus = {};
    let totalOrders = 0;
    let revenueTotal = 0;
    let revenueDelivered = 0;
    for (const row of totals) {
      ordersByStatus[row._id] = row.orders;
      totalOrders += row.orders;
      if (row._id !== 'cancelled') revenueTotal += row.revenue || 0;
      if (row._id === 'delivered') revenueDelivered += row.revenue || 0;
    }

    res.json({
      totalOrders,
      ordersByStatus,
      revenueTotal,
      revenueDelivered,
      topProducts: (topProducts || []).map((p) => ({
        productId: String(p._id),
        productName: p.productName || 'Product',
        quantity: p.quantity || 0,
        revenue: p.revenue || 0,
      })),
      dailyRevenue: bucketDaily(dailyRows),
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/analytics/shopkeeper
 * The signed-in shopkeeper's spending summary: total spent, order
 * breakdown, top suppliers by spend, and daily spend for the last 14 days.
 */
async function getShopkeeperAnalytics(req, res, next) {
  try {
    if (req.user.role !== 'shopkeeper') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Shopkeeper analytics are only available to shopkeepers.' },
      });
    }

    const buyerId = new mongoose.Types.ObjectId(req.user._id);
    const start = windowStart();

    const [totals, topSuppliers, dailyRows] = await Promise.all([
      // All-time totals, grouped by status in Mongo.
      Order.aggregate([
        { $match: { buyerId } },
        {
          $group: {
            _id: '$status',
            orders: { $sum: 1 },
            spent: { $sum: '$totalAmount' },
          },
        },
      ]),
      // Top 5 suppliers by spend, live orders only, grouped in Mongo.
      Order.aggregate([
        { $match: { buyerId, status: { $ne: 'cancelled' } } },
        {
          $group: {
            _id: '$supplierId',
            supplierName: { $first: '$supplierName' },
            orders: { $sum: 1 },
            spent: { $sum: '$totalAmount' },
          },
        },
        { $sort: { spent: -1 } },
        { $limit: 5 },
      ]),
      // Daily spend for the last 14 days only — older orders never load.
      Order.aggregate([
        { $match: { buyerId, status: { $ne: 'cancelled' }, createdAt: { $gte: start } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            revenue: { $sum: '$totalAmount' },
            orders: { $sum: 1 },
          },
        },
      ]),
    ]);

    const ordersByStatus = {};
    let totalOrders = 0;
    let spentTotal = 0;
    let spentDelivered = 0;
    for (const row of totals) {
      ordersByStatus[row._id] = row.orders;
      totalOrders += row.orders;
      if (row._id !== 'cancelled') spentTotal += row.spent || 0;
      if (row._id === 'delivered') spentDelivered += row.spent || 0;
    }

    res.json({
      totalOrders,
      ordersByStatus,
      spentTotal,
      spentDelivered,
      topSuppliers: (topSuppliers || []).map((s) => ({
        supplierId: String(s._id),
        supplierName: s.supplierName || 'Supplier',
        orders: s.orders || 0,
        spent: s.spent || 0,
      })),
      dailySpent: bucketDaily(dailyRows),
    });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/analytics/shopkeeper/spending?range=7|14|30
 * Daily spend for the signed-in shopkeeper's dashboard/analytics
 * charts, plus the previous-period total for the vs-previous-period
 * comparison. Modelled on the admin getTradeVolume
 * (Backend/src/controllers/admin.controller.js): per-day points
 * { date, spent, orders }, oldest first, zero-filled, UTC calendar
 * days; prevTotal is the same non-cancelled $totalAmount sum over the
 * previous equal-length period [start - range days, start).
 * Shopkeeper-scoped: BOTH pipelines match buyerId = the signed-in
 * user, so another shopkeeper's orders can never leak in. Cancelled
 * orders contribute 0 (same $ne 'cancelled' definition as
 * getShopkeeperAnalytics). range defaults to 7; anything else → 400
 * INVALID_RANGE and no query runs.
 */
async function getShopkeeperSpending(req, res, next) {
  try {
    if (req.user.role !== 'shopkeeper') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Shopkeeper spending is only available to shopkeepers.' },
      });
    }

    // Batch 17 (L1) — raw req.query values never reach Mongoose:
    // queryString() rejects operator objects (?range[$ne]=7) with null.
    const rangeRaw = queryString(req.query.range);
    const range = rangeRaw === undefined ? 7 : Number(rangeRaw);
    if (rangeRaw === null || !Number.isInteger(range) || ![7, 14, 30].includes(range)) {
      return res.status(400).json({
        error: { code: 'INVALID_RANGE', message: 'range must be 7, 14 or 30.' },
      });
    }

    const buyerId = new mongoose.Types.ObjectId(req.user._id);
    const now = new Date();
    const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const start = windowStartFor(range);
    const prevStart = new Date(utcMidnight - (2 * range - 1) * DAY_MS);

    const [rows, prevAgg] = await Promise.all([
      Order.aggregate([
        { $match: { buyerId, status: { $ne: 'cancelled' }, createdAt: { $gte: start } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            spent: { $sum: '$totalAmount' },
            orders: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      // Previous-period total spend — same shopkeeper, same
      // non-cancelled definition, no day grouping needed.
      Order.aggregate([
        { $match: { buyerId, status: { $ne: 'cancelled' }, createdAt: { $gte: prevStart, $lt: start } } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
    ]);
    const prevTotal = (prevAgg[0] && prevAgg[0].total) || 0;

    // Zero-fill: a day with no orders has no aggregate row, so every
    // day in the window is seeded first (oldest first), then filled
    // from the rows — same fillDaily() idea as bucketDaily() above.
    const points = dayBucketsFor(range);
    const index = new Map(points.map((p, i) => [p.date, i]));
    for (const row of rows || []) {
      const i = index.get(row._id);
      if (i === undefined) continue;
      points[i].spent += row.spent || 0;
      points[i].orders += row.orders || 0;
    }

    res.json({ range, prevTotal, points });
  } catch (err) {
    next(err);
  }
}

/**
 * GET /api/analytics/supplier/revenue?range=7|14|30
 * Daily revenue for the signed-in supplier's dashboard/analytics
 * charts, plus the previous-period total for the vs-previous-period
 * comparison. Modelled on getShopkeeperSpending (Group 5) and the
 * admin getTradeVolume: per-day points { date, revenue, orders },
 * oldest first, zero-filled, UTC calendar days; prevTotal is the same
 * non-cancelled $totalAmount sum over the previous equal-length
 * period [start - range days, start). Supplier-scoped: BOTH pipelines
 * match supplierId = the signed-in user, so another supplier's orders
 * can never leak in. Cancelled orders contribute 0 (same $ne
 * 'cancelled' definition as getSupplierAnalytics). range defaults to
 * 14 (the old "Last 14 Days" view); anything else → 400 INVALID_RANGE
 * and no query runs. getSupplierAnalytics itself is untouched.
 */
// GROUP6-SUPPLIER-FIX 2026-11-29
async function getSupplierRevenue(req, res, next) {
  try {
    if (req.user.role !== 'supplier') {
      return res.status(403).json({
        error: { code: 'FORBIDDEN', message: 'Supplier revenue is only available to suppliers.' },
      });
    }

    // Batch 17 (L1) — raw req.query values never reach Mongoose:
    // queryString() rejects operator objects (?range[$ne]=7) with null.
    const rangeRaw = queryString(req.query.range);
    const range = rangeRaw === undefined ? 14 : Number(rangeRaw);
    if (rangeRaw === null || !Number.isInteger(range) || ![7, 14, 30].includes(range)) {
      return res.status(400).json({
        error: { code: 'INVALID_RANGE', message: 'range must be 7, 14 or 30.' },
      });
    }

    const supplierId = new mongoose.Types.ObjectId(req.user._id);
    const now = new Date();
    const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const start = windowStartFor(range);
    const prevStart = new Date(utcMidnight - (2 * range - 1) * DAY_MS);

    const [rows, prevAgg] = await Promise.all([
      Order.aggregate([
        { $match: { supplierId, status: { $ne: 'cancelled' }, createdAt: { $gte: start } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            revenue: { $sum: '$totalAmount' },
            orders: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      // Previous-period total revenue — same supplier, same
      // non-cancelled definition, no day grouping needed.
      Order.aggregate([
        { $match: { supplierId, status: { $ne: 'cancelled' }, createdAt: { $gte: prevStart, $lt: start } } },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
    ]);
    const prevTotal = (prevAgg[0] && prevAgg[0].total) || 0;

    // Zero-fill: a day with no orders has no aggregate row, so every
    // day in the window is seeded first (oldest first), then filled
    // from the rows — same idea as bucketDaily() above.
    const points = dayBucketsRevenueFor(range);
    const index = new Map(points.map((p, i) => [p.date, i]));
    for (const row of rows || []) {
      const i = index.get(row._id);
      if (i === undefined) continue;
      points[i].revenue += row.revenue || 0;
      points[i].orders += row.orders || 0;
    }

    res.json({ range, prevTotal, points });
  } catch (err) {
    next(err);
  }
}

module.exports = { getSupplierAnalytics, getShopkeeperAnalytics, getShopkeeperSpending, getSupplierRevenue };
