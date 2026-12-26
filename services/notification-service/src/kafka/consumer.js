const { Kafka } = require('kafkajs');
const { sendMail } = require('../mailer/transporter');
const { getTemplate } = require('../mailer/templates');
const NotificationLog = require('../models/NotificationLog');
const { publishEvent } = require('./producer');
const { kafkaMessagesProcessedTotal } = require('../metrics');
const { withRetry } = require('./withRetry');

const kafka = new Kafka({
  clientId: 'notification-service',
  brokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(','),
});

const consumer = kafka.consumer({
  groupId: process.env.KAFKA_GROUP_ID || 'notification-service-group',
});

const resolveEmail = (payload) => payload.customerEmail || payload.email || null;

// After a successful send, a logging failure must not trigger a retry (duplicate email).
const saveLog = async (sent, entry) => {
  try {
    await NotificationLog.create(entry);
  } catch (err) {
    console.error('[notification] Could not save log:', err.message);
    if (!sent) throw err;
  }
};

const alreadySent = (query) => NotificationLog.exists({ ...query, success: true });

const processOrderEvent = async (topic, payload) => {
  const { orderId, customerId, status } = payload;
  const customerEmail = resolveEmail(payload);

  if (!customerEmail) {
    console.warn(`[notification] No email in payload for order ${orderId} — skipping`);
    return;
  }

  const template = getTemplate(status, orderId);
  if (!template) return;
  if (await alreadySent({ orderId, event: topic, status })) return;

  let success = false;
  let error = null;

  try {
    await sendMail({ to: customerEmail, ...template });
    success = true;
    console.log(`[notification] Email sent → ${customerEmail} for order ${orderId} (${status})`);
  } catch (err) {
    error = err.message;
    console.error(`[notification] Failed to send email for order ${orderId}:`, err.message);
  }

  await saveLog(success, {
    orderId,
    customerId,
    event: topic,
    status,
    recipient: customerEmail,
    subject: template.subject,
    success,
    error,
  });

  publishEvent('notification.sent', {
    orderId,
    customerId,
    event: topic,
    status,
    recipient: customerEmail,
    success,
    sentAt: new Date().toISOString(),
  }).catch(err => console.error('[notification] Kafka publish failed:', err.message));

  if (!success) throw new Error(`Email failed: ${error}`);
};

const processUserRegistered = async (payload) => {
  const { userId, name, email, role } = payload;
  if (!email) return;
  if (await alreadySent({ customerId: userId, event: 'user.registered' })) return;

  const template = {
    subject: 'Welcome to NexShip!',
    html: `
      <h2>Welcome, ${name}!</h2>
      <p>Your NexShip account has been created successfully.</p>
      <p><strong>Role:</strong> ${role}</p>
      <p>You can now log in and start using NexShip.</p>
      <br/><p>— The NexShip Team</p>
    `,
  };

  let success = false;
  let error = null;

  try {
    await sendMail({ to: email, ...template });
    success = true;
    console.log(`[notification] Welcome email sent → ${email}`);
  } catch (err) {
    error = err.message;
    console.error(`[notification] Failed to send welcome email to ${email}:`, err.message);
  }

  await saveLog(success, {
    orderId: null,
    customerId: userId,
    event: 'user.registered',
    status: null,
    recipient: email,
    subject: template.subject,
    success,
    error,
  });

  publishEvent('notification.sent', {
    userId,
    event: 'user.registered',
    recipient: email,
    success,
    sentAt: new Date().toISOString(),
  }).catch(err => console.error('[notification] Kafka publish failed:', err.message));

  if (!success) throw new Error(`Email failed: ${error}`);
};

const HANDLERS = {
  'order.created':        (payload) => processOrderEvent('order.created', payload),
  'order.status.updated': (payload) => processOrderEvent('order.status.updated', payload),
  'user.registered':      processUserRegistered,
};

const startConsumer = async () => {
  await consumer.connect();
  console.log('[notification-service] Kafka consumer connected');

  await consumer.subscribe({
    topics: ['order.created', 'order.status.updated', 'user.registered'],
    fromBeginning: false,
  });

  const handleMessage = withRetry(HANDLERS);

  await consumer.run({
    eachMessage: async (args) => {
      if (await handleMessage(args)) {
        kafkaMessagesProcessedTotal.inc({ topic: args.topic, service: 'notification-service' });
      }
    },
  });
};

const disconnectConsumer = async () => {
  await consumer.disconnect();
};

module.exports = { startConsumer, disconnectConsumer, HANDLERS };
