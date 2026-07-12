const { Kafka } = require('kafkajs');
const { sendMail } = require('../mailer/transporter');
const { getTemplate } = require('../mailer/templates');
const NotificationLog = require('../models/NotificationLog');
const { publishEvent } = require('./producer');
const { kafkaMessagesProcessedTotal } = require('../metrics');

const kafka = new Kafka({
  clientId: 'notification-service',
  brokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(','),
});

const consumer = kafka.consumer({
  groupId: process.env.KAFKA_GROUP_ID || 'notification-service-group',
});

const resolveEmail = (payload) => payload.customerEmail || payload.email || null;

const processOrderEvent = async (topic, payload) => {
  const { orderId, customerId, status } = payload;
  const customerEmail = resolveEmail(payload);

  if (!customerEmail) {
    console.warn(`[notification] No email in payload for order ${orderId} — skipping`);
    return;
  }

  const template = getTemplate(status, orderId);
  if (!template) return;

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

  await NotificationLog.create({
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
};

const processUserRegistered = async (payload) => {
  const { userId, name, email, role } = payload;
  if (!email) return;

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

  await NotificationLog.create({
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

  await consumer.run({
    eachMessage: async ({ topic, message }) => {
      try {
        const payload = JSON.parse(message.value.toString());
        const handler = HANDLERS[topic];
        if (handler) {
          await handler(payload);
          kafkaMessagesProcessedTotal.inc({ topic, service: 'notification-service' });
        }
      } catch (err) {
        console.error(`[notification] Failed to process message on ${topic}:`, err.message);
      }
    },
  });
};

const disconnectConsumer = async () => {
  await consumer.disconnect();
};

module.exports = { startConsumer, disconnectConsumer };
