const { Kafka } = require('kafkajs');
const Tracking = require('../models/Tracking');
const { kafkaMessagesProcessedTotal } = require('../metrics');
const { withRetry } = require('./withRetry');

const kafka = new Kafka({
  clientId: 'tracking-service',
  brokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(','),
});

const consumer = kafka.consumer({
  groupId: process.env.KAFKA_GROUP_ID || 'tracking-service-group',
});

// Kafka can deliver a message more than once. A timeline entry is identified by
// (status, occurredAt), and is only appended if it is not already there.
const appendEntry = (orderId, entry, set = {}) =>
  Tracking.updateOne(
    { orderId, timeline: { $not: { $elemMatch: { status: entry.status, occurredAt: entry.occurredAt } } } },
    { $set: set, $push: { timeline: entry } }
  );

const handleOrderCreated = async (payload) => {
  const { orderId, customerId, createdAt, requestId } = payload;

  await Tracking.updateOne(
    { orderId },
    { $setOnInsert: { orderId, customerId, currentStatus: 'CREATED' } },
    { upsert: true }
  );
  await appendEntry(orderId, {
    status: 'CREATED', note: 'Order placed', updatedBy: customerId, occurredAt: new Date(createdAt),
  });

  console.log(`[tracking] x-request-id:${requestId || 'n/a'} order created: ${orderId}`);
};

const handleStatusUpdated = async (payload) => {
  const { orderId, agentId, status, note, updatedBy, updatedAt, requestId } = payload;

  // order.created is a separate topic and may not have been processed yet:
  // throw so the message is retried instead of being silently dropped.
  if (!(await Tracking.exists({ orderId }))) throw new Error(`No tracking record for order ${orderId} yet`);

  await appendEntry(
    orderId,
    { status, note: note || '', updatedBy, occurredAt: new Date(updatedAt) },
    { currentStatus: status, ...(agentId && { agentId }) }
  );

  console.log(`[tracking] x-request-id:${requestId || 'n/a'} order ${orderId} → ${status}`);
};

const HANDLERS = {
  'order.created':        handleOrderCreated,
  'order.status.updated': handleStatusUpdated,
};

const startConsumer = async () => {
  await consumer.connect();
  console.log('[tracking-service] Kafka consumer connected');

  await consumer.subscribe({
    topics: ['order.created', 'order.status.updated'],
    fromBeginning: false,
  });

  const handleMessage = withRetry(HANDLERS);

  await consumer.run({
    eachMessage: async (args) => {
      if (await handleMessage(args)) {
        kafkaMessagesProcessedTotal.inc({ topic: args.topic, service: 'tracking-service' });
      }
    },
  });
};

const disconnectConsumer = async () => {
  await consumer.disconnect();
};

module.exports = { startConsumer, disconnectConsumer, HANDLERS };
