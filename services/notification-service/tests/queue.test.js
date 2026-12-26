const { handleJob } = require('../src/email/queue');

const channel = () => ({ sendToQueue: jest.fn((q, c, o, cb) => cb()), ack: jest.fn(), nack: jest.fn() });
const job = (attempts) => ({ content: Buffer.from('{}'), properties: { headers: { 'x-attempts': attempts } } });
const fail = async () => { throw new Error('SMTP down'); };

test('a delivered job is acked', async () => {
  const ch = channel();
  await handleJob(ch, job(0), async () => {});
  expect(ch.ack).toHaveBeenCalled();
  expect(ch.sendToQueue).not.toHaveBeenCalled();
});

test('a failed job is retried, then dead-lettered on the third attempt', async () => {
  const ch = channel();
  await handleJob(ch, job(0), fail);
  await handleJob(ch, job(2), fail);
  expect(ch.sendToQueue.mock.calls.map((c) => c[0])).toEqual(['email.jobs.retry', 'email.jobs.dead']);
});

test('the job is requeued if it cannot be moved', async () => {
  const ch = channel();
  ch.sendToQueue = jest.fn((q, c, o, cb) => cb(new Error('broker down')));
  await handleJob(ch, job(0), fail);
  expect(ch.nack).toHaveBeenCalled();
  expect(ch.ack).not.toHaveBeenCalled();
});
