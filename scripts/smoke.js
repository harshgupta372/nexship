// End-to-end check against a running `docker compose` stack.
const { execSync } = require('child_process');
const assert = require('assert');

const BASE = 'http://localhost:3000';
const PASSWORD = 'smoke-test-password';

const call = async (method, path, body, token) => {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const ok = async (...args) => {
  const res = await call(...args);
  assert(res.status < 300, `${args[0]} ${args[1]} -> ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
};

const eventually = async (label, check) => {
  for (let i = 0; i < 60; i += 1) {
    if (await check().catch(() => false)) return console.log(`ok: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`timed out: ${label}`);
};

const login = (email) => ok('POST', '/auth/login', { email, password: PASSWORD });

const main = async () => {
  // Give consumer groups time to join: they only read messages sent after joining.
  await new Promise((resolve) => setTimeout(resolve, 30000));

  const id = Date.now();
  const customer = `customer${id}@example.com`;
  const agent = `agent${id}@example.com`;
  const admin = `admin${id}@example.com`;

  const denied = await call('POST', '/auth/register', { name: 'Eve', email: admin, password: PASSWORD, role: 'ADMIN' });
  assert.strictEqual(denied.status, 400, 'ADMIN self-registration must be rejected');

  await ok('POST', '/auth/register', { name: 'Customer', email: customer, password: PASSWORD, role: 'CUSTOMER' });
  await ok('POST', '/auth/register', { name: 'Agent', email: agent, password: PASSWORD, role: 'AGENT' });
  execSync('docker compose exec -T -e ADMIN_EMAIL -e ADMIN_PASSWORD auth-service node scripts/create-admin.js', {
    env: { ...process.env, ADMIN_EMAIL: admin, ADMIN_PASSWORD: PASSWORD },
    stdio: 'inherit',
  });

  const c = await login(customer);
  const a = await login(agent);
  const boss = await login(admin);

  const place = { address: '1 Test Road', city: 'Noida', pincode: '201301' };
  const { order } = await ok('POST', '/orders', { origin: place, destination: place, packageDetails: { weight: 1 } }, c.accessToken);
  const tracking = () => ok('GET', `/tracking/${order._id}`, undefined, c.accessToken);
  await eventually('order reached tracking', async () => JSON.stringify(await tracking()).includes('CREATED'));

  await ok('PATCH', `/orders/${order._id}/assign`, { agentId: a.user.id || a.user._id }, boss.accessToken);
  await ok('PATCH', `/orders/${order._id}/status`, { status: 'PICKED_UP' }, a.accessToken);
  await eventually('status reached tracking', async () => JSON.stringify(await tracking()).includes('PICKED_UP'));

  await eventually('analytics sees the order', async () => {
    const res = await ok('GET', '/analytics/orders-by-status', undefined, boss.accessToken);
    return res.breakdown.some((row) => row.status === 'PICKED_UP');
  });

  // SMTP credentials are placeholders here, so emails fail and must be dead-lettered.
  await eventually('failed email reached the dead-letter topic', async () => {
    const topics = execSync('docker compose exec -T kafka kafka-topics --bootstrap-server localhost:9092 --list').toString();
    return topics.includes('order.created.notification.dlq');
  });
};

main().catch((err) => { console.error(err.message); process.exit(1); });
