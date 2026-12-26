const { Kafka } = require('kafkajs');
const { getTemplate } = require('../mailer/templates');
const { dispatch } = require('../email/queue');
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

// Kafka handlers only build the email job; src/email sends it.
const processOrderEvent = async (topic, payload) => {
  const { orderId, customerId, status } = payload;
  const to = resolveEmail(payload);

  if (!to) {
    console.warn(`[notification] No email in payload for order ${orderId} — skipping`);
    return;
  }

  const template = getTemplate(status, orderId);
  if (!template) return;

  await dispatch({ to, ...template, meta: { orderId, customerId, event: topic, status } });
};

const processUserRegistered = async (payload) => {
  const { userId, name, email, role } = payload;
  if (!email) return;

  await dispatch({
    to: email,
    subject: 'Welcome to NexShip!',
    html: `
      <h2>Welcome, ${name}!</h2>
      <p>Your NexShip account has been created successfully.</p>
      <p><strong>Role:</strong> ${role}</p>
      <p>You can now log in and start using NexShip.</p>
      <br/><p>— The NexShip Team</p>
    `,
    meta: { orderId: null, customerId: userId, event: 'user.registered', status: null },
  });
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
