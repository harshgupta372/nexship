const { Kafka } = require('kafkajs');
const OrderEvent = require('../models/OrderEvent');
const { kafkaMessagesProcessedTotal } = require('../metrics');
const { withRetry } = require('./withRetry');

const kafka = new Kafka({
  clientId: 'analytics-service',
  brokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(','),
});

const consumer = kafka.consumer({
  groupId: process.env.KAFKA_GROUP_ID || 'analytics-service-group',
});

// Upsert on the event's identity so a redelivered message is not counted twice.
const record = (event) => OrderEvent.updateOne(event, { $setOnInsert: event }, { upsert: true });

const recordOrderEvent = async (topic, payload) => {
  const { orderId, customerId, agentId, status, createdAt, updatedAt, assignedAt, requestId } = payload;

  await record({
    orderId,
    customerId,
    agentId:    agentId || null,
    event:      topic,
    status:     status || 'CREATED',
    occurredAt: new Date(updatedAt || assignedAt || createdAt || Date.now()),
  });

  console.log(`[analytics] x-request-id:${requestId || 'n/a'} recorded: ${topic} → order ${orderId} (${status || 'CREATED'})`);
};

const recordUserEvent = async (topic, payload) => {
  const { userId, role, registeredAt, loggedInAt } = payload;

  await record({
    orderId:    null,
    customerId: userId,
    agentId:    null,
    event:      topic,
    status:     role || null,
    occurredAt: new Date(registeredAt || loggedInAt || Date.now()),
  });

  console.log(`[analytics] recorded: ${topic} → user ${userId} (${role || 'n/a'})`);
};

const recordNotificationEvent = async (topic, payload) => {
  const { orderId, userId, customerId, event, recipient, success, sentAt } = payload;

  await record({
    orderId:    orderId || null,
    customerId: customerId || userId || 'system',
    agentId:    null,
    event:      `notification.sent:${event}`,
    status:     success ? 'SUCCESS' : 'FAILURE',
    occurredAt: new Date(sentAt || Date.now()),
  });

  console.log(`[analytics] recorded: notification.sent → ${recipient} (${success ? 'ok' : 'failed'})`);
};

const HANDLERS = {
  'order.created':        (p) => recordOrderEvent('order.created', p),
  'order.status.updated': (p) => recordOrderEvent('order.status.updated', p),
  'order.assigned':       (p) => recordOrderEvent('order.assigned', p),
  'user.registered':      (p) => recordUserEvent('user.registered', p),
  'user.loggedIn':        (p) => recordUserEvent('user.loggedIn', p),
  'notification.sent':    (p) => recordNotificationEvent('notification.sent', p),
};

const startConsumer = async () => {
  await consumer.connect();
  console.log('[analytics-service] Kafka consumer connected');

  await consumer.subscribe({
    topics: [
      'order.created',
      'order.status.updated',
      'order.assigned',
      'user.registered',
      'user.loggedIn',
      'notification.sent',
    ],
    fromBeginning: false,
  });

  const handleMessage = withRetry(HANDLERS);

  await consumer.run({
    eachMessage: async (args) => {
      if (await handleMessage(args)) {
        kafkaMessagesProcessedTotal.inc({ topic: args.topic, service: 'analytics-service' });
      }
    },
  });
};

const disconnectConsumer = async () => {
  await consumer.disconnect();
};

module.exports = { startConsumer, disconnectConsumer, HANDLERS };
