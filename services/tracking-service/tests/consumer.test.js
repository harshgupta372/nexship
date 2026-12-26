const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Tracking = require('../src/models/Tracking');
const express = require('express');
const request = require('supertest');
const routes = require('../src/routes/tracking');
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

const created = { orderId: 'o1', customerId: 'c1', createdAt: '2026-01-01T10:00:00Z' };
const picked = { orderId: 'o1', status: 'PICKED_UP', updatedBy: 'a1', updatedAt: '2026-01-01T11:00:00Z' };

test('redelivered events do not duplicate the timeline', async () => {
  await HANDLERS['order.created'](created);
  await HANDLERS['order.status.updated'](picked);
  await HANDLERS['order.status.updated'](picked);
  await HANDLERS['order.created'](created);

  const doc = await Tracking.findOne({ orderId: 'o1' });
  expect(doc.timeline.map((e) => e.status)).toEqual(['CREATED', 'PICKED_UP']);
  expect(doc.currentStatus).toBe('PICKED_UP');
});

test('a status update for an unknown order fails so it is retried', async () => {
  await expect(HANDLERS['order.status.updated'](picked)).rejects.toThrow('No tracking record');
});

test('only the owner, the assigned agent and admins can read tracking', async () => {
  await HANDLERS['order.created'](created);
  await HANDLERS['order.status.updated']({ ...picked, agentId: 'a1' });
  const app = express().use('/tracking', routes);
  const status = async (role, id) =>
    (await request(app).get('/tracking/o1').set({ 'x-user-role': role, 'x-user-id': id })).status;

  expect(await status('CUSTOMER', 'c1')).toBe(200);
  expect(await status('AGENT', 'a1')).toBe(200);
  expect(await status('ADMIN', 'x')).toBe(200);
  expect(await status('CUSTOMER', 'c2')).toBe(403);
  expect(await status('AGENT', 'a2')).toBe(403);
});
