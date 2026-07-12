# NexShip — Day 2 Progress Log
**Date:** 2026-06-23

---

## Summary

Day 2 was all about hardening and closing out the project. Added end-to-end request ID tracing so any failure can be grepped across all 6 services in one shot, wrote 42 Jest integration tests covering auth and order service with real MongoDB in RAM, fixed and restructured the Jenkins CI/CD pipeline so tests block deployments, wrote a full README, and added Prometheus + Grafana monitoring with a pre-built dashboard that auto-loads on startup. Project is now complete.

---

## What Was Built

### 1. Distributed Request ID Tracing

**What:** Every HTTP request gets a UUID stamped at the gateway. That UUID travels through HTTP headers and into Kafka message payloads, so every service logs it.

**Why:** Without this, debugging a failure across 6 services is guesswork. With it, you grep one UUID and see the full chain — what gateway received, what order-service created, what Kafka delivered, where it stopped.

**How it works:**
```
Client hits gateway
  → gateway stamps x-request-id: a9849579-... (UUID, generated if not provided)
  → order-service logs [order-service] x-request-id:a9849579... order created: <id>
  → order-service embeds requestId in Kafka event payload
  → tracking-service logs [tracking] x-request-id:a9849579... order created: <id>
  → analytics-service logs [analytics] x-request-id:a9849579... recorded: order.created
```

**Files changed:**
- `gateway/index.js` — UUID stamp middleware, forwarded in proxyReq handler
- `gateway/package.json` — added `uuid` dependency
- `services/order-service/src/routes/orders.js` — `requestId` extracted and passed to all `publishEvent()` calls
- `services/tracking-service/src/kafka/consumer.js` — logs requestId on every consumed message
- `services/analytics-service/src/kafka/consumer.js` — logs requestId on every consumed message

**Verified working:** placed real order, all 4 service logs showed same UUID for that request.

---

### 2. Rate Limiting (Auth Service)

**What:** IP-based rate limits on all three auth endpoints using `express-rate-limit` (in-memory).

| Endpoint | Limit | Window |
|----------|-------|--------|
| POST /auth/login | 5 requests | 15 minutes |
| POST /auth/register | 10 requests | 1 hour |
| POST /auth/refresh | 20 requests | 15 minutes |

**Why:** Prevents brute force on login, credential stuffing, and token refresh abuse.

**Implementation detail:** `skip: () => process.env.NODE_ENV === 'test'` added to all limiters so Jest tests don't hit 429.

**Files changed:**
- `services/auth-service/src/routes/auth.js` — three rate limiter instances, applied as middleware to each route
- `services/auth-service/package.json` — added `express-rate-limit`

**Verified working:** 6th login attempt returns 429 with message "Too many login attempts, please try again after 15 minutes".

---

### 3. Jest Integration Tests — 42 Tests Total

**What:** Full integration test suites for auth-service and order-service using real MongoDB (in-memory) and mocked Kafka.

**Auth Service — 18 tests:**

| Group | Tests |
|-------|-------|
| POST /auth/register | Valid data → 201, response never leaks hashed password, duplicate email → 409, missing name/email/password → 400, password under 6 chars → 400, invalid role → 400 |
| POST /auth/login | Valid credentials → 200 + tokens, wrong password → 401, unknown email → 401 (same message — no enumeration), missing password → 400 |
| POST /auth/refresh | Valid token → 200 + new rotated pair, reused token → 401 (replay attack blocked), invalid token → 401, missing token → 400 |
| POST /auth/logout | Token invalidated after logout, subsequent refresh → 401, unknown token → 200 (no enumeration), missing token → 400 |

**Order Service — 24 tests:**

| Group | Tests |
|-------|-------|
| POST /orders | Customer creates → 201, agent/admin blocked → 403, missing origin → 400, weight ≤ 0 → 400 |
| GET /orders | Customer sees only own, admin sees all, agent sees only assigned |
| GET /orders/:id | Owner fetch → 200, cross-customer blocked → 403, admin any → 200, 404 |
| PATCH /orders/:id/assign | Admin assigns → 200 + ASSIGNED status, customer/agent → 403, double-assign → 400, missing agentId → 400 |
| PATCH /orders/:id/status | Agent updates own → 200, admin updates any → 200, customer → 403, invalid transition → 400 with allowed list, full ASSIGNED → DELIVERED happy path, 404 |

**Test infrastructure:**
- `mongodb-memory-server` — spins up real MongoDB in RAM, no Docker needed, auto-destroyed after tests
- `supertest` — HTTP requests against Express app without a real port
- `jest.mock('../src/kafka/producer')` — Kafka mocked in order-service tests, no broker needed
- Rate limiting skipped via `NODE_ENV=test`

**Key bug found by tests:** `requestId` was used but never extracted in `PATCH /orders/:id/status` handler — would've caused 500s in production. Tests caught it before it shipped.

**Also fixed:** JWT refresh token rotation failed when two tokens generated within same second (identical JWT payload = identical string). Fixed by adding `jti: Date.now().toString()` to refresh token payload — ensures uniqueness at millisecond precision.

**Files created:**
- `services/auth-service/src/app.js` — Express app extracted from index.js (enables testing without starting server)
- `services/order-service/src/app.js` — same pattern
- `services/auth-service/jest.config.js`
- `services/order-service/jest.config.js`
- `services/auth-service/tests/setup.js` — sets NODE_ENV=test and JWT secrets
- `services/order-service/tests/setup.js`
- `services/auth-service/tests/auth.test.js`
- `services/order-service/tests/orders.test.js`

**Files changed:**
- `services/auth-service/index.js` — now imports from `src/app.js`
- `services/order-service/index.js` — now imports from `src/app.js`
- Both `package.json` files — added `mongodb-memory-server` as devDependency

---

### 4. Jenkins CI/CD Pipeline — Test Stage Fixed

**What:** Restructured Jenkinsfile pipeline. Old version built Docker images first, then ran tests inside them. New version runs tests first, blocks the build on failure.

**New pipeline order:**
```
Test → Build → Push → Deploy
```

**Why the order matters:**
- Old: build takes 5 min → test → discover code was broken from the start
- New: test in 10 seconds → if broken, abort before wasting any build time

**Key changes:**
1. Test stage runs `npm ci && npm test` on source directly — not inside Docker
2. Only auth-service and order-service tested (tracking/notification/analytics have no tests yet — comment in Jenkinsfile marks where to add them)
3. JWT secrets injected as env vars at CI level — no `.env` files needed on Jenkins agent
4. `MONGOMS_DOWNLOAD_DIR` set to workspace path — caches MongoDB binary between Jenkins runs, avoids re-download on every build
5. `jest --ci` flag added — disables watch mode, treats warnings as errors, correct for pipelines
6. `docker logout || true` — won't fail pipeline if logout is called when not logged in

**Files changed:**
- `Jenkinsfile` — full rewrite of Test stage, reordered stages

---

### 5. README

**What:** Complete project README covering everything a recruiter or engineer needs to understand, run, and evaluate NexShip.

**Sections:**
- What NexShip is (2 sentences)
- ASCII architecture diagram
- Tech stack table
- Local setup (`docker-compose up --build`)
- Environment variables for all services
- Full API reference with role requirements and status flow diagram
- End-to-end curl example (register → login → place order → assign → track)
- How to run tests
- CI/CD pipeline explanation
- 4 key design decisions with "why" explanations (Kafka over HTTP, separate DBs, refresh token rotation, request ID tracing)
- Project structure tree

**Files created:**
- `README.md`

---

### 6. Prometheus + Grafana Monitoring

**What:** Full metrics stack — Prometheus scrapes all 6 services every 15s, Grafana visualizes with a pre-built dashboard that auto-provisions on startup.

**Metrics collected:**

| Metric | Type | Labels | Where |
|--------|------|--------|-------|
| `nexship_http_requests_total` | Counter | method, route, status, service | gateway, auth, order |
| `nexship_http_request_duration_seconds` | Histogram | method, route, service | gateway, auth, order |
| `nexship_auth_logins_total` | Counter | result (success/failure) | auth-service |
| `nexship_auth_registrations_total` | Counter | — | auth-service |
| `nexship_orders_created_total` | Counter | — | order-service |
| `nexship_orders_status_updated_total` | Counter | status | order-service |
| `nexship_agents_assigned_total` | Counter | — | order-service |
| `nexship_kafka_messages_processed_total` | Counter | topic, service | tracking, analytics, notification |
| `nexship_node_*` | Various | — | all services (default prom-client: heap, CPU, GC, event loop lag) |

**Grafana dashboard panels (auto-loads on startup):**
1. HTTP Requests/sec by service (timeseries)
2. Request Duration p95 by service (timeseries)
3. Total Orders Created (stat, green background)
4. Cancelled Orders (stat, red if > 0)
5. Auth Login Rate — success vs failure (timeseries)
6. Kafka Messages Processed/sec by topic + service (timeseries)
7. Node.js Heap Memory by service (timeseries)

**Access:**
- Prometheus: `http://localhost:9090`
- Grafana: `http://localhost:3006` — login: `admin` / `nexship`

**How auto-provisioning works:**
- `monitoring/grafana/provisioning/datasources/prometheus.yml` — Grafana loads Prometheus datasource on startup
- `monitoring/grafana/provisioning/dashboards/nexship.yml` — tells Grafana where to find dashboard JSON
- `monitoring/grafana/dashboards/nexship.json` — pre-built NexShip dashboard

**Implementation pattern:** Each service has `src/metrics.js` that creates its own Prometheus `Registry` and exports named counters/histograms. Routes/consumers import and increment them. `app.js`/`index.js` adds `/metrics` endpoint for Prometheus to scrape.

**Security:** Gateway's `/metrics` added to `PUBLIC_PATHS` so Prometheus can scrape it without a JWT token. Other service `/metrics` endpoints are on internal Docker network only, not reachable through the gateway.

**Files created:**
- `monitoring/prometheus.yml` — scrape config for all 6 services
- `monitoring/grafana/provisioning/datasources/prometheus.yml`
- `monitoring/grafana/provisioning/dashboards/nexship.yml`
- `monitoring/grafana/dashboards/nexship.json`
- `services/*/src/metrics.js` — metrics module for every service
- `gateway/src/metrics.js`

**Files changed:**
- `gateway/index.js` — HTTP metrics middleware + `/metrics` endpoint
- `gateway/src/middleware/auth.js` — added `GET:/metrics` to PUBLIC_PATHS
- `services/auth-service/src/app.js` — HTTP metrics middleware + `/metrics`
- `services/order-service/src/app.js` — HTTP metrics middleware + `/metrics`
- `services/tracking-service/index.js` — `/metrics` endpoint
- `services/analytics-service/index.js` — `/metrics` endpoint
- `services/notification-service/index.js` — `/metrics` endpoint
- `services/auth-service/src/routes/auth.js` — login/register counters
- `services/order-service/src/routes/orders.js` — order/status/assign counters
- `services/tracking-service/src/kafka/consumer.js` — Kafka counter
- `services/analytics-service/src/kafka/consumer.js` — Kafka counter
- `services/notification-service/src/kafka/consumer.js` — Kafka counter
- `docker-compose.yml` — added prometheus + grafana services + grafana-data volume
- All 6 `package.json` files — added `prom-client: ^15.1.3`

---

## Project Status — Complete

| Component | Status |
|-----------|--------|
| Auth Service | Done — 18 Jest tests |
| Order Service | Done — 24 Jest tests |
| Tracking Service | Done |
| Notification Service | Done |
| Analytics Service | Done |
| API Gateway | Done |
| Docker Compose | Done |
| Frontend | Done (basic) |
| Rate Limiting | Done — auth endpoints |
| Request ID Tracing | Done — end-to-end verified |
| Jest Tests | Done — 42 tests |
| Jenkins CI/CD | Done — test stage blocks deploy |
| Prometheus + Grafana | Done — auto-provisioned dashboard |
| README | Done |

---

## Interview Talking Points Built This Session

**"How do you debug failures in a microservices system?"**
Request ID tracing — every request gets a UUID at the gateway, propagated through headers and Kafka payloads. One grep across all service logs shows the full chain for any request.

**"How do you ensure code quality before it ships?"**
42 Jest integration tests with real MongoDB (in-memory). Jenkinsfile runs them before Docker build — if any test fails, pipeline aborts, no image is built, nothing deploys.

**"How do you prevent brute force on auth?"**
Express-rate-limit on login (5/15min), register (10/1hr), refresh (20/15min). In-memory per instance — production would need Redis for distributed rate limiting.

**"How do you monitor a microservices system?"**
prom-client in every service exposes /metrics. Prometheus scrapes all 6 every 15 seconds. Grafana dashboard shows HTTP request rates, latency p95, business metrics (orders created, Kafka throughput, auth success/failure), and Node.js process health.

**"What's the difference between rate limiting in-memory vs Redis?"**
In-memory resets on restart and doesn't share state across multiple instances. If you run 3 instances of auth-service behind a load balancer, each tracks its own 5-attempt counter — attacker gets 15 total. Redis fixes this: shared counter across all instances. Current implementation is single-instance appropriate.
