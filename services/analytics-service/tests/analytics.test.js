const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const express = require('express');
const request = require('supertest');
const OrderEvent = require('../src/models/OrderEvent');
const routes = require('../src/routes/analytics');
const { HANDLERS } = require('../src/kafka/consumer');

let mongod;
beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
afterEach(async () => {
  await mongoose.connection.db.dropDatabase();
});

const app = express().use('/analytics', routes);
const get = (path) => request(app).get(`/analytics/${path}`).set('x-user-role', 'ADMIN');
const base = { orderId: 'o1', customerId: 'c1', agentId: 'a1' };

const seed = async () => {
  await HANDLERS['user.registered']({ userId: 'c1', role: 'CUSTOMER', registeredAt: '2026-01-01T09:00:00Z' });
  await HANDLERS['order.created']({ ...base, agentId: null, status: 'CREATED', createdAt: '2026-01-01T10:00:00Z' });
  await HANDLERS['order.assigned']({ ...base, status: 'ASSIGNED', assignedAt: '2026-01-01T11:00:00Z' });
  await HANDLERS['order.status.updated']({ ...base, status: 'ASSIGNED', updatedAt: '2026-01-01T11:00:00Z' });
  await HANDLERS['notification.sent']({ orderId: 'o1', customerId: 'c1', event: 'order.status.updated', success: true, sentAt: '2026-01-01T12:00:00Z' });
};

test('redelivery is not counted twice', async () => {
  await seed();
  const before = await OrderEvent.countDocuments();
  await seed();
  expect(await OrderEvent.countDocuments()).toBe(before);
});

test('user and notification events do not distort order metrics', async () => {
  await seed();
  expect((await get('summary')).body.totalOrders).toBe(1);
  expect((await get('orders-by-status')).body.breakdown).toEqual([{ status: 'ASSIGNED', count: 1 }]);
  expect((await get('agent-performance')).body.agents[0].assigned).toBe(1);
});
