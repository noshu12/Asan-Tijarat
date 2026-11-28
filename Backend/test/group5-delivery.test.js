// GROUP5-SHOPKEEPER-FIX 2026-11-29
'use strict';

// Tests for the Group 5 shopkeeper payment/delivery wiring
// (Backend/src/controllers/payment.controller.js).
//
// Node's built-in runner only — no new dependencies, no MongoDB,
// no network. Run: `npm test` from the Backend folder.
//
// Behaviour under test (read from the code, not assumed):
//   • submitSavedPayment — NEW Group 5 endpoint (POST
//     /api/orders/:id/payment-saved-method): a shopkeeper confirms
//     payment with a SAVED method label (no trx reference, no channel
//     select, no gateway). It records the payment as SUBMITTED through
//     the EXISTING submit/confirm flow — unpaid → payment_submitted,
//     reference stored as "Saved method: <label>" — and the admin's
//     existing confirm-payment endpoint is unchanged. No new payment
//     status is invented.
//   • Its guards mirror submitPaymentReference exactly: buyer only,
//     no open dispute, unpaid only, not cancelled, at-delivery money
//     only once the order is delivered; label required (max 200 chars).
//   • confirmDeliveryReceipt (REWORKED 2026-11-29, ADMIN-ORDERS-
//     SLIDEOVER) — the slide-over's Confirm Delivery button calls it:
//     delivered + advance + escrow held → it now RECORDS ONLY the
//     shopkeeper's side (shopkeeperConfirmedAt) and does NOT release
//     the escrow. The payment releases only when BOTH sides confirmed
//     AND the admin approves it (see Backend/test/admin-release.test.js).
//     The Batch 18 M4 gate was REMOVED by the user's decision
//     (2026-11-29 01:47): "han image upload ni hogi" — no photo is
//     required anywhere in the confirm flow. The photo upload stays as
//     OPTIONAL evidence (dispute reasons 9-11), never a gate.
//     A second call by the shopkeeper returns 200 with
//     the order unchanged (the count stays 1 — one side can never make
//     it 2 by tapping twice).
//
// The Order/Dispute models are stubbed per test with in-memory stores
// (same pattern as Backend/test/batch18.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');

const paymentController = require('../src/controllers/payment.controller');
const Order = require('../src/models/Order');
const Dispute = require('../src/models/Dispute');
const Notification = require('../src/models/Notification');
const User = require('../src/models/User');

// --- Users ---------------------------------------------------------------
const buyer = { _id: 'buyer1', name: 'Shopkeeper', email: 'shop@example.com', role: 'shopkeeper' };
const supplier = { _id: 'supplier1', name: 'Supplier', email: 'sup@example.com', role: 'supplier' };

// --- Fake docs + stores --------------------------------------------------
function makeDoc(fields) {
  const doc = { ...fields };
  doc.savedCount = 0;
  doc.save = async function () { this.savedCount += 1; };
  doc.toObject = function () {
    const out = {};
    for (const [k, v] of Object.entries(this)) {
      if (typeof v !== 'function' && k !== 'savedCount') out[k] = v;
    }
    return out;
  };
  return doc;
}

/** Thenable + .lean(), like Batch 17's stubFindById. */
function queryable(doc) {
  return {
    lean: async () => doc,
    then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
  };
}

let orderStore;
let disputeStore;
let notifications;
let savedFeeEnv;
let originals;

function matchesFilter(doc, filter) {
  for (const [key, cond] of Object.entries(filter)) {
    const val = doc[key];
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      if ('$ne' in cond && String(val) === String(cond.$ne)) return false;
      if ('$in' in cond && !cond.$in.map(String).includes(String(val))) return false;
      if ('$nin' in cond && cond.$nin.map(String).includes(String(val))) return false;
    } else if (String(val) !== String(cond)) {
      return false;
    }
  }
  return true;
}

/** Atomic single-document update over an in-memory Map (batch18 pattern):
 *  filter + $set happen synchronously after one tick, so two concurrent
 *  transitions can never both succeed. */
function makeFindOneAndUpdate(store) {
  return async (filter, update) => {
    await Promise.resolve(); // one tick: concurrent callers interleave HERE
    const doc = [...store.values()].find((d) => matchesFilter(d, filter));
    if (!doc) return null;
    if (update.$set) Object.assign(doc, update.$set);
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) doc[k] = (doc[k] || 0) + v;
    }
    return doc;
  };
}

function installStubs() {
  originals = {
    orderFindById: Order.findById,
    orderFindOneAndUpdate: Order.findOneAndUpdate,
    disputeFindById: Dispute.findById,
    notifCreate: Notification.create,
    userFind: User.find,
  };
  Order.findById = async (id) => orderStore.get(String(id)) || null;
  Order.findOneAndUpdate = makeFindOneAndUpdate(orderStore);
  Dispute.findById = (id) => queryable(disputeStore.get(String(id)) || null);
  Notification.create = async (doc) => {
    const n = { _id: `notif-${notifications.length + 1}`, createdAt: new Date(), ...doc };
    notifications.push(n);
    return n;
  };
  User.find = () => ({ lean: async () => [] });
}

function restoreStubs() {
  Order.findById = originals.orderFindById;
  Order.findOneAndUpdate = originals.orderFindOneAndUpdate;
  Dispute.findById = originals.disputeFindById;
  Notification.create = originals.notifCreate;
  User.find = originals.userFind;
}

test.beforeEach(() => {
  savedFeeEnv = process.env.PLATFORM_FEE_PERCENT;
  process.env.PLATFORM_FEE_PERCENT = '2';
  orderStore = new Map();
  disputeStore = new Map();
  notifications = [];
  installStubs();
});

test.afterEach(() => {
  restoreStubs();
  if (savedFeeEnv === undefined) delete process.env.PLATFORM_FEE_PERCENT;
  else process.env.PLATFORM_FEE_PERCENT = savedFeeEnv;
});

// --- Factories -----------------------------------------------------------
function makeOrder(overrides = {}) {
  const doc = makeDoc({
    _id: 'order1',
    orderNumber: 'AT-2026-001',
    buyerId: 'buyer1',
    buyerName: 'Shopkeeper',
    buyerRole: 'shopkeeper',
    supplierId: 'supplier1',
    supplierName: 'Supplier',
    items: [{ productId: 'prod1', productName: 'Rice', quantity: 2 }],
    subtotal: 10000,
    totalAmount: 10000,
    paymentMethod: 'online_advance',
    paymentChannel: 'bank',
    paymentStatus: 'unpaid',
    paymentReference: '',
    platformFee: 0,
    amountHeld: 0,
    payoutAmount: 0,
    refundAmount: 0,
    prevPaymentStatus: '',
    deliveryProof: undefined,
    disputeId: null,
    status: 'pending',
    ...overrides,
  });
  orderStore.set(String(doc._id), doc);
  return doc;
}

function makeDispute(overrides = {}) {
  const doc = makeDoc({
    _id: 'dispute1',
    orderId: 'order1',
    orderNumber: 'AT-2026-001',
    reason: 'wrong_goods',
    reasonLabel: 'Wrong goods',
    description: 'Wrong item delivered.',
    raisedBy: 'buyer1',
    raisedByRole: 'shopkeeper',
    status: 'open',
    resolution: undefined,
    ...overrides,
  });
  disputeStore.set(String(doc._id), doc);
  return doc;
}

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

function reqFor(user, body = {}) {
  return { params: { id: 'order1' }, body, user };
}

// --- submitSavedPayment: happy paths --------------------------------------
test('saved payment — advance + pending + unpaid submits for admin confirmation (no new status)', async () => {
  const order = makeOrder();
  const res = makeRes();
  const next = makeNext();
  await paymentController.submitSavedPayment(
    reqFor(buyer, { label: 'Card •••• 4242 (Visa)' }),
    res,
    next,
  );
  assert.equal(next.calls.length, 0);
  assert.equal(res.statusCode, 200);
  assert.equal(order.paymentStatus, 'payment_submitted');
  assert.equal(order.paymentReference, 'Saved method: Card •••• 4242 (Visa)');
  assert.equal(order.savedCount, 1);
  // Channel untouched — the saved method is not a bank/Raast/JazzCash channel.
  assert.equal(order.paymentChannel, 'bank');
  // Supplier is notified; the admin notification goes to admins (none stubbed).
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'payment_submitted');
  assert.equal(String(notifications[0].userId), 'supplier1');
});

test('saved payment — at-delivery + delivered + unpaid submits too', async () => {
  const order = makeOrder({ paymentMethod: 'online_at_delivery', status: 'delivered' });
  const res = makeRes();
  await paymentController.submitSavedPayment(
    reqFor(buyer, { label: 'JazzCash 0300-2001005' }),
    res,
    makeNext(),
  );
  assert.equal(res.statusCode, 200);
  assert.equal(order.paymentStatus, 'payment_submitted');
  assert.equal(order.paymentReference, 'Saved method: JazzCash 0300-2001005');
});

// --- submitSavedPayment: guards (mirror submitPaymentReference) ----------
test('saved payment — supplier cannot confirm (ROLE_FORBIDDEN)', async () => {
  makeOrder();
  const res = makeRes();
  await paymentController.submitSavedPayment(
    reqFor(supplier, { label: 'Card •••• 4242 (Visa)' }),
    res,
    makeNext(),
  );
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'ROLE_FORBIDDEN');
});

test('saved payment — already submitted cannot be confirmed again (INVALID_STATE)', async () => {
  makeOrder({ paymentStatus: 'payment_submitted', paymentReference: 'Saved method: Card •••• 4242 (Visa)' });
  const res = makeRes();
  await paymentController.submitSavedPayment(
    reqFor(buyer, { label: 'Card •••• 4242 (Visa)' }),
    res,
    makeNext(),
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'INVALID_STATE');
});

test('saved payment — cancelled order refuses (INVALID_STATE)', async () => {
  makeOrder({ status: 'cancelled' });
  const res = makeRes();
  await paymentController.submitSavedPayment(
    reqFor(buyer, { label: 'Card •••• 4242 (Visa)' }),
    res,
    makeNext(),
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'INVALID_STATE');
});

test('saved payment — at-delivery money refused while still pending (HIGH 1b gate)', async () => {
  makeOrder({ paymentMethod: 'online_at_delivery', status: 'pending' });
  const res = makeRes();
  await paymentController.submitSavedPayment(
    reqFor(buyer, { label: 'Card •••• 4242 (Visa)' }),
    res,
    makeNext(),
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'INVALID_STATE');
});

test('saved payment — open dispute freezes it (DISPUTE_OPEN)', async () => {
  makeOrder({ disputeId: 'dispute1' });
  makeDispute({ status: 'open' });
  const res = makeRes();
  await paymentController.submitSavedPayment(
    reqFor(buyer, { label: 'Card •••• 4242 (Visa)' }),
    res,
    makeNext(),
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'DISPUTE_OPEN');
});

test('saved payment — missing label refuses (MISSING_FIELDS); long label refuses too', async () => {
  makeOrder();
  const res1 = makeRes();
  await paymentController.submitSavedPayment(reqFor(buyer, { label: '   ' }), res1, makeNext());
  assert.equal(res1.statusCode, 400);
  assert.equal(res1.body.error.code, 'MISSING_FIELDS');

  const res2 = makeRes();
  await paymentController.submitSavedPayment(reqFor(buyer, { label: 'x'.repeat(201) }), res2, makeNext());
  assert.equal(res2.statusCode, 400);
  assert.equal(res2.body.error.code, 'MISSING_FIELDS');
});

test('saved payment — a resolved dispute no longer blocks it', async () => {
  const order = makeOrder({ disputeId: 'dispute1' });
  makeDispute({ status: 'resolved' });
  const res = makeRes();
  await paymentController.submitSavedPayment(
    reqFor(buyer, { label: 'Card •••• 4242 (Visa)' }),
    res,
    makeNext(),
  );
  assert.equal(res.statusCode, 200);
  assert.equal(order.paymentStatus, 'payment_submitted');
});

// --- confirmDeliveryReceipt: records the shopkeeper's side, NEVER releases ---
// ADMIN-ORDERS-SLIDEOVER 2026-11-29 — reworked: the old Group 5 tests
// asserted release-on-confirm (paymentStatus 'released', fee 200,
// payout 9800). That behaviour is GONE by the user's new rule
// (2026-11-29 01:41): one side confirming must NOT release the money.
// These tests now assert the record-only behaviour; the release itself
// is covered in Backend/test/admin-release.test.js.
test('confirm delivery — delivered + advance + escrow held + photo records the shopkeeper side only (NOT released)', async () => {
  const order = makeOrder({
    status: 'delivered',
    paymentStatus: 'held_in_escrow',
    amountHeld: 10000,
    platformFee: 200, // 2% snapshot at confirm time
    deliveryProof: { url: '/uploads/proof.jpg', uploadedAt: new Date().toISOString() },
  });
  const res = makeRes();
  await paymentController.confirmDeliveryReceipt(reqFor(buyer), res, makeNext());
  assert.equal(res.statusCode, 200);
  // The shopkeeper's side is recorded…
  assert.ok(order.shopkeeperConfirmedAt instanceof Date);
  assert.equal(order.savedCount, 1);
  // …but NOTHING about the money moves: still held, fee/payout untouched.
  assert.equal(order.paymentStatus, 'held_in_escrow');
  assert.equal(order.amountHeld, 10000);
  assert.equal(order.platformFee, 200);
  assert.equal(order.payoutAmount, 0);
  // The supplier is told the shopkeeper confirmed — never that the
  // payment was released (it was not).
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'order_delivered');
  assert.equal(String(notifications[0].userId), 'supplier1');
  assert.match(notifications[0].message, /releases once/);
});

test('confirm delivery — second call by the same shopkeeper returns 200, unchanged (count stays 1)', async () => {
  const firstAt = new Date('2026-11-29T01:00:00.000Z');
  const order = makeOrder({
    status: 'delivered',
    paymentStatus: 'held_in_escrow',
    amountHeld: 10000,
    platformFee: 200,
    deliveryProof: { url: '/uploads/proof.jpg', uploadedAt: new Date().toISOString() },
    shopkeeperConfirmedAt: firstAt,
  });
  const res = makeRes();
  await paymentController.confirmDeliveryReceipt(reqFor(buyer), res, makeNext());
  assert.equal(res.statusCode, 200);
  // The timestamp is NOT overwritten and nothing is saved again.
  assert.equal(order.shopkeeperConfirmedAt, firstAt);
  assert.equal(order.savedCount, 0);
  assert.equal(order.paymentStatus, 'held_in_escrow');
  assert.equal(order.payoutAmount, 0);
});

test('confirm delivery — NO delivery photo still succeeds (M4 gate removed by user decision 2026-11-29)', async () => {
  const order = makeOrder({
    status: 'delivered',
    paymentStatus: 'held_in_escrow',
    amountHeld: 10000,
    platformFee: 200,
    deliveryProof: undefined,
  });
  const res = makeRes();
  await paymentController.confirmDeliveryReceipt(reqFor(buyer), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.ok(order.shopkeeperConfirmedAt instanceof Date);
  assert.equal(order.paymentStatus, 'held_in_escrow');
  assert.equal(order.payoutAmount, 0);
});

test('confirm delivery — not yet delivered refuses (INVALID_STATE)', async () => {
  makeOrder({ status: 'shipped', paymentStatus: 'held_in_escrow', amountHeld: 10000 });
  const res = makeRes();
  await paymentController.confirmDeliveryReceipt(reqFor(buyer), res, makeNext());
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'INVALID_STATE');
});
