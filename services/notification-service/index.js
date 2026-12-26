require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const { startConsumer } = require('./src/kafka/consumer');
const { connectProducer } = require('./src/kafka/producer');
const { register } = require('./src/metrics');
const { startEmailQueue } = require('./src/email/queue');
const notificationRoutes = require('./src/routes/notifications');

const app = express();
const PORT = process.env.PORT || 3004;

app.use(express.json());

app.get('/health', (req, res) => res.json({ status: 'ok', service: 'notification-service' }));
app.get('/metrics', async (req, res) => {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
});

app.use('/notifications', notificationRoutes);

app.use((req, res) => res.status(404).json({ message: 'Route not found' }));

app.use((err, req, res, next) => {
  console.error('[unhandled]', err.message);
  res.status(500).json({ message: 'Internal server error' });
});

const start = async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);
    console.log('[notification-service] Connected to MongoDB');

    await connectProducer();
    if (process.env.RABBITMQ_URL) await startEmailQueue(process.env.RABBITMQ_URL);
    await startConsumer();

    app.listen(PORT, () =>
      console.log(`[notification-service] Running on port ${PORT}`)
    );
  } catch (err) {
    console.error('[notification-service] Startup failed:', err.message);
    process.exit(1);
  }
};

start();
