// src/utils/db.js
const { PrismaClient } = require('@prisma/client');
const logger = require('./logger');
const { dbQueryDuration } = require('./metrics');

const prisma = new PrismaClient({
  log: [
    { emit: 'event', level: 'query' },
    { emit: 'event', level: 'error' },
    { emit: 'event', level: 'warn' },
  ],
});

// Log slow queries (>500ms)
prisma.$on('query', (e) => {
  const duration = e.duration / 1000; // convert to seconds
  if (e.duration > 500) {
    logger.warn('Slow database query detected', {
      query: e.query,
      duration_ms: e.duration,
      params: e.params,
    });
  }
  // Record query duration per model extracted from query
  const model = extractModel(e.query);
  dbQueryDuration.observe({ operation: 'query', model }, duration);
});

prisma.$on('error', (e) => {
  logger.error('Prisma error', { target: e.target, message: e.message });
});

function extractModel(query) {
  // Simple extraction of table name from SQL query
  const match = query.match(/FROM\s+"?(\w+)"?|INTO\s+"?(\w+)"?|UPDATE\s+"?(\w+)"?/i);
  return match ? (match[1] || match[2] || match[3] || 'unknown') : 'unknown';
}

// Graceful shutdown
async function disconnectDb() {
  await prisma.$disconnect();
  logger.info('Database disconnected');
}

module.exports = { prisma, disconnectDb };
