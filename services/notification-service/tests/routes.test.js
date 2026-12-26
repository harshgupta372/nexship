const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const NotificationLog = require('../src/models/NotificationLog');
const routes = require('../src/routes/notifications');

let mongod;
beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

test('customers see only their own logs and agents none', async () => {
  await NotificationLog.create({ orderId: 'o1', customerId: 'c1', event: 'order.created', recipient: 'c@test.com', subject: 's', success: true });
  const app = express().use('/notifications', routes);
  const get = (role, id) => request(app).get('/notifications/o1').set({ 'x-user-role': role, 'x-user-id': id });

  expect((await get('CUSTOMER', 'c1')).body.logs).toHaveLength(1);
  expect((await get('CUSTOMER', 'c2')).body.logs).toHaveLength(0);
  expect((await get('ADMIN', 'x')).body.logs).toHaveLength(1);
  expect((await get('AGENT', 'a1')).status).toBe(403);
});
