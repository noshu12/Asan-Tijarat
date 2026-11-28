'use strict';

// GROUP5-SHOPKEEPER-FIX 2026-11-29

// Tests for Group 5 (2026-11-29) — GET /api/analytics/shopkeeper/spending.
//
// Node's built-in runner only — no new dependencies, no MongoDB, no
// network. Run: `npm test` from the Backend folder.
//
// Behaviour under test (read from the code, not assumed):
//   • GET /api/analytics/shopkeeper/spending?range=7|14|30 returns
//     { range, prevTotal,
//       points: [{ date: 'YYYY-MM-DD', spent, orders }] },
//     one point per day in the window, oldest first, zero-filled.
//   • Shopkeeper-scoped: BOTH pipelines $match buyerId = the signed-in
//     shopkeeper's id, so another shopkeeper's orders can never leak
//     in (the $match is asserted, not just the response — the stubbed
//     rows cannot prove exclusion on their own).
//   • Spend definition matches getShopkeeperAnalytics: NON-CANCELLED
//     orders only (status $ne 'cancelled'), $totalAmount summed per
//     UTC calendar day ($dateToString '%Y-%m-%d'), window starts at UTC
//     midnight (range - 1) days ago.
//   • prevTotal is the same non-cancelled $totalAmount sum over the
//     PREVIOUS equal-length period: [start - range days, start).
//   • range defaults to 7; anything else (non-numeric, other numbers,
//     an operator object) → 400 INVALID_RANGE, and no query runs.
//   • Non-shopkeepers get 403 FORBIDDEN and no query runs (the route
//     also sits behind protect(), but the controller re-checks the
//     role, like getShopkeeperAnalytics does).
//   • getShopkeeperAnalytics is untouched: its response shape
//     (dailySpent with { date, revenue, orders }, 14 days) still holds.

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const analyticsController = require('../src/controllers/analytics.controller');
const Order = require('../src/models/Order');

// --- Response / next fakes (same shape as test/group3.test.js) ------------
function makeRes() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function makeNext() {
  const calls = [];
  const next = (err) => calls.push(err);
  next.calls = calls;
  return next;
}

// --- Stub save / restore ---------------------------------------------------
let originalAggregate;

test.beforeEach(() => {
  originalAggregate = Order.aggregate;
});
test.afterEach(() => {
  Order.aggregate = originalAggregate;
});

// Two distinct shopkeeper ids — the "other" shopkeeper's orders must
// never match the buyerId filter.
const SHOPKEEPER_ID = '691234567890abcdef123456';
const OTHER_SHOPKEEPER_ID = '691234567890abcdef123457';

function makeReq(range) {
  return {
    user: { _id: SHOPKEEPER_ID, role: 'shopkeeper' },
    query: range === undefined ? {} : { range },
  };
}

// Expected UTC-midnight bucket dates for a `range` window, oldest first.
function expectedDates(range) {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dates = [];
  for (let i = range - 1; i >= 0; i--) {
    dates.push(new Date(utcMidnight - i * DAY_MS).toISOString().slice(0, 10));
  }
  return dates;
}

function utcMidnightMs() {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

// The daily pipeline groups by $dateToString; the prev-total pipeline
// groups by _id: null. Route stubbed rows to the right call.
function stubAggregates({ dailyRows = [], prevTotal = 0 } = {}) {
  const pipelines = [];
  Order.aggregate = async (pipeline) => {
    pipelines.push(pipeline);
    const isDaily = pipeline.some(
      (s) => s.$group && s.$group._id && typeof s.$group._id === 'object' && s.$group._id.$dateToString
    );
    if (isDaily) return dailyRows;
    return prevTotal === 0 ? [] : [{ _id: null, total: prevTotal }];
  };
  return pipelines;
}

// --- range validation ------------------------------------------------------
test('shopkeeper spending: range defaults to 7 and returns 7 zero-filled points', async () => {
  stubAggregates();
  const res = makeRes();
  await analyticsController.getShopkeeperSpending(makeReq(undefined), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.range, 7);
  assert.equal(res.body.prevTotal, 0);
  assert.equal(res.body.points.length, 7);
  assert.deepEqual(
    res.body.points.map((p) => p.date),
    expectedDates(7)
  );
  assert.ok(res.body.points.every((p) => p.spent === 0 && p.orders === 0));
});

test('shopkeeper spending: range=14 and range=30 return 14 / 30 points', async () => {
  stubAggregates();
  for (const range of [14, 30]) {
    const res = makeRes();
    await analyticsController.getShopkeeperSpending(makeReq(String(range)), res, makeNext());
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.range, range);
    assert.equal(res.body.points.length, range);
    assert.deepEqual(
      res.body.points.map((p) => p.date),
      expectedDates(range)
    );
  }
});

test('shopkeeper spending: invalid range → 400 INVALID_RANGE and no query runs', async () => {
  Order.aggregate = async () => {
    throw new Error('Order.aggregate must never run on invalid range');
  };
  // 90 is valid for the ADMIN trade-volume endpoint but NOT here.
  const badValues = ['90', '14.5', '0', 'abc', '7.5', { $ne: '7' }, ['7', '14']];
  for (const range of badValues) {
    const res = makeRes();
    const next = makeNext();
    await analyticsController.getShopkeeperSpending(makeReq(range), res, next);
    assert.equal(res.statusCode, 400, `range=${JSON.stringify(range)}`);
    assert.deepEqual(res.body, {
      error: { code: 'INVALID_RANGE', message: 'range must be 7, 14 or 30.' },
    });
    assert.equal(next.calls.length, 0);
  }
});

// --- role guard ------------------------------------------------------------
test('shopkeeper spending: non-shopkeeper → 403 FORBIDDEN and no query runs', async () => {
  Order.aggregate = async () => {
    throw new Error('Order.aggregate must never run for a non-shopkeeper');
  };
  for (const role of ['supplier', 'admin', 'subadmin']) {
    const res = makeRes();
    const next = makeNext();
    await analyticsController.getShopkeeperSpending(
      { user: { _id: SHOPKEEPER_ID, role }, query: {} },
      res,
      next
    );
    assert.equal(res.statusCode, 403, `role=${role}`);
    assert.deepEqual(res.body, {
      error: { code: 'FORBIDDEN', message: 'Shopkeeper spending is only available to shopkeepers.' },
    });
    assert.equal(next.calls.length, 0);
  }
});

// --- aggregation + zero-fill + scoping --------------------------------------
test('shopkeeper spending: pipeline is buyerId-scoped, excludes cancelled orders, fills only real rows', async () => {
  const today = expectedDates(7)[6];
  const threeDaysAgo = expectedDates(7)[3];
  const pipelines = stubAggregates({
    dailyRows: [
      { _id: threeDaysAgo, spent: 4500, orders: 2 },
      { _id: today, spent: 1200, orders: 1 },
    ],
    prevTotal: 9000,
  });
  const res = makeRes();
  await analyticsController.getShopkeeperSpending(makeReq('7'), res, makeNext());

  // Two pipelines: daily buckets + previous-period total.
  assert.equal(pipelines.length, 2);
  const daily = pipelines.find((p) =>
    p.some((s) => s.$group && s.$group._id && typeof s.$group._id === 'object')
  );
  const prev = pipelines.find((p) => p !== daily);

  // Daily: the getShopkeeperAnalytics spend definition — this
  // shopkeeper's NON-CANCELLED orders only, windowed on createdAt,
  // grouped by UTC calendar day.
  const DAY_MS = 24 * 60 * 60 * 1000;
  const match = daily.find((s) => s.$match);
  assert.deepEqual(match.$match.buyerId, new mongoose.Types.ObjectId(SHOPKEEPER_ID));
  assert.notDeepEqual(match.$match.buyerId, new mongoose.Types.ObjectId(OTHER_SHOPKEEPER_ID));
  assert.deepEqual(match.$match.status, { $ne: 'cancelled' });
  assert.equal(match.$match.createdAt.$gte.getTime(), utcMidnightMs() - 6 * DAY_MS);
  const group = daily.find((s) => s.$group);
  assert.deepEqual(group.$group._id, { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } });
  assert.deepEqual(group.$group.spent, { $sum: '$totalAmount' });
  assert.deepEqual(group.$group.orders, { $sum: 1 });
  assert.deepEqual(daily.find((s) => s.$sort), { $sort: { _id: 1 } });

  // Previous period: same shopkeeper, same non-cancelled filter, the
  // 7 days before the current window — [midnight - 13 days,
  // midnight - 6 days).
  const prevMatch = prev.find((s) => s.$match);
  assert.deepEqual(prevMatch.$match.buyerId, new mongoose.Types.ObjectId(SHOPKEEPER_ID));
  assert.deepEqual(prevMatch.$match.status, { $ne: 'cancelled' });
  assert.equal(prevMatch.$match.createdAt.$gte.getTime(), utcMidnightMs() - 13 * DAY_MS);
  assert.equal(prevMatch.$match.createdAt.$lt.getTime(), utcMidnightMs() - 6 * DAY_MS);
  assert.deepEqual(prev.find((s) => s.$group).$group, {
    _id: null,
    total: { $sum: '$totalAmount' },
  });

  // Response: prevTotal from the second aggregate; filled rows land
  // on their days; every other day stays zero.
  assert.equal(res.body.range, 7);
  assert.equal(res.body.prevTotal, 9000);
  assert.equal(res.body.points.length, 7);
  assert.deepEqual(res.body.points[3], { date: threeDaysAgo, spent: 4500, orders: 2 });
  assert.deepEqual(res.body.points[6], { date: today, spent: 1200, orders: 1 });
  assert.deepEqual(res.body.points[0], { date: expectedDates(7)[0], spent: 0, orders: 0 });
  assert.deepEqual(res.body.points[1], { date: expectedDates(7)[1], spent: 0, orders: 0 });
});

test('shopkeeper spending: prevTotal is 0 when the previous period has no orders', async () => {
  stubAggregates({ dailyRows: [], prevTotal: 0 });
  const res = makeRes();
  await analyticsController.getShopkeeperSpending(makeReq('14'), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.prevTotal, 0);
});

test('shopkeeper spending: all-zero period returns a flat zero-filled series', async () => {
  stubAggregates({ dailyRows: [], prevTotal: 0 });
  const res = makeRes();
  await analyticsController.getShopkeeperSpending(makeReq('30'), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.points.length, 30);
  assert.ok(res.body.points.every((p) => p.spent === 0 && p.orders === 0));
  assert.deepEqual(
    res.body.points.map((p) => p.date),
    expectedDates(30)
  );
});

// --- getShopkeeperAnalytics untouched ---------------------------------------
test('shopkeeper analytics: existing endpoint shape unchanged (dailySpent, 14 days)', async () => {
  // getShopkeeperAnalytics runs THREE aggregates (totals, top
  // suppliers, daily) — stub by pipeline shape, like group3.test.js
  // does for the admin endpoints.
  Order.aggregate = async (pipeline) => {
    const isDaily = pipeline.some(
      (s) => s.$group && s.$group._id && typeof s.$group._id === 'object' && s.$group._id.$dateToString
    );
    if (isDaily) return [];
    if (pipeline.some((s) => s.$unwind)) return [];
    return [];
  };
  const res = makeRes();
  await analyticsController.getShopkeeperAnalytics(makeReq(undefined), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.totalOrders, 0);
  assert.equal(res.body.spentTotal, 0);
  assert.equal(res.body.spentDelivered, 0);
  assert.deepEqual(res.body.topSuppliers, []);
  assert.equal(res.body.dailySpent.length, 14);
  assert.deepEqual(
    res.body.dailySpent.map((p) => p.date),
    expectedDates(14)
  );
  assert.ok(res.body.dailySpent.every((p) => p.revenue === 0 && p.orders === 0));
});
