// GROUP5-SHOPKEEPER-FIX 2026-11-29
const router = require('express').Router();
const {
  createOrder,
  getOrders,
  getOrder,
  updateOrderStatus,
} = require('../controllers/order.controller');
const {
  submitPaymentReference,
  submitSavedPayment,
  confirmDeliveryReceipt,
  confirmDeliverySupplier,
  uploadDeliveryProof,
} = require('../controllers/payment.controller');
const { listMessages, sendMessage } = require('../controllers/message.controller');
const { protect, requireRole } = require('../middleware/auth');

router.post('/', protect, requireRole('shopkeeper'), createOrder);
router.get('/', protect, getOrders);
router.get('/:id', protect, getOrder);
router.patch('/:id/status', protect, updateOrderStatus);

// Batch 05 — payment (records + status only, no gateway integration).
router.post('/:id/payment-reference', protect, requireRole('shopkeeper'), submitPaymentReference);
// GROUP5 — Confirm Payment with the saved method (same submit/confirm
// flow as the reference above, no new payment status, no gateway).
router.post('/:id/payment-saved-method', protect, requireRole('shopkeeper'), submitSavedPayment);
router.post('/:id/confirm-delivery', protect, requireRole('shopkeeper'), confirmDeliveryReceipt);
// ADMIN-ORDERS-SLIDEOVER 2026-11-29 — supplier's half of the both-sides
// delivery confirmation (mirrors the shopkeeper's confirm-delivery
// above; neither releases the escrow — only the admin's release does).
router.post('/:id/confirm-delivery-supplier', protect, requireRole('supplier'), confirmDeliverySupplier);
router.post('/:id/delivery-proof', protect, requireRole('supplier'), uploadDeliveryProof);

// Batch 05 — per-order chat (buyer + supplier; admin reads it as evidence).
router.get('/:id/messages', protect, listMessages);
router.post('/:id/messages', protect, sendMessage);

module.exports = router;
