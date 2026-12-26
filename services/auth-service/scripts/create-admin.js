// Creates an ADMIN, or promotes an existing user. Admins cannot self-register.
// Usage: docker compose exec -e ADMIN_EMAIL -e ADMIN_PASSWORD auth-service node scripts/create-admin.js
require('dotenv').config();
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const User = require('../src/models/User');

const main = async () => {
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD || '';
  if (!email) throw new Error('Set ADMIN_EMAIL');

  await mongoose.connect(process.env.MONGO_URI);
  const user = await User.findOne({ email });

  if (user) {
    user.role = 'ADMIN';
    await user.save();
    console.log(`Promoted ${email} to ADMIN (password unchanged)`);
  } else {
    if (password.length < 12) throw new Error('ADMIN_PASSWORD needs at least 12 characters');
    await User.create({ name: 'Admin', email, hashedPassword: await bcrypt.hash(password, 12), role: 'ADMIN' });
    console.log(`Created ADMIN ${email}`);
  }
};

main()
  .catch((err) => { console.error(err.message); process.exitCode = 1; })
  .finally(() => mongoose.disconnect());
