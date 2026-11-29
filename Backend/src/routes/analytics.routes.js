// ────────────────────────────────────────────────────────────
//  Analytics routes — every route here requires a signed-in user
//  (protect), and each controller re-checks the role, so a supplier
//  can never read shopkeeper analytics and vice versa.
//
//  Mount in server.js with:
//    app.use('/api/analytics', require('./src/routes/analytics.routes'));
// ────────────────────────────────────────────────────────────
const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/auth');
const analytics = require('../controllers/analytics.controller');

router.use(protect);

router.get('/supplier', analytics.getSupplierAnalytics);
router.get('/shopkeeper', analytics.getShopkeeperAnalytics);
// GROUP5-SHOPKEEPER-FIX 2026-11-29 — daily spend for the shopkeeper
// dashboard/analytics charts (range 7/14/30). Same guards as the
// other routes here: protect() above + the controller's shopkeeper
// role check, so only the signed-in shopkeeper's own orders are read.
// GROUP6-SUPPLIER-FIX 2026-11-29 — daily revenue for the supplier
// dashboard/analytics charts (range 7/14/30, default 14). Same guards
// as the other routes here: protect() above + the controller's
// supplier role check, so only the signed-in supplier's own orders
// are read.
router.get('/supplier/revenue', analytics.getSupplierRevenue);
router.get('/shopkeeper/spending', analytics.getShopkeeperSpending);

module.exports = router;
