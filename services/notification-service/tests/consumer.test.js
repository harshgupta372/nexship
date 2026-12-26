jest.mock('../src/mailer/transporter', () => ({ sendMail: jest.fn() }));
jest.mock('../src/kafka/producer', () => ({ publishEvent: jest.fn().mockResolvedValue() }));
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { sendMail } = require('../src/mailer/transporter');
const NotificationLog = require('../src/models/NotificationLog');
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

const event = { orderId: 'o1', customerId: 'c1', customerEmail: 'c@test.com', status: 'CREATED' };

beforeEach(() => sendMail.mockReset().mockResolvedValue());

test('a redelivered event does not send a second email', async () => {
  await HANDLERS['order.created'](event);
  await HANDLERS['order.created'](event);
  expect(sendMail).toHaveBeenCalledTimes(1);
});

test('a failed email is logged and thrown so it is retried', async () => {
  sendMail.mockRejectedValueOnce(new Error('SMTP down'));
  await expect(HANDLERS['order.created'](event)).rejects.toThrow('SMTP down');
  await HANDLERS['order.created'](event);
  expect(sendMail).toHaveBeenCalledTimes(2);
  expect(await NotificationLog.countDocuments({ success: true })).toBe(1);
});
