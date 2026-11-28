// ADMIN-ORDERS-SLIDEOVER 2026-11-29
'use strict';

// Tests for the both-sides delivery-confirm + admin release rule
// (Backend/src/controllers/payment.controller.js — releasePayment,
// confirmDeliverySupplier, and the reworked confirmDeliveryReceipt).
//
// Node's built-in runner only — no new dependencies, no MongoDB,
// no network. Run: `npm test` from the Backend folder.
//
// Behaviour under test (user rule, 2026-11-29 01:41): delivery
// confirmation is a COUNT of two separately tracked flags
// (shopkeeperConfirmedAt + supplierConfirmedAt): 0 = nobody confirmed,
// 1 = one side confirmed, 2 = both sides confirmed. The escrowed
// payment releases ONLY at 2, and only by the ADMIN (releasePayment).
// Each side counts only once — the same person pressing twice must
// NOT make it 2 (both confirm endpoints are idempotent).
//
//   • releasePayment — POST /api/admin/orders/:id/release-payment
//     (admin/sub-admin): guards in order — order exists; not frozen;
//     no open dispute; escrow held; advance method only (at-delivery
//     is settled by confirmPayment → 'paid'); BOTH sides confirmed
//     (else DELIVERY_NOT_CONFIRMED_BY_BOTH, naming the missing side(s)
//     and the count, e.g. "1/2 — still waiting for: Supplier").
//     NO photo check — the Batch 18 M4 gate was REMOVED by the user's
//     decision (2026-11-29 01:47): no image upload in the confirm
//     flow. Effect:
//     atomic release (Batch 18 M3 pattern — concurrent double release
//     moves the money once, loser gets 409 CONCURRENT_UPDATE), fee
//     from the confirm-time snapshot, AuditLog PAYMENT_RELEASED,
//     both parties notified with type 'payment_released'.
//   • confirmDeliverySupplier — POST
//     /api/orders/:id/confirm-delivery-supplier (supplier only):
//     records the supplier's side only. No paymentMethod restriction,
//     no photo requirement (M4 gate removed 2026-11-29).
//   • confirmDeliveryReceipt — POST /api/orders/:id/confirm-delivery
//     (shopkeeper only): records the shopkeeper's side only — it no
//     longer releases anything. No photo requirement (M4 gate removed
//     2026-11-29).
//
// The Order/Dispute/AuditLog models are stubbed per test with
// in-memory stores (same pattern as Backend/test/group5-delivery.test.js
// and Backend/test/batch18.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');

const paymentController = require('../src/controllers/payment.controller');
const Order = require('../src/models/Order');
const Dispute = require('../src/models/Dispute');
const AuditLog = require('../src/models/AuditLog');
const Notification = require('../src/models/Notification');
const User = require('../src/models/User');

// --- Users ---------------------------------------------------------------
const buyer = { _id: 'buyer1', name: 'Shopkeeper', email: 'shop@example.com', role: 'shopkeeper' };
const supplier = { _id: 'supplier1', name: 'Supplier', email: 'sup@example.com', role: 'supplier' };
const admin = { _id: 'admin1', name: 'Admin', email: 'admin@example.com', role: 'admin' };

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
let auditCreates;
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
    auditCreate: AuditLog.create,
    notifCreate: Notification.create,
    userFind: User.find,
  };
  Order.findById = async (id) => orderStore.get(String(id)) || null;
  Order.findOneAndUpdate = makeFindOneAndUpdate(orderStore);
  Dispute.findById = (id) => queryable(disputeStore.get(String(id)) || null);
  AuditLog.create = async (doc) => {
    auditCreates.push(doc);
    return { ...doc };
  };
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
  AuditLog.create = originals.auditCreate;
  Notification.create = originals.notifCreate;
  User.find = originals.userFind;
}

test.beforeEach(() => {
  savedFeeEnv = process.env.PLATFORM_FEE_PERCENT;
  process.env.PLATFORM_FEE_PERCENT = '2';
  orderStore = new Map();
  disputeStore = new Map();
  auditCreates = [];
  notifications = [];
  installStubs();
});

test.afterEach(() => {
  restoreStubs();
  if (savedFeeEnv === undefined) delete process.env.PLATFORM_FEE_PERCENT;
  else process.env.PLATFORM_FEE_PERCENT = savedFeeEnv;
});

// --- Factories -----------------------------------------------------------
const PHOTO = { url: '/uploads/proof.jpg', uploadedAt: new Date().toISOString() };
const NOW = new Date('2026-11-29T01:30:00.000Z');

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
    shopkeeperConfirmedAt: null,
    supplierConfirmedAt: null,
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

/** An order ready for release except for the confirmations: delivered,
 *  advance, escrow held, fee snapshot taken, photo on file. */
function makeHeldOrder(overrides = {}) {
  return makeOrder({
    status: 'delivered',
    paymentStatus: 'held_in_escrow',
    amountHeld: 10000,
    platformFee: 200, // 2% snapshot at confirm time
    deliveryProof: PHOTO,
    ...overrides,
  });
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

// --- releasePayment: the both-sides gate ---------------------------------
test('release — nobody confirmed refuses, naming Shopkeeper AND Supplier (0/2)', async () => {
  makeHeldOrder();
  const res = makeRes();
  await paymentController.releasePayment(reqFor(admin), res, makeNext());
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'DELIVERY_NOT_CONFIRMED_BY_BOTH');
  assert.match(res.body.error.message, /0\/2/);
  assert.match(res.body.error.message, /Shopkeeper/);
  assert.match(res.body.error.message, /Supplier/);
});

test('release — shopkeeper-only refuses, naming Supplier (1/2)', async () => {
  makeHeldOrder({ shopkeeperConfirmedAt: NOW });
  const res = makeRes();
  await paymentController.releasePayment(reqFor(admin), res, makeNext());
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'DELIVERY_NOT_CONFIRMED_BY_BOTH');
  assert.match(res.body.error.message, /1\/2/);
  assert.match(res.body.error.message, /Supplier/);
  assert.doesNotMatch(res.body.error.message, /Shopkeeper/);
});

test('release — supplier-only refuses, naming Shopkeeper (1/2)', async () => {
  makeHeldOrder({ supplierConfirmedAt: NOW });
  const res = makeRes();
  await paymentController.releasePayment(reqFor(admin), res, makeNext());
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'DELIVERY_NOT_CONFIRMED_BY_BOTH');
  assert.match(res.body.error.message, /1\/2/);
  assert.match(res.body.error.message, /Shopkeeper/);
  assert.doesNotMatch(res.body.error.message, /Supplier/);
});

test('release — both confirmed + photo releases (fee 200, payout 9800, held 0)', async () => {
  const order = makeHeldOrder({ shopkeeperConfirmedAt: NOW, supplierConfirmedAt: NOW });
  const res = makeRes();
  const next = makeNext();
  await paymentController.releasePayment(reqFor(admin), res, next);
  assert.equal(next.calls.length, 0);
  assert.equal(res.statusCode, 200);
  assert.equal(order.paymentStatus, 'released');
  assert.equal(order.platformFee, 200);
  assert.equal(order.payoutAmount, 9800);
  assert.equal(order.amountHeld, 0);
  // Audit log written once, with the release action.
  assert.equal(auditCreates.length, 1);
  assert.equal(auditCreates[0].action, 'PAYMENT_RELEASED');
  assert.equal(auditCreates[0].entityId, 'order1');
  // BOTH parties notified that the admin released the payment.
  assert.equal(notifications.length, 2);
  assert.ok(notifications.every((n) => n.type === 'payment_released'));
  assert.deepEqual(notifications.map((n) => String(n.userId)).sort(), ['buyer1', 'supplier1']);
});

test('release — both confirmed WITHOUT any photo succeeds (M4 gate removed by user decision 2026-11-29)', async () => {
  makeHeldOrder({
    shopkeeperConfirmedAt: NOW,
    supplierConfirmedAt: NOW,
    deliveryProof: undefined,
  });
  const res = makeRes();
  await paymentController.releasePayment(reqFor(admin), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.order.paymentStatus, 'released');
  assert.equal(res.body.order.platformFee, 200);
  assert.equal(res.body.order.payoutAmount, 9800);
  assert.equal(res.body.order.amountHeld, 0);
});

test('release — open dispute refuses (DISPUTE_OPEN)', async () => {
  makeHeldOrder({
    shopkeeperConfirmedAt: NOW,
    supplierConfirmedAt: NOW,
    disputeId: 'dispute1',
  });
  makeDispute({ status: 'open' });
  const res = makeRes();
  await paymentController.releasePayment(reqFor(admin), res, makeNext());
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'DISPUTE_OPEN');
});

test('release — wrong payment status refuses (INVALID_STATE)', async () => {
  for (const paymentStatus of ['unpaid', 'payment_submitted']) {
    orderStore.clear();
    makeHeldOrder({
      paymentStatus,
      shopkeeperConfirmedAt: NOW,
      supplierConfirmedAt: NOW,
    });
    const res = makeRes();
    await paymentController.releasePayment(reqFor(admin), res, makeNext());
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.error.code, 'INVALID_STATE');
  }
});

test('release — at-delivery method refuses (INVALID_STATE, settled by confirmPayment instead)', async () => {
  makeHeldOrder({
    paymentMethod: 'online_at_delivery',
    shopkeeperConfirmedAt: NOW,
    supplierConfirmedAt: NOW,
  });
  const res = makeRes();
  await paymentController.releasePayment(reqFor(admin), res, makeNext());
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'INVALID_STATE');
});

test('release — concurrent double release moves the money once (one 200, one 409 CONCURRENT_UPDATE)', async () => {
  const order = makeHeldOrder({ shopkeeperConfirmedAt: NOW, supplierConfirmedAt: NOW });
  const res1 = makeRes();
  const res2 = makeRes();
  await Promise.all([
    paymentController.releasePayment(reqFor(admin), res1, makeNext()),
    paymentController.releasePayment(reqFor(admin), res2, makeNext()),
  ]);
  const codes = [res1.statusCode, res2.statusCode].sort();
  assert.deepEqual(codes, [200, 409]);
  const loser = res1.statusCode === 409 ? res1 : res2;
  assert.equal(loser.body.error.code, 'CONCURRENT_UPDATE');
  // Money moved exactly once: one release, one audit log, one payout.
  assert.equal(order.paymentStatus, 'released');
  assert.equal(order.payoutAmount, 9800);
  assert.equal(order.amountHeld, 0);
  assert.equal(auditCreates.length, 1);
});

// --- confirmDeliverySupplier ---------------------------------------------
test('supplier confirm — buyer cannot confirm for the supplier (ROLE_FORBIDDEN)', async () => {
  makeHeldOrder();
  const res = makeRes();
  await paymentController.confirmDeliverySupplier(reqFor(buyer), res, makeNext());
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.error.code, 'ROLE_FORBIDDEN');
});

test('supplier confirm — not yet delivered refuses (INVALID_STATE)', async () => {
  makeHeldOrder({ status: 'shipped' });
  const res = makeRes();
  await paymentController.confirmDeliverySupplier(reqFor(supplier), res, makeNext());
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'INVALID_STATE');
});

test('supplier confirm — open dispute refuses (DISPUTE_OPEN)', async () => {
  makeHeldOrder({ disputeId: 'dispute1' });
  makeDispute({ status: 'open' });
  const res = makeRes();
  await paymentController.confirmDeliverySupplier(reqFor(supplier), res, makeNext());
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error.code, 'DISPUTE_OPEN');
});

test('supplier confirm — success records the supplier side, payment UNCHANGED (still held)', async () => {
  const order = makeHeldOrder();
  const res = makeRes();
  await paymentController.confirmDeliverySupplier(reqFor(supplier), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.ok(order.supplierConfirmedAt instanceof Date);
  assert.equal(order.savedCount, 1);
  // Nothing about the money moves on a supplier confirmation.
  assert.equal(order.paymentStatus, 'held_in_escrow');
  assert.equal(order.amountHeld, 10000);
  assert.equal(order.payoutAmount, 0);
  // The buyer is told the supplier confirmed — never that it released.
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].type, 'order_delivered');
  assert.equal(String(notifications[0].userId), 'buyer1');
  assert.match(notifications[0].message, /releases once/);
});

test('supplier confirm — second call by the same supplier returns 200, unchanged (count stays 1)', async () => {
  const order = makeHeldOrder({ supplierConfirmedAt: NOW });
  const res = makeRes();
  await paymentController.confirmDeliverySupplier(reqFor(supplier), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(order.supplierConfirmedAt, NOW);
  assert.equal(order.savedCount, 0);
  assert.equal(order.paymentStatus, 'held_in_escrow');
});

// --- confirmDeliveryReceipt (shopkeeper): record-only, idempotent --------
test('shopkeeper confirm — success records the shopkeeper side, payment STAYS held (NOT released)', async () => {
  const order = makeHeldOrder();
  const res = makeRes();
  await paymentController.confirmDeliveryReceipt(reqFor(buyer), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.ok(order.shopkeeperConfirmedAt instanceof Date);
  assert.equal(order.savedCount, 1);
  assert.equal(order.paymentStatus, 'held_in_escrow');
  assert.equal(order.amountHeld, 10000);
  assert.equal(order.payoutAmount, 0);
});

test('shopkeeper confirm — no photo succeeds (M4 gate removed by user decision 2026-11-29)', async () => {
  const order = makeHeldOrder({ deliveryProof: undefined });
  const res = makeRes();
  await paymentController.confirmDeliveryReceipt(reqFor(buyer), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.ok(order.shopkeeperConfirmedAt instanceof Date);
  assert.equal(order.savedCount, 1);
  assert.equal(order.paymentStatus, 'held_in_escrow');
  assert.equal(order.amountHeld, 10000);
  assert.equal(order.payoutAmount, 0);
});

test('shopkeeper confirm — second call by the same shopkeeper returns 200, unchanged (count stays 1, never 2)', async () => {
  const order = makeHeldOrder({ shopkeeperConfirmedAt: NOW });
  const res = makeRes();
  await paymentController.confirmDeliveryReceipt(reqFor(buyer), res, makeNext());
  assert.equal(res.statusCode, 200);
  assert.equal(order.shopkeeperConfirmedAt, NOW);
  assert.equal(order.savedCount, 0);
  assert.equal(order.paymentStatus, 'held_in_escrow');
  assert.equal(order.payoutAmount, 0);
});
