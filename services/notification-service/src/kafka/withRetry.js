const { Kafka } = require('kafkajs');

const kafka = new Kafka({
  clientId: 'notification-dlq',
  brokers: (process.env.KAFKA_BROKERS || 'kafka:9092').split(','),
});

const producer = kafka.producer();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Retries a failing handler with exponential backoff, then parks the message
// on <topic>.notification.dlq. If that publish fails too, the error is thrown so
// Kafka does not commit the offset and the message is redelivered.
const withRetry = (handlers, { attempts = 3, baseDelayMs = 500, dlqProducer = producer } = {}) =>
  async ({ topic, partition, message, heartbeat }) => {
    const handler = handlers[topic];
    if (!handler) return false;

    let payload;
    let lastError;
    try {
      payload = JSON.parse(message.value.toString());
    } catch (err) {
      lastError = err; // malformed JSON will never succeed, so skip retries
    }

    for (let attempt = 1; !lastError || payload !== undefined; attempt += 1) {
      try {
        await handler(payload);
        return true;
      } catch (err) {
        lastError = err;
        console.error(`[notification] ${topic} attempt ${attempt}/${attempts} failed: ${err.message}`);
        if (attempt >= attempts) break;
        await sleep(baseDelayMs * 2 ** (attempt - 1));
        if (heartbeat) await heartbeat();
      }
    }

    await dlqProducer.connect();
    await dlqProducer.send({
      topic: `${topic}.notification.dlq`,
      messages: [{
        key: message.key,
        value: message.value,
        headers: {
          error: lastError.message,
          originalPartition: String(partition),
          originalOffset: String(message.offset),
        },
      }],
    });
    console.error(`[notification] moved message to ${topic}.notification.dlq`);
    return false;
  };

module.exports = { withRetry };
