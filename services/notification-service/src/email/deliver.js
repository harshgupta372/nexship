const { sendMail } = require('../mailer/transporter');
const NotificationLog = require('../models/NotificationLog');
const { publishEvent } = require('../kafka/producer');

// Sends one email job. Throws if the send fails so the caller can retry.
const deliver = async ({ to, subject, html, meta }) => {
  const { orderId, customerId, event, status } = meta;
  const identity = orderId ? { orderId, event, status } : { customerId, event };
  if (await NotificationLog.exists({ ...identity, success: true })) return;

  let error = null;
  try {
    await sendMail({ to, subject, html });
    console.log(`[notification] Email sent → ${to} (${event})`);
  } catch (err) {
    error = err.message;
    console.error(`[notification] Failed to send email to ${to}:`, err.message);
  }
  const success = !error;

  try {
    await NotificationLog.create({ ...meta, recipient: to, subject, success, error });
  } catch (err) {
    console.error('[notification] Could not save log:', err.message);
    // After a successful send, a logging failure must not cause a second email.
    if (!success) throw err;
  }

  publishEvent('notification.sent', {
    orderId, customerId, userId: customerId, event, status, recipient: to, success,
    sentAt: new Date().toISOString(),
  }).catch((err) => console.error('[notification] Kafka publish failed:', err.message));

  if (!success) throw new Error(`Email failed: ${error}`);
};

module.exports = { deliver };
