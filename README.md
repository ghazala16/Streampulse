# StreamPulse — Real-Time Event Analytics & Alerting Platform

> A production-grade event ingestion and analytics API with live monitoring, anomaly detection, and intelligent alerting.

## Architecture Overview

```
                    ┌──────────────────────────────────────────┐
                    │              StreamPulse API              │
  Client/SDK  ────► │  Express + Helmet + Compression + CORS   │
                    │         Port 3000                         │
                    └───────────┬──────────────────────────────┘
                                │
              ┌─────────────────┼──────────────────┐
              ▼                 ▼                  ▼
      ┌───────────────┐  ┌──────────┐   ┌─────────────────┐
      │  PostgreSQL   │  │  Redis   │   │   Prometheus    │
      │  (Prisma ORM) │  │  Cache   │   │   /metrics      │
      │  Events       │  │  Rate    │   │   ← scrape      │
      │  Audit Logs   │  │  Limits  │   │                 │
      │  Alerts       │  │  Windows │   └────────┬────────┘
      └───────────────┘  └──────────┘            │
                                                  ▼
                                         ┌─────────────────┐
                                         │    Grafana      │
                                         │  Dashboards     │
                                         │   Port 3001     │
                                         └─────────────────┘
```

## Tech Stack

| Layer | Technology | Purpose |
|-------|-----------|---------|
| Runtime | Node.js 20 | API server |
| Framework | Express.js | HTTP routing |
| Database | PostgreSQL 16 + Prisma | Persistent storage & ORM |
| Cache/Rate-limit | Redis 7 | Sliding window rate limiting, caching, real-time windows |
| Observability | Prometheus + Grafana | Metrics scraping and dashboards |
| Logging | Winston + rotating files | Structured logging + audit trail in PostgreSQL |
| Containerization | Docker + Docker Compose | Reproducible deployment |

## Features

### Event Ingestion
- **Single & batch ingestion** (up to 500 events/request)
- **Flexible schema**: type, source, severity, userId, sessionId, payload, duration, statusCode
- **Real-time indexing** in Redis time-series windows
- **207 Multi-Status** response for partial batch failures

### Analytics API
- **Overview dashboard**: total events, error rates, active users, avg latency — with delta comparisons vs prior period
- **Time-series**: Bucketed event counts by minute/hour/day using PostgreSQL `date_trunc`
- **Top events**: Most frequent event types with avg duration
- **Error analysis**: Breakdown by source and type, recent errors feed
- **Login analytics**: Success/failure rates, top failing IPs

### Anomaly Detection
4 rule-based detectors running on every login event:

| Detector | Trigger | Severity |
|----------|---------|----------|
| Brute Force | >10 failed logins from same IP in 5 min | HIGH |
| Account Takeover | Successful login from new IP after 3+ failures | CRITICAL |
| Credential Stuffing | >50 failures targeting 5+ unique users from same IP | CRITICAL |
| Odd-Hour Login | First login between 12am–5am UTC | LOW |

### Alerting Engine
- **Metric-based rules**: `error_rate`, `event_rate`, `failed_login_rate`, `p95_latency`
- **Flexible conditions**: `>`, `<`, `>=`, `<=`, `==` operators with configurable windows
- **Cooldown periods** to prevent alert storms
- **Webhook delivery** with HMAC-SHA256 signature for security
- **Preview endpoint** to test if an alert would fire right now

### Security
- **API Key authentication**: SHA-256 hashed, never stored in plaintext
- **Scope-based authorization**: `events:write`, `events:read`, `analytics:read`, `alerts:manage`, `keys:manage`, `*`
- **Per-key rate limiting**: Sliding window using Redis sorted sets, configurable per key
- **Global IP rate limiting**: 60 req/min pre-auth
- **Helmet.js**: CSP, HSTS, X-Frame-Options, and more
- **Joi schema validation**: All inputs validated and sanitized before processing

### Observability
- **15+ custom Prometheus metrics**: HTTP rates, latencies (histogram), event counts, anomaly rates, Redis ops, DB query durations
- **7 alerting rules** in Prometheus for self-monitoring
- **Grafana dashboard** auto-provisioned with 10 panels
- **Structured JSON logging** via Winston with daily rotation (14 days) and compression
- **Audit trail**: Every mutating API call persisted to PostgreSQL with request ID and IP
- **Request correlation**: `X-Request-Id` header on every response

## Quick Start

### Prerequisites
- Docker & Docker Compose
- Node.js 20+ (for local dev)

### With Docker (Recommended)

```bash
# Clone the repository
git clone https://github.com/your-org/streampulse.git
cd streampulse

# Copy environment config
cp .env.example .env

# Start everything (API, Postgres, Redis, Prometheus, Grafana)
docker compose up -d

# Run database migrations
docker compose run --rm migrate

# Seed an initial API key
docker compose exec api node src/utils/seed.js
```

Services will be available at:
- **API**: http://localhost:3000
- **Grafana**: http://localhost:3001 (admin/admin)
- **Prometheus**: http://localhost:9090

### Local Development

```bash
npm install
npx prisma generate
npx prisma migrate dev
npm run seed
npm run dev
```

## API Reference

### Authentication
All `/api/*` routes require:
```
Authorization: Bearer sp_<prefix>_<token>
```

### Endpoints

#### Events
```
POST   /api/events           # Ingest a single event
POST   /api/events/batch     # Ingest up to 500 events
GET    /api/events           # List events (filterable)
GET    /api/events/:id       # Get single event
```

#### Analytics
```
GET    /api/analytics/overview     # Dashboard stats
GET    /api/analytics/timeseries   # Time-bucketed event counts
GET    /api/analytics/top-events   # Most frequent event types
GET    /api/analytics/errors       # Error breakdown
GET    /api/analytics/logins       # Login funnel + anomaly summary
```

#### API Keys
```
POST   /api/keys        # Create key (returns raw key once)
GET    /api/keys        # List keys
DELETE /api/keys/:id    # Revoke key
```

#### Alerts
```
POST   /api/alerts           # Create alert rule
GET    /api/alerts           # List alerts
GET    /api/alerts/:id/preview  # Preview current metric value
PATCH  /api/alerts/:id       # Enable/disable alert
DELETE /api/alerts/:id       # Delete alert
```

#### Observability
```
GET /health    # Liveness check (DB + Redis status)
GET /ready     # Readiness check
GET /metrics   # Prometheus metrics
```

### Example: Ingest a Login Event

```bash
curl -X POST http://localhost:3000/api/events \
  -H "Authorization: Bearer sp_your_key_here" \
  -H "Content-Type: application/json" \
  -d '{
    "type": "user.login.failed",
    "source": "auth-service",
    "severity": "WARN",
    "userId": "user_123",
    "payload": {
      "reason": "invalid_password",
      "attempt": 3
    },
    "duration": 45
  }'
```

Response:
```json
{
  "id": "550e8400-e29b-41d4-a716-446655440000",
  "type": "user.login.failed",
  "createdAt": "2024-01-15T10:30:00.000Z",
  "anomalies": [
    {
      "type": "brute_force",
      "severity": "HIGH",
      "confidence": 0.65,
      "details": {
        "ip": "192.168.1.100",
        "failedAttempts": 13,
        "window": "5 minutes",
        "recommendation": "Consider blocking this IP temporarily."
      }
    }
  ]
}
```

### Example: Create an Alert

```bash
curl -X POST http://localhost:3000/api/alerts \
  -H "Authorization: Bearer sp_your_key_here" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "High Error Rate",
    "condition": {
      "metric": "error_rate",
      "operator": ">",
      "threshold": 5,
      "window": 300
    },
    "channels": [
      { "type": "webhook", "url": "https://your-endpoint.com/alerts" }
    ],
    "cooldownMins": 10
  }'
```

## Production Considerations

- **Horizontal scaling**: The API is stateless. Run multiple instances behind a load balancer — Redis handles distributed rate limiting.
- **Database indexing**: Indexes on `(type, createdAt)`, `(source, createdAt)`, `(userId, createdAt)` for analytics query performance.
- **Log archival**: File logs rotate daily, compress, and are kept for 14 days. Audit logs in PostgreSQL are pruned at 90 days.
- **Graceful shutdown**: Handles `SIGTERM`/`SIGINT` — drains in-flight requests, disconnects DB and Redis cleanly.
- **Docker healthchecks** on all services ensure automatic restarts and correct startup order.

## Metrics Reference

Key Prometheus metrics exposed at `/metrics`:

| Metric | Type | Description |
|--------|------|-------------|
| `streampulse_http_request_duration_seconds` | Histogram | Request latency by method/route/status |
| `streampulse_http_requests_total` | Counter | Total requests |
| `streampulse_events_ingested_total` | Counter | Events by type/source/severity |
| `streampulse_events_batch_size` | Histogram | Events per batch request |
| `streampulse_anomalies_detected_total` | Counter | Anomalies by type and severity |
| `streampulse_alerts_fired_total` | Counter | Alerts fired by name and channel |
| `streampulse_redis_operation_duration_seconds` | Histogram | Redis op latency |
| `streampulse_redis_connected` | Gauge | Redis connectivity status |
| `streampulse_rate_limit_hits_total` | Counter | Rate limit rejections |
| `streampulse_active_api_keys` | Gauge | Active API key count |
