const amqp = require('amqplib');
const { deliver } = require('./deliver');

// email.jobs -> worker. A failed job waits in email.jobs.retry until its TTL
// expires and RabbitMQ routes it back; after MAX_ATTEMPTS it goes to email.jobs.dead.
const QUEUE = 'email.jobs';
const RETRY = 'email.jobs.retry';
const DEAD = 'email.jobs.dead';
const MAX_ATTEMPTS = 3;

let channel = null;

const publish = (ch, queue, content, headers = {}) =>
  new Promise((resolve, reject) => {
    ch.sendToQueue(queue, content, { persistent: true, headers }, (err) => (err ? reject(err) : resolve()));
  });

const handleJob = async (ch, msg, send = deliver) => {
  const attempt = ((msg.properties.headers || {})['x-attempts'] || 0) + 1;
  try {
    let job;
    try {
      job = JSON.parse(msg.content.toString());
    } catch (err) {
      await publish(ch, DEAD, msg.content, { error: err.message });
      return ch.ack(msg);
    }

    try {
      await send(job);
    } catch (err) {
      const target = attempt < MAX_ATTEMPTS ? RETRY : DEAD;
      await publish(ch, target, msg.content, { 'x-attempts': attempt, error: err.message });
    }
    return ch.ack(msg);
  } catch (err) {
    console.error('[email-queue] Could not move job, requeueing:', err.message);
    return ch.nack(msg, false, true);
  }
};

const startEmailQueue = async (url, retries = 10) => {
  let connection;
  try {
    connection = await amqp.connect(url);
  } catch (err) {
    if (retries <= 0) throw err;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return startEmailQueue(url, retries - 1);
  }
  // Exit on a lost connection and let Docker restart the service.
  connection.on('error', (err) => console.error('[email-queue]', err.message));
  connection.on('close', () => process.exit(1));

  const ch = await connection.createConfirmChannel();
  await ch.assertQueue(QUEUE, { durable: true });
  await ch.assertQueue(RETRY, {
    durable: true,
    arguments: { 'x-message-ttl': 5000, 'x-dead-letter-exchange': '', 'x-dead-letter-routing-key': QUEUE },
  });
  await ch.assertQueue(DEAD, { durable: true });
  await ch.prefetch(5);
  await ch.consume(QUEUE, (msg) => msg && handleJob(ch, msg));
  channel = ch;
  console.log('[email-queue] Connected to RabbitMQ');
};

// Without RABBITMQ_URL the email is sent directly, so older deployments keep working.
const dispatch = (job) =>
  channel ? publish(channel, QUEUE, Buffer.from(JSON.stringify(job))) : deliver(job);

module.exports = { startEmailQueue, dispatch, handleJob };
