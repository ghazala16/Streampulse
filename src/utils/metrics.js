// src/utils/metrics.js
const client = require('prom-client');

// Enable default Node.js metrics (CPU, memory, event loop lag, GC, etc.)
const register = new client.Registry();
client.collectDefaultMetrics({ register, prefix: 'streampulse_node_' });

// ─── HTTP Metrics ────────────────────────────────────────────────────────────

const httpRequestDuration = new client.Histogram({
  name: 'streampulse_http_request_duration_seconds',
  help: 'Duration of HTTP requests in seconds',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

const httpRequestTotal = new client.Counter({
  name: 'streampulse_http_requests_total',
  help: 'Total number of HTTP requests',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

const httpRequestsInFlight = new client.Gauge({
  name: 'streampulse_http_requests_in_flight',
  help: 'Number of HTTP requests currently being processed',
  registers: [register],
});

// ─── Event Ingestion Metrics ─────────────────────────────────────────────────

const eventsIngestedTotal = new client.Counter({
  name: 'streampulse_events_ingested_total',
  help: 'Total events ingested by type and source',
  labelNames: ['event_type', 'source', 'severity'],
  registers: [register],
});

const eventsBatchSize = new client.Histogram({
  name: 'streampulse_events_batch_size',
  help: 'Number of events per batch ingestion request',
  buckets: [1, 5, 10, 25, 50, 100, 250, 500],
  registers: [register],
});

const eventProcessingDuration = new client.Histogram({
  name: 'streampulse_event_processing_duration_seconds',
  help: 'Time to process and persist an event batch',
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1],
  registers: [register],
});

// ─── Anomaly Detection Metrics ───────────────────────────────────────────────

const anomaliesDetected = new client.Counter({
  name: 'streampulse_anomalies_detected_total',
  help: 'Total login anomalies detected',
  labelNames: ['type', 'severity'],
  registers: [register],
});

const alertsFired = new client.Counter({
  name: 'streampulse_alerts_fired_total',
  help: 'Total alerts fired',
  labelNames: ['alert_name', 'channel'],
  registers: [register],
});

// ─── Redis Metrics ───────────────────────────────────────────────────────────

const redisOperationDuration = new client.Histogram({
  name: 'streampulse_redis_operation_duration_seconds',
  help: 'Duration of Redis operations',
  labelNames: ['operation', 'status'],
  buckets: [0.0001, 0.0005, 0.001, 0.005, 0.01, 0.05],
  registers: [register],
});

const redisConnected = new client.Gauge({
  name: 'streampulse_redis_connected',
  help: '1 if Redis is connected, 0 otherwise',
  registers: [register],
});

// ─── Database Metrics ────────────────────────────────────────────────────────

const dbQueryDuration = new client.Histogram({
  name: 'streampulse_db_query_duration_seconds',
  help: 'Duration of database queries',
  labelNames: ['operation', 'model'],
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.5, 1],
  registers: [register],
});

const dbConnectionPoolSize = new client.Gauge({
  name: 'streampulse_db_connection_pool_size',
  help: 'Database connection pool size',
  registers: [register],
});

// ─── Rate Limit Metrics ──────────────────────────────────────────────────────

const rateLimitHits = new client.Counter({
  name: 'streampulse_rate_limit_hits_total',
  help: 'Total rate limit hits by API key prefix',
  labelNames: ['key_prefix', 'route'],
  registers: [register],
});

// ─── Business Metrics ────────────────────────────────────────────────────────

const activeApiKeys = new client.Gauge({
  name: 'streampulse_active_api_keys',
  help: 'Number of active API keys',
  registers: [register],
});

const eventsStoredTotal = new client.Gauge({
  name: 'streampulse_events_stored_total',
  help: 'Total events stored in database',
  registers: [register],
});

module.exports = {
  register,
  httpRequestDuration,
  httpRequestTotal,
  httpRequestsInFlight,
  eventsIngestedTotal,
  eventsBatchSize,
  eventProcessingDuration,
  anomaliesDetected,
  alertsFired,
  redisOperationDuration,
  redisConnected,
  dbQueryDuration,
  dbConnectionPoolSize,
  rateLimitHits,
  activeApiKeys,
  eventsStoredTotal,
};
