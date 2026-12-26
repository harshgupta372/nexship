const express = require('express');
const NotificationLog = require('../models/NotificationLog');

const router = express.Router();

// Logs contain email addresses: admins see any order, customers only their own.
router.get('/:orderId', async (req, res) => {
  const userId = req.headers['x-user-id'];
  const userRole = req.headers['x-user-role'];
  if (userRole !== 'ADMIN' && userRole !== 'CUSTOMER') {
    return res.status(403).json({ message: 'Access denied' });
  }

  try {
    const filter = { orderId: req.params.orderId };
    if (userRole === 'CUSTOMER') filter.customerId = userId;
    const logs = await NotificationLog.find(filter).sort({ sentAt: -1 });
    return res.json({ logs });
  } catch (err) {
    console.error('[GET /notifications/:orderId]', err.message);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

module.exports = router;
