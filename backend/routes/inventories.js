const express = require('express');
const inventoryController = require('../controllers/inventoryController');
const { protect, requireAccountAccess } = require('../middleware/auth');
const { canManageAccount } = require('../services/accountAuthorizationService');
const router = express.Router();

router.use(protect, requireAccountAccess);
router.get('/', inventoryController.getAllInventories);
router.get('/:id', inventoryController.getInventory);

router.use((req, res, next) => {
  if (!canManageAccount(req.accountRole)) {
    return res.status(403).json({
      code: 'CHANNEL_MANAGEMENT_FORBIDDEN', error: 'Only an Owner or Administrator may manage channels.'
    });
  }
  next();
});

router.post('/', inventoryController.createInventory);
router.put('/:id', inventoryController.updateInventory);
router.delete('/:id', inventoryController.deleteInventory);

module.exports = router;
