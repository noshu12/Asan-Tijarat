// GROUP5-SHOPKEEPER-FIX 2026-11-29
const Order = require('../models/Order');
const Dispute = require('../models/Dispute');
const AuditLog = require('../models/AuditLog');
const { toClient } = require('../utils/serialize');
const { calcPlatformFee, feeForRelease } = require('../utils/payment');
const { notifyUser, notifyOrderParties, notifyAdmins } = require('../utils/notify');
const { saveDeliveryPhoto, DeliveryProofError } = require('../utils/deliveryProof');

/**
 * Payment flow (Batch 05) — records + status only.
 *
 * There is NO payment-gateway integration here: no JazzCash/Stripe SDK, no
 * live money movement through an API. The shopkeeper pays through their OWN
 * bank/JazzCash/Raast app to the platform account and submits the
 * transaction reference in the app; the admin confirms the receipt. The
 * platform only tracks the record + escrow status. That is the whole flow.
 *
 * Two methods only (COD was dropped — see the FIX-GUIDE):
 *   online_advance     pay at order time → admin confirms → held_in_escrow
 *                      → BOTH sides confirm delivery (shopkeeper +
 *                      supplier, each once) → admin releases → fee
 *                      deducted, rest released to the supplier.
 *   online_at_delivery no advance payment → pay online at delivery, submit
 *                      the reference → admin confirms → fee deducted, rest
 *                      goes to the supplier (status 'paid').
 *
 * Both-sides release rule (user, 2026-11-29 01:41): delivery confirmation is a count of two flags
 * (shopkeeperConfirmedAt + supplierConfirmedAt), 0/1/2, and the escrow
 * releases ONLY at 2, by the ADMIN (releasePayment). The shopkeeper's
 * confirmDeliveryReceipt no longer releases anything — it only records
 * the shopkeeper's side. The supplier records theirs with
 * confirmDeliverySupplier. Each side is idempotent: a second tap by
 * the same side returns 200 with the order unchanged.
 *
 * While a dispute is open the payment is frozen_dispute — no release and no
 * refund until the admin decides (see dispute.controller.js).
 */

const PAYMENT_CHANNELS = ['bank', 'raast', 'jazzcash'];

/**
 * Batch 06 — true when the order has an open (unresolved) dispute. The
 * check is by dispute status, not by paymentStatus: the freeze sets the
 * payment to frozen_dispute, but a payment must never move while a claim
 * is open even if the stored status was never frozen.
 */
async function hasOpenDispute(order) {
  if (!order.disputeId) return false;
  const d = await Dispute.findById(order.disputeId, { status: 1 }).lean();
  return !!d && d.status !== 'resolved';
}

/** 400 when a payment action is attempted while a dispute is open. */
function disputeOpenError(res) {
  return res.status(400).json({
    error: { code: 'DISPUTE_OPEN', message: 'A dispute is open on this order — the payment is frozen until the admin decides.' },
  });
}

/** Loads an order the caller is a party to, or null (with the error sent). */
async function loadOwnOrder(req, res, orderId) {
  const order = await Order.findById(orderId);
  if (!order) {
    res.status(404).json({ error: { code: 'ORDER_NOT_FOUND', message: 'No order matches that id.' } });
    return null;
  }
  const isBuyer = String(order.buyerId) === String(req.user._id);
  const isSupplier = String(order.supplierId) === String(req.user._id);
  if (!isBuyer && !isSupplier) {
    res.status(403).json({ error: { code: 'ORDER_NOT_YOURS', message: 'You can only act on your own orders.' } });
    return null;
  }
  return { order, isBuyer, isSupplier };
}

/**
 * POST /api/orders/:id/payment-reference  (buyer only)
 * Body: { reference, channel } — channel: bank | raast | jazzcash.
 * The shopkeeper has paid through their own app and submits the transaction
 * reference. The order moves unpaid → payment_submitted; the admin then
 * confirms the receipt (see confirmPayment below).
 */
async function submitPaymentReference(req, res, next) {
  try {
    const found = await loadOwnOrder(req, res, req.params.id);
    if (!found) return;
    const { order, isBuyer } = found;
    if (!isBuyer) {
      return res.status(403).json({ error: { code: 'ROLE_FORBIDDEN', message: 'Only the shopkeeper can submit a payment reference.' } });
    }
    // Batch 06 — no money moves while a dispute is open (audit finding 1).
    if (await hasOpenDispute(order)) return disputeOpenError(res);
    if (order.paymentStatus !== 'unpaid') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: `Payment is already "${order.paymentStatus}" — a reference cannot be submitted now.` },
      });
    }
    if (order.status === 'cancelled') {
      return res.status(400).json({ error: { code: 'INVALID_STATE', message: 'This order is cancelled.' } });
    }
    // Batch 18 (audit HIGH 1b) — at-delivery money is only due once the
    // goods have arrived. Without this gate a reference submitted while
    // the order was still pending could be confirmed into 'paid', and a
    // later cancel then stranded the money (no refund path — HIGH 1a).
    // Advance orders are unaffected: they are MEANT to be paid at order
    // time, before delivery.
    if (order.paymentMethod === 'online_at_delivery' && order.status !== 'delivered') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'This order is paid at delivery — a payment reference can only be submitted once the order is marked delivered.' },
      });
    }
    const reference = req.body.reference ? String(req.body.reference).trim() : '';
    if (!reference || reference.length > 200) {
      return res.status(400).json({ error: { code: 'MISSING_FIELDS', message: 'A transaction reference is required (max 200 characters).' } });
    }
    const channel = req.body.channel ? String(req.body.channel).trim().toLowerCase() : '';
    if (!PAYMENT_CHANNELS.includes(channel)) {
      return res.status(400).json({
        error: { code: 'INVALID_CHANNEL', message: 'Payment channel must be bank, raast or jazzcash.' },
      });
    }

    order.paymentReference = reference;
    order.paymentChannel = channel;
    order.paymentStatus = 'payment_submitted';
    await order.save();

    await notifyUser(order.supplierId, {
      type: 'payment_submitted',
      title: `Payment submitted for ${order.orderNumber}`,
      message: `The shopkeeper submitted a ${channel} payment reference. Confirm it once the money reaches the platform account.`,
      link: `/supplier/orders/${order._id}`,
      orderId: order._id,
    });
    await notifyAdmins({
      type: 'payment_submitted',
      title: `Payment reference submitted — ${order.orderNumber}`,
      message: `Shopkeeper ${order.buyerName} submitted a ${channel} reference (${reference}). ${order.paymentMethod === 'online_at_delivery' ? 'Confirm the receipt to pay the supplier after the fee.' : 'Confirm the receipt to hold it in escrow.'}`,
      link: `/admin/orders`,
      orderId: order._id,
    });

    res.json({ order: toClient(order.toObject()) });
  } catch (err) {
    next(err);
  }
}

/**
 * GROUP5 — POST /api/orders/:id/payment-saved-method  (buyer only)
 * Body: { label } — the display label of the shopkeeper's SAVED payment
 * method (e.g. "Card •••• 4242 (Visa)"), sent from the slide-over's
 * Confirm Payment button. NO transaction reference, NO channel select,
 * NO gateway call: this only records the payment as SUBMITTED for the
 * admin to confirm, through the EXISTING submit/confirm flow — the
 * order moves unpaid → payment_submitted, exactly like
 * submitPaymentReference, and the admin's existing confirm-payment
 * endpoint (held_in_escrow / paid) is unchanged. No new payment
 * status is invented.
 *
 * The label is stored in paymentReference as "Saved method: <label>"
 * so the admin's Orders page keeps showing a reference line it already
 * understands. paymentChannel is left untouched (it keeps the default
 * the order was created with) — the saved method is NOT a bank/Raast/
 * JazzCash channel, and the channel enum has no value for it.
 * Only the label is ever sent — never a full card number.
 *
 * Guards mirror submitPaymentReference exactly (buyer only, no open
 * dispute, unpaid, not cancelled, at-delivery money only once the
 * order is delivered).
 */
async function submitSavedPayment(req, res, next) {
  try {
    const found = await loadOwnOrder(req, res, req.params.id);
    if (!found) return;
    const { order, isBuyer } = found;
    if (!isBuyer) {
      return res.status(403).json({ error: { code: 'ROLE_FORBIDDEN', message: 'Only the shopkeeper can confirm a payment.' } });
    }
    // Batch 06 — no money moves while a dispute is open (audit finding 1).
    if (await hasOpenDispute(order)) return disputeOpenError(res);
    if (order.paymentStatus !== 'unpaid') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: `Payment is already "${order.paymentStatus}" — it cannot be confirmed again.` },
      });
    }
    if (order.status === 'cancelled') {
      return res.status(400).json({ error: { code: 'INVALID_STATE', message: 'This order is cancelled.' } });
    }
    // Batch 18 (audit HIGH 1b) — same gate as the reference flow:
    // at-delivery money is only due once the goods have arrived.
    if (order.paymentMethod === 'online_at_delivery' && order.status !== 'delivered') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'This order is paid at delivery — the payment can only be confirmed once the order is marked delivered.' },
      });
    }
    const label = req.body.label ? String(req.body.label).trim() : '';
    if (!label || label.length > 200) {
      return res.status(400).json({ error: { code: 'MISSING_FIELDS', message: 'A saved payment method label is required (max 200 characters).' } });
    }

    order.paymentReference = `Saved method: ${label}`;
    order.paymentStatus = 'payment_submitted';
    await order.save();

    await notifyUser(order.supplierId, {
      type: 'payment_submitted',
      title: `Payment submitted for ${order.orderNumber}`,
      message: `The shopkeeper confirmed payment with a saved method (${label}). Confirm it once the money reaches the platform account.`,
      link: `/supplier/orders/${order._id}`,
      orderId: order._id,
    });
    await notifyAdmins({
      type: 'payment_submitted',
      title: `Payment submitted — ${order.orderNumber}`,
      message: `Shopkeeper ${order.buyerName} confirmed payment with a saved method (${label}). ${order.paymentMethod === 'online_at_delivery' ? 'Confirm the receipt to pay the supplier after the fee.' : 'Confirm the receipt to hold it in escrow.'}`,
      link: `/admin/orders`,
      orderId: order._id,
    });

    res.json({ order: toClient(order.toObject()) });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/admin/orders/:id/confirm-payment  (admin / sub-admin)
 * The admin confirms the money reached the platform account.
 *   online_advance     → held_in_escrow (amountHeld = order total).
 *   online_at_delivery → fee deducted, remainder to the supplier
 *                         (status 'paid', payoutAmount recorded).
 * A frozen payment (open dispute) can never be confirmed.
 */
async function confirmPayment(req, res, next) {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ error: { code: 'ORDER_NOT_FOUND', message: 'No order matches that id.' } });
    }
    if (order.paymentStatus === 'frozen_dispute') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'Payment is frozen by an open dispute — decide the dispute first.' },
      });
    }
    // Batch 06 — no money moves while a dispute is open, even if the
    // stored status was never frozen (audit finding 1).
    if (await hasOpenDispute(order)) return disputeOpenError(res);
    if (order.paymentStatus !== 'payment_submitted') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: `No submitted payment to confirm (status is "${order.paymentStatus}").` },
      });
    }

    // Batch 18 (audit M3) — ATOMIC confirm. The guard above
    // (payment_submitted) is a read; the write below is a SEPARATE
    // conditional update that only succeeds while the payment is STILL
    // payment_submitted. Two concurrent confirms can no longer both pass
    // the guard — the loser gets null here and a 409, never a second
    // confirm (and a dispute freezing the payment in between fails the
    // filter the same way). The returned document is the confirmed
    // order; everything below (audit log, notify, response) uses it.
    const patch = {};
    if (order.paymentMethod === 'online_at_delivery') {
      const fee = calcPlatformFee(order.totalAmount);
      patch.platformFee = fee;
      patch.payoutAmount = Math.max(0, order.totalAmount - fee);
      patch.paymentStatus = 'paid';
    } else {
      // online_advance (default): the money now sits in escrow.
      // Batch 18 (audit L7) — snapshot the platform fee NOW, at confirm
      // time, so the release later uses this figure and not whatever %
      // the env var holds by then.
      patch.amountHeld = order.totalAmount;
      patch.platformFee = calcPlatformFee(order.totalAmount);
      patch.paymentStatus = 'held_in_escrow';
    }
    const confirmed = await Order.findOneAndUpdate(
      { _id: order._id, paymentStatus: 'payment_submitted' },
      { $set: patch },
      { new: true }
    );
    if (!confirmed) {
      return res.status(409).json({
        error: { code: 'CONCURRENT_UPDATE', message: 'This payment was just changed by another request — reload the order and check its payment status.' },
      });
    }
    const confirmedOrder = confirmed;

    await AuditLog.create({
      actorId: req.user._id,
      actorName: req.user.name || req.user.email || '',
      action: 'PAYMENT_CONFIRMED',
      entityType: 'Order',
      entityId: String(confirmedOrder._id),
      details: { orderNumber: confirmedOrder.orderNumber, method: confirmedOrder.paymentMethod, status: confirmedOrder.paymentStatus },
    }).catch((err) => console.log('[audit] failed to write log:', err.message));

    await notifyOrderParties(confirmedOrder, {
      type: confirmedOrder.paymentStatus === 'paid' ? 'payment_released' : 'payment_held',
      title: confirmedOrder.paymentStatus === 'paid'
        ? `Payment confirmed for ${confirmedOrder.orderNumber}`
        : `Payment held in escrow — ${confirmedOrder.orderNumber}`,
      message: confirmedOrder.paymentStatus === 'paid'
        ? `The delivery payment was confirmed. Platform fee deducted, the rest goes to the supplier.`
        : `The advance payment was confirmed and is now held in escrow. It releases to the supplier once delivery is confirmed.`,
      excludeUserId: req.user._id,
    });

    res.json({ order: toClient(confirmedOrder.toObject()) });
  } catch (err) {
    next(err);
  }
}

/**
 * ADMIN-ORDERS-SLIDEOVER 2026-11-29
 * POST /api/orders/:id/confirm-delivery  (buyer only)
 * The shopkeeper confirms the goods arrived. This RECORDS ONLY the
 * shopkeeper's side of the both-sides delivery confirmation — it does
 * NOT release the escrow. The payment releases only when BOTH sides
 * have confirmed AND the admin approves the release (see releasePayment
 * below). Idempotent: a second confirmation by the shopkeeper returns
 * 200 with the order unchanged (the count stays 1 — one side can never
 * make it 2 by tapping twice).
 *
 * Guards unchanged from Batch 18: buyer only, no open dispute, status
 * delivered, online_advance, held_in_escrow. NO photo requirement —
 * the Batch 18 M4 delivery-photo gate was REMOVED by the user's
 * decision (2026-11-29 01:47): "han image upload ni hogi" — the
 * confirm flow is buttons only, no image upload. The supplier's photo
 * upload stays as OPTIONAL evidence (dispute reasons 9-11), never a
 * gate.
 */
async function confirmDeliveryReceipt(req, res, next) {
  try {
    const found = await loadOwnOrder(req, res, req.params.id);
    if (!found) return;
    const { order, isBuyer } = found;
    if (!isBuyer) {
      return res.status(403).json({ error: { code: 'ROLE_FORBIDDEN', message: 'Only the shopkeeper can confirm delivery receipt.' } });
    }
    // Batch 06 — no release while a dispute is open (audit finding 1).
    if (await hasOpenDispute(order)) return disputeOpenError(res);
    if (order.status !== 'delivered') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'Delivery can only be confirmed once the order is marked delivered.' },
      });
    }
    if (order.paymentMethod !== 'online_advance') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'This order was not paid in advance — there is no escrow to release.' },
      });
    }
    if (order.paymentStatus !== 'held_in_escrow') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: `No escrowed payment to release (status is "${order.paymentStatus}").` },
      });
    }
    // M4 gate REMOVED by the user's decision (2026-11-29 01:47):
    // "han image upload ni hogi" — no photo is required for delivery
    // confirmation. The supplier's photo upload stays as OPTIONAL
    // evidence for dispute reasons 9-11, never a gate.

    // Both-sides rule: already confirmed by this side → return the
    // order as-is (200, unchanged). Never a second count.
    if (order.shopkeeperConfirmedAt) {
      return res.json({ order: toClient(order.toObject()) });
    }

    order.shopkeeperConfirmedAt = new Date();
    await order.save();

    // Notify the supplier + admins that the shopkeeper confirmed.
    // NEVER claim the payment was released — it waits on the
    // supplier's confirmation + the admin's release.
    await notifyUser(order.supplierId, {
      type: 'order_delivered',
      title: `Delivery confirmed by shopkeeper — ${order.orderNumber}`,
      message: 'The shopkeeper confirmed receipt of the delivery. The payment releases once you also confirm delivery and the admin approves it.',
      link: `/supplier/orders/${order._id}`,
      orderId: order._id,
    });
    await notifyAdmins({
      type: 'order_delivered',
      title: `Delivery confirmed by shopkeeper — ${order.orderNumber}`,
      message: `Shopkeeper ${order.buyerName} confirmed delivery. ${order.supplierConfirmedAt ? 'Both sides have confirmed — the payment can now be released.' : 'Still waiting for the supplier to confirm delivery.'}`,
      link: `/admin/orders`,
      orderId: order._id,
    });

    res.json({ order: toClient(order.toObject()) });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/orders/:id/confirm-delivery-supplier  (supplier only)
 * The supplier confirms the delivery happened — the other half of the
 * both-sides rule. There was NO dedicated supplier-confirm mechanism
 * before this: the supplier could only move the status to 'delivered'
 * or upload the delivery photo, neither of which records a distinct
 * "supplier confirmed delivery" fact. This mirrors the shopkeeper's
 * confirmation, one side at a time.
 *
 * Guards: supplier only, no open dispute, status delivered (a cancelled
 * order can never be 'delivered', so it is covered by that check). NO
 * paymentMethod restriction (delivery confirmation is a fact; the
 * release gate reads it only for advance escrow orders) and NO photo
 * requirement here (the photo is the supplier's own evidence; the M4
 * gate was REMOVED entirely by the user's decision 2026-11-29 01:47
 * — no photo anywhere in the confirm flow). Idempotent: a second call by
 * the supplier returns 200 with the order unchanged.
 */
async function confirmDeliverySupplier(req, res, next) {
  try {
    const found = await loadOwnOrder(req, res, req.params.id);
    if (!found) return;
    const { order, isSupplier } = found;
    if (!isSupplier) {
      return res.status(403).json({ error: { code: 'ROLE_FORBIDDEN', message: 'Only the supplier can confirm delivery from the supplier side.' } });
    }
    // Batch 06 — nothing moves while a dispute is open (audit finding 1).
    if (await hasOpenDispute(order)) return disputeOpenError(res);
    if (order.status !== 'delivered') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'Delivery can only be confirmed once the order is marked delivered.' },
      });
    }

    // Both-sides rule: already confirmed by this side → return the
    // order as-is (200, unchanged). Never a second count.
    if (order.supplierConfirmedAt) {
      return res.json({ order: toClient(order.toObject()) });
    }

    order.supplierConfirmedAt = new Date();
    await order.save();

    await notifyUser(order.buyerId, {
      type: 'order_delivered',
      title: `Delivery confirmed by supplier — ${order.orderNumber}`,
      message: 'The supplier confirmed the delivery. The payment releases once you also confirm receipt and the admin approves it.',
      link: `/shopkeeper/orders/${order._id}`,
      orderId: order._id,
    });
    await notifyAdmins({
      type: 'order_delivered',
      title: `Delivery confirmed by supplier — ${order.orderNumber}`,
      message: `Supplier ${order.supplierName} confirmed delivery. ${order.shopkeeperConfirmedAt ? 'Both sides have confirmed — the payment can now be released.' : 'Still waiting for the shopkeeper to confirm receipt.'}`,
      link: `/admin/orders`,
      orderId: order._id,
    });

    res.json({ order: toClient(order.toObject()) });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/admin/orders/:id/release-payment  (admin / sub-admin)
 * The admin releases the escrowed advance payment to the supplier —
 * ONLY once BOTH sides have confirmed delivery (shopkeeperConfirmedAt
 * AND supplierConfirmedAt set). NO photo requirement — the Batch 18 M4
 * gate was REMOVED by the user's decision (2026-11-29 01:47).
 * This is the ONLY place an advance escrow releases now: the
 * shopkeeper's confirm no longer releases, and confirmPayment never
 * did (it only moves payment_submitted → held_in_escrow / paid).
 *
 * Guard order: order exists → not frozen by a dispute → no open
 * dispute → escrow actually held → advance method (at-delivery is
 * settled by confirmPayment → 'paid'; gating it here would deadlock)
 * → BOTH sides confirmed (count == 2). No photo check anywhere.
 *
 * Effect: atomic release using the Batch 18 M3 pattern (the
 * findOneAndUpdate only succeeds while the payment is STILL
 * held_in_escrow — two concurrent releases can never both move the
 * money; the loser gets 409 CONCURRENT_UPDATE). The fee is the one
 * SNAPSHOTTED at confirm time (feeForRelease, audit L7).
 */
async function releasePayment(req, res, next) {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ error: { code: 'ORDER_NOT_FOUND', message: 'No order matches that id.' } });
    }
    if (order.paymentStatus === 'frozen_dispute') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'Payment is frozen by an open dispute — decide the dispute first.' },
      });
    }
    // Batch 06 — no money moves while a dispute is open, even if the
    // stored status was never frozen (audit finding 1).
    if (await hasOpenDispute(order)) return disputeOpenError(res);
    if (order.paymentStatus !== 'held_in_escrow') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: `No escrowed payment to release (status is "${order.paymentStatus}").` },
      });
    }
    if (order.paymentMethod !== 'online_advance') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'This order was not paid in advance — there is no escrow to release.' },
      });
    }
    // Both-sides gate: count = (shopkeeper ? 1 : 0) + (supplier ? 1 : 0).
    // Release only at 2. The message names the missing side(s) AND the
    // current count so the admin slide-over can show who is still due.
    const confirmedCount = (order.shopkeeperConfirmedAt ? 1 : 0) + (order.supplierConfirmedAt ? 1 : 0);
    if (confirmedCount < 2) {
      const missing = [];
      if (!order.shopkeeperConfirmedAt) missing.push('Shopkeeper');
      if (!order.supplierConfirmedAt) missing.push('Supplier');
      return res.status(400).json({
        error: {
          code: 'DELIVERY_NOT_CONFIRMED_BY_BOTH',
          message: `Delivery confirmed ${confirmedCount}/2 — still waiting for: ${missing.join(' and ')}.`,
        },
      });
    }
    // No M4 photo check here — removed by the user's decision
    // (2026-11-29 01:47). Release needs only the 2/2 confirmations.

    // Batch 18 (audit M3) — ATOMIC release, same pattern as
    // confirmPayment above: only succeeds while the payment is STILL
    // held_in_escrow, so two concurrent releases can never both move
    // the money. Batch 18 (audit L7) — the fee is the one SNAPSHOTTED
    // at confirm time (feeForRelease), not the live env %.
    const fee = feeForRelease(order, order.totalAmount);
    const released = await Order.findOneAndUpdate(
      { _id: order._id, paymentStatus: 'held_in_escrow' },
      {
        $set: {
          platformFee: fee,
          payoutAmount: Math.max(0, order.totalAmount - fee),
          amountHeld: 0,
          paymentStatus: 'released',
        },
      },
      { new: true }
    );
    if (!released) {
      return res.status(409).json({
        error: { code: 'CONCURRENT_UPDATE', message: 'This payment was just changed by another request — reload the order and check its payment status.' },
      });
    }

    await AuditLog.create({
      actorId: req.user._id,
      actorName: req.user.name || req.user.email || '',
      action: 'PAYMENT_RELEASED',
      entityType: 'Order',
      entityId: String(released._id),
      details: { orderNumber: released.orderNumber, method: released.paymentMethod, status: released.paymentStatus },
    }).catch((err) => console.log('[audit] failed to write log:', err.message));

    await notifyOrderParties(released, {
      type: 'payment_released',
      title: `Payment released — ${released.orderNumber}`,
      message: 'Both sides confirmed delivery and the admin released the escrowed payment. Platform fee deducted, the rest goes to the supplier.',
      excludeUserId: req.user._id,
    });

    res.json({ order: toClient(released.toObject()) });
  } catch (err) {
    next(err);
  }
}

/**
 * POST /api/orders/:id/delivery-proof  (supplier only)
 * Body: { dataUrl, name? } — one photo taken at delivery, stored on the
 * order as deliveryProof. Allowed while the order is shipped or delivered.
 * This photo + the shopkeeper's delivery confirmation are the evidence for
 * dispute reasons 9-11. Nothing is hashed on-chain here.
 */
async function uploadDeliveryProof(req, res, next) {
  try {
    const found = await loadOwnOrder(req, res, req.params.id);
    if (!found) return;
    const { order, isSupplier } = found;
    if (!isSupplier) {
      return res.status(403).json({ error: { code: 'ROLE_FORBIDDEN', message: 'Only the supplier can upload a delivery photo.' } });
    }
    if (order.status !== 'shipped' && order.status !== 'delivered') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'A delivery photo can only be uploaded once the order is shipped.' },
      });
    }
    // Batch 18 (audit M4) — the photo is the evidence for dispute
    // reasons 9-11, so it must not change while a claim is open, and
    // never again once the money is settled (released/paid). A supplier
    // must not be able to swap the photo mid-dispute or after payout.
    if (await hasOpenDispute(order)) return disputeOpenError(res);
    if (order.paymentStatus === 'released' || order.paymentStatus === 'paid') {
      return res.status(400).json({
        error: { code: 'INVALID_STATE', message: 'The payment for this order is already settled — the delivery photo can no longer be changed.' },
      });
    }
    if (!req.body.dataUrl) {
      return res.status(400).json({ error: { code: 'MISSING_FIELDS', message: 'A delivery photo (dataUrl) is required.' } });
    }

    let proof;
    try {
      proof = await saveDeliveryPhoto({ dataUrl: req.body.dataUrl, name: req.body.name });
    } catch (err) {
      if (err instanceof DeliveryProofError) {
        return res.status(400).json({ error: { code: err.code || 'DELIVERY_PROOF_INVALID', message: err.message } });
      }
      throw err;
    }

    order.deliveryProof = proof;
    await order.save();

    await notifyUser(order.buyerId, {
      type: 'order_delivered',
      title: `Delivery photo uploaded — ${order.orderNumber}`,
      message: 'The supplier uploaded a delivery photo as proof. Open the order to view it and confirm receipt.',
      link: `/shopkeeper/orders/${order._id}`,
      orderId: order._id,
    });

    res.json({ order: toClient(order.toObject()) });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  submitPaymentReference,
  submitSavedPayment,
  confirmPayment,
  confirmDeliveryReceipt,
  confirmDeliverySupplier,
  releasePayment,
  uploadDeliveryProof,
  PAYMENT_CHANNELS,
};
