# Backend test suite

Run `npm test` from the repository root. The runner executes seven suites in order and stops at the first failure. Each suite starts a real Express API with a fresh MongoDB Memory Server database; the smoke suite also starts `app.js` as a separate process. No production database or payment service is used.

| Command | Purpose |
|---|---|
| `npm run test:smoke` | Health, login, booking, cart, checkout, cash collection, session end, cleaning, day close, real process startup and shutdown |
| `npm run test:api` | Contract and expected status codes for all 57 registered API routes; anonymous and wrong-role checks for every protected staff route; mock online capture and retry |
| `node --test test/suite/bookingApproval.test.js` | Browser-bound requests, staff approval, competing guests, concurrent completion retries, rejection, expiry, abandoned claim recovery, and day close |
| `npm run test:failure` | Malformed input, CSRF, foreign origin, oversized body, missing routes, unhealthy database ping, rejected promises, sanitized 500 responses, released operation counters, checkout retry, mock gateway outage recovery |
| `npm run test:stress` | Bounded demo load: 12 competing bookings, 12 cart writes, 12 checkouts and 60 concurrent reads |
| `npm run test:security` | Existing attack regression suite: JWT forgery and replay, CSRF, injection, IDOR, price tampering, rate limits and security headers |
| `npm run test:turnover` | Existing lifecycle regression suite: expiry, cash settlement, cleanup retries, turnover estimates, archiving and offline recovery |

The API contract test reads route declarations from `app.js` and the four API routers. It records requests made by the test client and fails if a registered method/path was not exercised. When a route is added, add a real request and response assertion to `contract.test.js`. Route coverage means each handler is exercised; it does not claim every possible input combination is tested.

Expected response classes are checked as part of each scenario: `200` for successful operations, `400` for invalid input or empty checkout, `401` for missing or wrong-role credentials, `403` for CSRF or origin failures, `404` for missing resources/routes, `409` for conflicting state, `413` for oversized JSON, `429` for rate limiting in the security regression, `500` for injected failures with no internal details, and `503` for an unhealthy health check. Every response must be JSON. Requests have deadlines so a hung promise fails the test instead of hanging the run.

Failure injection replaces model methods only inside the test process and restores them immediately. It verifies that Express catches rejected async handlers, the day gate decrements its in-flight counter, and a failed checkout can retry without duplicate orders. The database ping timeout test uses a never-settling promise and expects `/api/health` to return `503` within its 1.5-second server deadline.

The stress suite is deliberately small enough for a demo project and a developer laptop. It checks correctness and bounded completion under contention, not a production throughput target. Use a separate staging environment and a dedicated load tool before making production capacity claims.
