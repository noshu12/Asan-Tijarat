// ADMIN-PAYMENT-PAGES 2026-11-29
'use strict';

// Tests for the admin payment pages (2026-11-29) —
//   GET /api/admin/payments?q=&status=&page=1&limit=20
//   GET /api/admin/payments/:id
//
// Node's built-in runner only — no new dependencies, no MongoDB, no
// network. Run: `npm test` from the Backend folder.
//
// Behaviour under test (read from the code, not assumed):
//   • Main-admin-only: the controller re-checks req.user.role ===
//     'admin' (403 FORBIDDEN otherwise), and no query runs.
//   • Summary math from STORED fields only — escrowTotal /
//     releasedTotal / feesCollected / moneyInTotal are bucketed from
//     the $facet aggregate rows; no 2% is ever computed.
//   • Status filter mapping: held -> held_in_escrow, released ->
//     released/paid, pending -> unpaid/payment_submitted, cancelled ->
//     order status 'cancelled'.
//   • Invalid status / page / limit -> 400 and no query runs.
//   • q searches orderNumber / buyerName / supplierName with a
//     regex-escaped search (mirroring admin.listOrders); an operator
//     object in q never reaches Mongoose.
//   • Detail returns the trail from AuditLog rows (PAYMENT_CONFIRMED
//     -> paidAt, PAYMENT_RELEASED -> releasedAt, none -> null —
//     never an invented date); unknown id -> 404 ORDER_NOT_FOUND.

const test = require('node:test');
const assert = require('node:assert/strict');

const adminPayments = require('../src/controllers/admin-payments.controller');
const Order = require('../src/models/Order');
const AuditLog = require('../src/models/AuditLog');

// --- Response / next fakes (same shape as test/group6.test.js) ------------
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
const originals = {};

test.beforeEach(() => {
  originals.aggregate = Order.aggregate;
  originals.countDocuments = Order.countDocuments;
  originals.find = Order.find;
  originals.findById = Order.findById;
  originals.auditFindOne = AuditLog.findOne;
});
test.afterEach(() => {
  Order.aggregate = originals.aggregate;
  Order.countDocuments = originals.countDocuments;
  Order.find = originals.find;
  Order.findById = originals.findById;
  AuditLog.findOne = originals.auditFindOne;
});

const ADMIN = { _id: '691234567890abcdef123456', role: 'admin' };

function makeListReq(query = {}, ...rest) {
  // rest.length distinguishes "no user passed" (default ADMIN) from
  // an explicitly passed undefined (missing req.user -> 403).
  return { user: rest.length ? rest[0] : ADMIN, query };
}

// --- $facet stub -----------------------------------------------------------
// byPayment rows: one per stored paymentStatus, with the STORED sums.
const FACET_DOC = {
  byPayment: [
    { _id: 'held_in_escrow', amountHeld: 10000, payoutAmount: 0, platformFee: 200, totalAmount: 10000, count: 2 },
    { _id: 'released', amountHeld: 0, payoutAmount: 9800, platformFee: 200, totalAmount: 10000, count: 1 },
    { _id: 'paid', amountHeld: 0, payoutAmount: 4900, platformFee: 100, totalAmount: 5000, count: 1 },
    { _id: 'unpaid', amountHeld: 0, payoutAmount: 0, platformFee: 0, totalAmount: 3000, count: 1 },
    { _id: 'payment_submitted', amountHeld: 0, payoutAmount: 0, platformFee: 0, totalAmount: 7000, count: 1 },
    { _id: 'frozen_dispute', amountHeld: 5000, payoutAmount: 0, platformFee: 0, totalAmount: 4000, count: 1 },
    { _id: 'refunded', amountHeld: 0, payoutAmount: 0, platformFee: 0, totalAmount: 2000, count: 1 },
  ],
  cancelled: [{ count: 1 }],
  total: [{ count: 8 }],
};

function makeOrderRow(overrides = {}) {
  return {
    _id: '691234567890abcdef123460',
    orderNumber: 'AT-2026-004',
    buyerName: 'Ahmed Shop',
    supplierName: 'Bilal Traders',
    items: [
      { productName: 'Sugar 1kg', unitPrice: 500, quantity: 2 },
      { productName: 'Rice 5kg', unitPrice: 1000, quantity: 1 },
    ],
    totalAmount: 2000,
    platformFee: 40,
    payoutAmount: 0,
    amountHeld: 2000,
    paymentStatus: 'held_in_escrow',
    paymentMethod: 'online_advance',
    paymentChannel: 'bank',
    paymentReference: 'TRX-123',
    status: 'confirmed',
    createdAt: new Date('2026-11-29T10:00:00.000Z'),
    updatedAt: new Date('2026-11-29T10:00:00.000Z'),
    ...overrides,
  };
}

// Stubs the list queries; records every call so tests can assert the
// filter / pagination — and that nothing runs on 400 / 403.
function stubList({ rows = [makeOrderRow()], total = 1, facetDoc = FACET_DOC } = {}) {
  const calls = { aggregate: [], countDocuments: [], find: [], skip: [], limit: [] };
  Order.aggregate = async (pipeline) => {
    calls.aggregate.push(pipeline);
    return [facetDoc];
  };
  Order.countDocuments = async (filter) => {
    calls.countDocuments.push(filter);
    return total;
  };
  Order.find = (filter) => {
    calls.find.push(filter);
    return {
      sort: () => ({
        skip: (n) => {
          calls.skip.push(n);
          return {
            limit: (m) => {
              calls.limit.push(m);
              return { select: () => ({ lean: async () => rows }) };
            },
          };
        },
      }),
    };
  };
  return calls;
}

function stubDetail(order, auditRows = {}) {
  const calls = { findById: [], auditFindOne: [] };
  Order.findById = async (id) => {
    calls.findById.push(id);
    return order || null;
  };
  AuditLog.findOne = (filter) => {
    calls.auditFindOne.push(filter);
    return {
      sort: () => ({ lean: async () => auditRows[filter.action] || null }),
    };
  };
  return calls;
}

// --- summary math ----------------------------------------------------------
test('list: summary math comes from STORED fields (held/released/paid/unpaid/cancelled mix)', async () => {
  stubList({ rows: [makeOrderRow()], total: 1 });
  const res = makeRes();
  await adminPayments.listAdminPayments(makeListReq({}), res, makeNext());

  assert.equal(res.statusCode, 200);
  // escrowTotal: amountHeld of held_in_escrow only (frozen_dispute's
  // amountHeld 5000 does NOT count — it is not held_in_escrow).
  assert.equal(res.body.summary.escrowTotal, 10000);
  // releasedTotal: payoutAmount of released (9800) + paid (4900).
  assert.equal(res.body.summary.releasedTotal, 14700);
  // feesCollected: platformFee of released (200) + paid (100) — the
  // stored snapshot, never a computed 2%.
  assert.equal(res.body.summary.feesCollected, 300);
  // moneyInTotal: totalAmount of payment_submitted (7000) +
  // held_in_escrow (10000) + released (10000) + paid (5000) +
  // frozen_dispute (4000). Unpaid (3000) and refunded (2000) excluded.
  assert.equal(res.body.summary.moneyInTotal, 36000);
  assert.deepEqual(res.body.summary.counts, {
    held: 2,
    released: 2,
    pending: 2,
    cancelled: 1,
    total: 8,
  });
  assert.equal(res.body.page, 1);
  assert.equal(res.body.totalPages, 1);
  assert.equal(res.body.total, 1);
});

test('list: rows map the stored fields (first item productName, itemCount)', async () => {
  stubList({ rows: [makeOrderRow()], total: 1 });
  const res = makeRes();
  await adminPayments.listAdminPayments(makeListReq({}), res, makeNext());

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.orders.length, 1);
  const row = res.body.orders[0];
  assert.equal(row.id, '691234567890abcdef123460');
  assert.equal(row.orderNumber, 'AT-2026-004');
  assert.equal(row.buyerName, 'Ahmed Shop');
  assert.equal(row.supplierName, 'Bilal Traders');
  assert.equal(row.productName, 'Sugar 1kg');
  assert.equal(row.itemCount, 2);
  assert.equal(row.totalAmount, 2000);
  assert.equal(row.platformFee, 40);
  assert.equal(row.amountHeld, 2000);
  assert.equal(row.paymentStatus, 'held_in_escrow');
  assert.equal(row.paymentMethod, 'online_advance');
  assert.equal(row.paymentChannel, 'bank');
  assert.equal(row.paymentReference, 'TRX-123');
  assert.equal(row.status, 'confirmed');
});

test('list: empty summary (no orders) is all zeros, not null', async () => {
  stubList({ rows: [], total: 0, facetDoc: { byPayment: [], cancelled: [], total: [] } });
  const res = makeRes();
  await adminPayments.listAdminPayments(makeListReq({}), res, makeNext());

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.summary, {
    escrowTotal: 0,
    releasedTotal: 0,
    feesCollected: 0,
    moneyInTotal: 0,
    counts: { held: 0, released: 0, pending: 0, cancelled: 0, total: 0 },
  });
  assert.deepEqual(res.body.orders, []);
  assert.equal(res.body.totalPages, 1);
});

// --- status filter mapping ---------------------------------------------------
test('list: status filter maps held / released / pending / cancelled to stored filters', async () => {
  const cases = [
    ['held', { paymentStatus: 'held_in_escrow' }],
    ['released', { paymentStatus: { $in: ['released', 'paid'] } }],
    ['pending', { paymentStatus: { $in: ['unpaid', 'payment_submitted'] } }],
    ['cancelled', { status: 'cancelled' }],
  ];
  for (const [status, expectedFilter] of cases) {
    const calls = stubList({ rows: [], total: 0 });
    const res = makeRes();
    await adminPayments.listAdminPayments(makeListReq({ status }), res, makeNext());
    assert.equal(res.statusCode, 200, `status=${status}`);
    assert.deepEqual(calls.find[0], expectedFilter, `status=${status}`);
    assert.deepEqual(calls.countDocuments[0], expectedFilter, `status=${status}`);
  }
  // 'all' (and no status) applies no payment/status filter at all.
  const calls = stubList({ rows: [], total: 0 });
  const res = makeRes();
  await adminPayments.listAdminPayments(makeListReq({ status: 'all' }), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.find[0], {});
});

test('list: q searches orderNumber / buyerName / supplierName with an escaped regex', async () => {
  const calls = stubList({ rows: [], total: 0 });
  const res = makeRes();
  await adminPayments.listAdminPayments(makeListReq({ q: 'AT-2026 (x)' }), res, makeNext());
  assert.equal(res.statusCode, 200);
  const or = calls.find[0].$or;
  assert.equal(or.length, 3);
  assert.deepEqual(
    or.map((c) => Object.keys(c)[0]),
    ['orderNumber', 'buyerName', 'supplierName']
  );
  // The regex metacharacters are escaped — the raw text can never
  // become a pattern: '(x)' stays literal.
  assert.equal(or[0].orderNumber.source, 'AT-2026 \\(x\\)');
  assert.equal(or[0].orderNumber.flags, 'i');
});

test('list: operator object in q never reaches Mongoose (treated as no search)', async () => {
  const calls = stubList({ rows: [], total: 0 });
  const res = makeRes();
  await adminPayments.listAdminPayments(makeListReq({ q: { $ne: 'x' } }), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(calls.find[0].$or, undefined);
});

test('list: pagination defaults to page 1 / limit 20 and honours page + limit', async () => {
  const calls = stubList({ rows: [], total: 45 });
  const res = makeRes();
  await adminPayments.listAdminPayments(makeListReq({ page: '2', limit: '10' }), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.page, 2);
  assert.equal(res.body.totalPages, 5);
  assert.equal(res.body.total, 45);
  assert.deepEqual(calls.skip, [10]);
  assert.deepEqual(calls.limit, [10]);

  const calls2 = stubList({ rows: [], total: 0 });
  const res2 = makeRes();
  await adminPayments.listAdminPayments(makeListReq({}), res2, makeNext());
  assert.equal(res2.statusCode, 200);
  assert.deepEqual(calls2.skip, [0]);
  assert.deepEqual(calls2.limit, [20]);
});

// --- validation: 400 and no query runs ---------------------------------------
test('list: invalid status / page / limit → 400 and no query runs', async () => {
  const guard = () => {
    throw new Error('no query must run on invalid input');
  };
  Order.aggregate = guard;
  Order.countDocuments = guard;
  Order.find = guard;
  const badQueries = [
    { status: 'bogus' },
    { status: { $ne: 'held' } },
    { page: '0' },
    { page: '1.5' },
    { page: 'abc' },
    { page: { $ne: '1' } },
    { limit: '0' },
    { limit: '101' },
    { limit: 'abc' },
  ];
  for (const query of badQueries) {
    const res = makeRes();
    const next = makeNext();
    await adminPayments.listAdminPayments(makeListReq(query), res, next);
    assert.equal(res.statusCode, 400, `query=${JSON.stringify(query)}`);
    assert.ok(res.body.error && res.body.error.code, `query=${JSON.stringify(query)}`);
    assert.equal(next.calls.length, 0);
  }
});

// --- role guard: 403 and no query runs ---------------------------------------
test('list: non-admin → 403 FORBIDDEN and no query runs', async () => {
  const guard = () => {
    throw new Error('no query must run for a non-admin');
  };
  Order.aggregate = guard;
  Order.countDocuments = guard;
  Order.find = guard;
  for (const user of [
    { _id: '691234567890abcdef123457', role: 'subadmin' },
    { _id: '691234567890abcdef123458', role: 'shopkeeper' },
    { _id: '691234567890abcdef123459', role: 'supplier' },
    undefined,
  ]) {
    const res = makeRes();
    const next = makeNext();
    await adminPayments.listAdminPayments(makeListReq({}, user), res, next);
    assert.equal(res.statusCode, 403, `user=${JSON.stringify(user)}`);
    assert.deepEqual(res.body, {
      error: { code: 'FORBIDDEN', message: 'Admin payment pages are only available to the main admin.' },
    });
    assert.equal(next.calls.length, 0);
  }
});

// --- detail ------------------------------------------------------------------
test('detail: returns the row fields plus the AuditLog trail timestamps', async () => {
  const paidAt = new Date('2026-11-29T11:00:00.000Z');
  const releasedAt = new Date('2026-11-29T12:00:00.000Z');
  const order = makeOrderRow({
    shopkeeperConfirmedAt: new Date('2026-11-29T11:30:00.000Z'),
    supplierConfirmedAt: new Date('2026-11-29T11:45:00.000Z'),
    refundAmount: 0,
    prevPaymentStatus: 'frozen_dispute',
    paymentStatus: 'released',
    payoutAmount: 1960,
    amountHeld: 0,
  });
  const calls = stubDetail(order, {
    PAYMENT_CONFIRMED: { createdAt: paidAt },
    PAYMENT_RELEASED: { createdAt: releasedAt },
  });
  const res = makeRes();
  await adminPayments.getAdminPaymentDetail(
    { user: ADMIN, params: { id: '691234567890abcdef123460' } },
    res,
    makeNext()
  );

  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.findById, ['691234567890abcdef123460']);
  // The trail queries the LATEST audit row for this order id, per action.
  assert.deepEqual(calls.auditFindOne, [
    { entityId: '691234567890abcdef123460', action: 'PAYMENT_CONFIRMED' },
    { entityId: '691234567890abcdef123460', action: 'PAYMENT_RELEASED' },
  ]);
  const detail = res.body.order;
  assert.equal(detail.orderNumber, 'AT-2026-004');
  assert.equal(detail.productName, 'Sugar 1kg');
  assert.equal(detail.itemCount, 2);
  assert.equal(detail.payoutAmount, 1960);
  assert.equal(detail.refundAmount, 0);
  assert.equal(detail.prevPaymentStatus, 'frozen_dispute');
  assert.equal(detail.shopkeeperConfirmedAt.toISOString(), '2026-11-29T11:30:00.000Z');
  assert.equal(detail.supplierConfirmedAt.toISOString(), '2026-11-29T11:45:00.000Z');
  assert.equal(detail.trail.paidAt.toISOString(), '2026-11-29T11:00:00.000Z');
  assert.equal(detail.trail.releasedAt.toISOString(), '2026-11-29T12:00:00.000Z');
});

test('detail: no AuditLog rows → trail timestamps are null, never invented', async () => {
  stubDetail(makeOrderRow(), {});
  const res = makeRes();
  await adminPayments.getAdminPaymentDetail(
    { user: ADMIN, params: { id: '691234567890abcdef123460' } },
    res,
    makeNext()
  );

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.order.trail.paidAt, null);
  assert.equal(res.body.order.trail.releasedAt, null);
});

test('detail: unknown id → 404 ORDER_NOT_FOUND and no AuditLog query runs', async () => {
  const calls = stubDetail(null, {});
  const res = makeRes();
  const next = makeNext();
  await adminPayments.getAdminPaymentDetail(
    { user: ADMIN, params: { id: '691234567890abcdef123499' } },
    res,
    next
  );

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, {
    error: { code: 'ORDER_NOT_FOUND', message: 'No order matches that id.' },
  });
  assert.equal(calls.auditFindOne.length, 0);
  assert.equal(next.calls.length, 0);
});

test('detail: non-admin → 403 FORBIDDEN and no query runs', async () => {
  Order.findById = () => {
    throw new Error('no query must run for a non-admin');
  };
  AuditLog.findOne = () => {
    throw new Error('no query must run for a non-admin');
  };
  const res = makeRes();
  const next = makeNext();
  await adminPayments.getAdminPaymentDetail(
    { user: { _id: '691234567890abcdef123457', role: 'subadmin' }, params: { id: '691234567890abcdef123460' } },
    res,
    next
  );

  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.body, {
    error: { code: 'FORBIDDEN', message: 'Admin payment pages are only available to the main admin.' },
  });
  assert.equal(next.calls.length, 0);
});
