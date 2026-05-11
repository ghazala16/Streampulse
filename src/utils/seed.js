// src/utils/seed.js
require('dotenv').config();
const { PrismaClient } = require('@prisma/client');
const { generateApiKey } = require('../middleware/auth');

const prisma = new PrismaClient();

async function seed() {
  console.log('🌱 Seeding StreamPulse...\n');

  // Create a root/admin API key
  const { rawKey, keyHash, prefix } = generateApiKey();

  const key = await prisma.apiKey.upsert({
    where: { keyHash },
    update: {},
    create: {
      name: 'Root Admin Key',
      keyHash,
      prefix,
      scopes: ['*'],
      rateLimit: 100000,
    },
  });

  console.log('✅ Root API Key created:');
  console.log('─'.repeat(60));
  console.log(`  Name:     ${key.name}`);
  console.log(`  Prefix:   ${key.prefix}`);
  console.log(`  Key:      ${rawKey}`);
  console.log('─'.repeat(60));
  console.log('\n⚠️  Store this key securely! It will not be shown again.\n');

  // Create a sample alert
  await prisma.alert.upsert({
    where: { id: '00000000-0000-0000-0000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'High Error Rate',
      description: 'Fires when 5xx error rate exceeds 5% over 5 minutes',
      condition: {
        metric: 'error_rate',
        operator: '>',
        threshold: 5,
        window: 300,
      },
      channels: [
        { type: 'webhook', url: 'https://webhook.site/streampulse-demo' }
      ],
      cooldownMins: 10,
    },
  });

  await prisma.alert.upsert({
    where: { id: '00000000-0000-0000-0000-000000000002' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000002',
      name: 'Login Failure Rate',
      description: 'Fires when login failure rate exceeds 30%',
      condition: {
        metric: 'failed_login_rate',
        operator: '>',
        threshold: 30,
        window: 600,
      },
      channels: [
        { type: 'webhook', url: 'https://webhook.site/streampulse-demo' }
      ],
      cooldownMins: 5,
    },
  });

  console.log('✅ Sample alerts created\n');
  console.log('🚀 Seed complete! Run: npm start\n');

  await prisma.$disconnect();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
