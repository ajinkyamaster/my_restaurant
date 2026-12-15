# Smart Restaurant Management System

An end-to-end QR-based restaurant ordering and table management system.

Built with a **Next.js** frontend and **Express.js** API backend, deployed as two independent services.

> **Live Demo:**  
> Frontend: [my-restaurant-frontend-43pp.onrender.com](https://my-restaurant-frontend-43pp.onrender.com)  
> Backend API: [my-restaurant-1-bdhy.onrender.com](https://my-restaurant-1-bdhy.onrender.com)

---

## Overview

Digitizes the dine-in workflow with staff-approved booking requests, table sessions, order stages, and predicted table readiness. No advance reservations are offered.

**Three role-based panels:** Customer · Manager · Admin

---

## Architecture

```
┌──────────────────────┐       ┌──────────────────────┐       ┌──────────────┐
│   Next.js Frontend   │──────▶│   Express.js API      │──────▶│   MongoDB    │
│   (Render - Static)  │ JSON  │   (Render - Server)   │       │   (Atlas)    │
└──────────────────────┘       └──────────────────────┘       └──────────────┘
```

The frontend was **migrated from server-rendered EJS templates to a Next.js (React) app**. The backend now serves only JSON API endpoints — all EJS views, SSR routes, and view-specific middlewares have been removed.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| **Frontend** | Next.js 16 (App Router), React, TypeScript, CSS Modules |
| **Backend** | Node.js, Express.js, MongoDB (Mongoose-free, native driver) |
| **Deployment** | Render (frontend + backend as separate services) |
| **Auth** | JWT access tokens (15 min) + rotating refresh tokens (7 days), httpOnly cookies |

The backend requires Node.js 20.19 or newer within the Node 20 release line.

---

## Customer Panel

### Table Booking
- **QR-Based:** The QR page pre-fills the table number. The guest enters a name and requests the table. The manager sees the request in the dashboard, confirms the guest is physically at that table, and approves it. The waiting booking page completes the booking automatically and receives the customer table session.
- **Manual Entry:** A guest can select a vacant table and use the same approval flow. Requests expire after five minutes; approval gives the guest five more minutes to complete the booking. The manager dashboard checks for new requests every five seconds, and the guest page checks its status every two seconds.
- **Staff code fallback:** Staff can still issue a six-digit code. The guest selects **Have a staff code?** on the booking page and enters it. Codes expire after five minutes and are consumed by the first successful booking.

The request is bound to an opaque, httpOnly browser cookie. Only that browser can complete its approved request. Approval alone does not occupy the table: completion atomically claims an available table, creates one session and booking, and sets its JWT cookie. A retry recovers that same session. If the guest leaves before completion, the approval expires; interrupted claims are reconciled and the table is released. A static QR or a typed table number does not prove physical presence, so staff should verify the guest before approving.

### Ordering Flow
1. Book a table → session created (links customer, table, cart)
2. Browse digital menu → add items to cart
3. Review cart → choose cash at counter or online demo payment → place an order
4. View order history

### Payment
- Checkout creates a `CASH/PENDING` order. The guest pays at the counter; only a manager can mark cash collected. The manager can void an unpaid order with a recorded reason.
- Online checkout creates an `ONLINE/PENDING` order, then the backend calls `POST /api/mock-gateway/charge` over loopback HTTP. The endpoint authenticates the server with an in-process key, returns a Promise after a fixed delay (1.5 seconds by default), and reports success with a deterministic transaction ID. The backend validates the reply and marks the order `CAPTURED`. This is a fake gateway: no real card, UPI, bank, or money transfer is involved.
- The checkout ID is the gateway idempotency key. The unique order index and conditional capture prevent duplicate orders and payments when requests race or retry. If the gateway call fails, the order and cart stay pending; retrying online checkout resumes the same order. After two minutes, reconciliation also retries interrupted online payments. A pending payment blocks session end, table release, and day close.
- The customer sees `PAY AT COUNTER` until staff confirms cash collection, or `DEMO PAID` after mock online success. The dashboard reports confirmed cash separately from demo online payments. Older demo orders remain labeled `SIMULATED`.

### End Session
- Customer ends session after dining and after every payment for that visit is settled. An expired visit also stays occupied while payment is pending.
- Clears the cart, invalidates the session, and anonymizes the name on its booking and orders.
- Moves the table to `CLEANING`. Staff must confirm cleaning and no payment can remain pending before it becomes `AVAILABLE` again. Orders remain for reporting.

---

## Manager Panel

- Secure login with JWT access and rotating refresh cookies
- View orders and advance them through `PLACED → ACCEPTED → PREPARING → READY → SERVED`.
- View the turnover board with predicted ready times, overdue alerts, and the estimate's data source. The board refreshes every 30 seconds.
- Approve or decline booking requests, issue short-lived fallback codes, and mark cleaned tables ready.
- Confirm cash collection or void unpaid cash orders with a reason. Each action records the manager and timestamp and can succeed only once.

---

## Admin Panel

- Dashboard with live stats (available, occupied, cleaning, orders, bookings, collected cash, demo online payments, cash pending, legacy simulated sales)
- CRUD: menu items & available tables; occupied/cleaning tables cannot be edited or deleted.
- View bookings with active, ended, or expired status
- Manage managers & admins (create, vacate)
- **Close Service Day:** waits for in-progress operations, rejects unresolved payments, archives bookings and orders without deleting history, closes open sessions, invalidates unused booking codes, and moves occupied tables to cleaning. Archived records are available from `GET /api/admin/archive?limit=50&offset=0` (both collections are paged independently).

---

## Smart Table Turnover

**State machine:** `AVAILABLE → OCCUPIED → CLEANING → AVAILABLE`. Booking requires an available table and either manager approval of a browser-bound request or a staff-issued fallback code. Ending a session or its three-hour expiry moves the table to cleaning. Only the manager/admin `ready` endpoint returns it to available; time estimates never bypass the cleaning check.

**Prediction method:** `GET /api/manager/turnover` (also available to admins) reads completed visits from the past 90 days, up to 1,000 samples. With three or more visits at a table it uses that table's median dining and cleaning times. Otherwise, with five or more restaurant visits it uses restaurant medians. Otherwise it uses 75 dining minutes and eight cleaning minutes. Samples are bounded to 15–240 dining minutes and 2–30 cleaning minutes before taking medians. The latest order stage can push an occupied table's estimate later; the predicted ready time includes cleaning. The response includes `prediction.basis`, sample count, `minutesUntilReady`, and an overdue alert after ten minutes. These are estimates for staff, not automatic release times.

**API operations:**

| Method | Route | Role | Purpose |
|---|---|---|---|
| `GET` | `/api/manager/turnover` or `/api/admin/turnover` | Staff | Table states, predictions, alerts |
| `POST` | `/api/manager/tables/:id/booking-code` or admin equivalent | Staff | Issue one five-minute code |
| `POST` | `/api/manager/tables/:id/ready` or admin equivalent | Staff | Confirm cleaning and record a turnover sample |
| `POST` | `/api/manager/orders/:id/status` | Manager | Advance `PREPARING`, `READY`, or `SERVED` in order |
| `POST` | `/api/manager/orders/:id/confirm-cash` | Manager | Confirm cash received, atomically and once |
| `POST` | `/api/manager/orders/:id/void-cash` | Manager | Void unpaid cash with `reason` (3–200 characters) |
| `POST` | `/api/checkout` | Customer | Place an order with `{ "mode": "CASH" }` or `{ "mode": "ONLINE" }` (cash is the default) |
| `POST` | `/api/mock-gateway/charge` | Internal server call | Delayed fake gateway response; requires the in-process service key |
| `POST` | `/api/bookTable` | Customer | Send `name`, `tableNumber`, `bookingCode` |
| `POST` | `/api/booking-requests` | Guest | Send `name`, `tableNumber`; create a browser-bound request |
| `GET` | `/api/booking-requests/current` | Guest | Poll the status of this browser's request |
| `POST` | `/api/booking-requests/complete` | Guest | Complete an approved request and receive the table JWT |
| `POST` | `/api/booking-requests/cancel` | Guest | Cancel this browser's pending request |
| `GET` | `/api/manager/booking-requests` | Manager | List pending requests |
| `POST` | `/api/manager/booking-requests/:id/approve` | Manager | Approve a verified guest's request |
| `POST` | `/api/manager/booking-requests/:id/reject` | Manager | Decline a request |
| `POST` | `/api/endSession` | Customer | End the session and start cleaning |

The fallback code is stored as a keyed HMAC hash and checked together with vacancy in one MongoDB update. The customer never receives a code from a public endpoint. Staff must verify that the guest is at the table before approving a request or sharing a fallback code.

The API reconciles expired sessions and interrupted cleanup on startup, every minute, and before table reads or bookings. A cleanup failure leaves a persistent marker; the customer's end request can retry it, and the reconciler retries it automatically. An expired or orphaned occupied table is sent to cleaning after payment is settled. Completed sessions are purged after 30 days; anonymous turnover samples and archived orders remain for reporting. A deployment with an old session TTL index removes that index during startup so MongoDB cannot delete active sessions before reconciliation.

Checkout uses an atomic session claim with a persistent checkout ID. A unique order index prevents duplicate inserts; if an order insert succeeds but completion fails, retry finds the same order and finishes the session. Cart writes use a version check and are rejected during checkout. A cash payment remains pending until a manager attests that money was collected. Online payments use the internal mock gateway and are only suitable for demonstrations.

Day close uses one MongoDB control document as a gate. Booking, checkout, session end, staff table actions, order updates, and session reconciliation increment an in-flight counter only while the gate is open. Day close atomically switches it to closing, waits for those operations to finish, and then archives. New actions receive HTTP 409 during the close. If a checkout lock is left by an interrupted request, retry that checkout before closing the day. Once archiving starts, an error leaves the gate closed. Stop every API instance and run `RECOVERY_CONFIRM_OFFLINE=1 npm run recover:day` with the normal database environment to finish the idempotent archive. If archiving had not started, the command clears stale operations and reopens the gate. Restart the API after recovery. Do not run recovery while any API instance is serving requests.

---

## Project Structure

```
my_restaurant/
├── app.js                    # Express entry point (API-only)
├── controllers/
│   ├── baseController.js     # Menu & session API
│   └── customer/             # Cart, orders, session, tables API
├── routes/
│   ├── customer/api.js       # /api/* routes
│   ├── admin/api.js          # /api/admin/* routes
│   └── manager/api.js        # /api/manager/* routes
├── models/                   # MongoDB data access
├── auth/                     # JWT signing, refresh-token rotation, CSRF
├── middleware/               # Auth guards (role + account re-validation)
├── services/                 # Table-session helpers
├── config/                   # CORS / origin allowlist
├── utils/                    # Validation and typed errors
├── frontend/                 # Next.js app
│   ├── app/                  # Pages (customer, admin, manager)
│   ├── components/           # Reusable UI components
│   ├── utils/                # API client functions
│   └── styles/               # Theme & global styles
```

---

## Local Development

```bash
# Backend
npm install
npm run dev          # Starts Express on :5000

# Frontend
cd frontend
npm install
npm run dev          # Starts Next.js on :3000

# Complete backend suite (smoke, all API routes, booking approval, failures, demo stress, security, turnover)
npm test

# Run one category while developing
npm run test:api
npm run test:smoke
```

Create a `.env` in root (see `.env.example`):
```
MONGO_URI=your_mongodb_uri
DB_NAME=my_restro
JWT_SECRET=<at least 32 random characters>
```

Generate a signing secret with:
```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

For a new database, create its first admin once with `BOOTSTRAP_ADMIN_USERNAME` and
`BOOTSTRAP_ADMIN_PASSWORD` (8–128 characters) set in the environment, then run
`npm run bootstrap:admin`. The command refuses to run if an admin already exists.

Auth model: a 15-minute JWT access token plus an opaque refresh token with a maximum
seven-day family lifetime, both in httpOnly cookies. Refresh token hashes and their use
history live in one MongoDB family document; rotation is atomic and replay revokes the
family, including access tokens already issued from it. Staff tokens are re-validated
against the family and account on every request. Existing staff sessions from before
this change must sign in again; the previous refresh-token collection expires naturally.

State-changing requests must send `X-CSRF-Token` with the value returned by any API
response (or `GET /api/csrf`); the browser cookie alone is not enough.

---

## Deployment (Render)

Two separate Render Web Services from the same GitHub repo:

| Service | Root Directory | Build Command | Start Command |
|---------|---------------|---------------|---------------|
| **Backend** | *(root)* | `npm install` | `node app.js` |
| **Frontend** | `frontend` | `npm install && npm run build` | `npm start` |

**Environment variables:**

| Service | Key | Value |
|---------|-----|-------|
| Backend | `NODE_ENV` | `production` |
| Backend | `MONGO_URI` | MongoDB Atlas connection string |
| Backend | `DB_NAME` | Database name |
| Backend | `JWT_SECRET` | 48+ random characters (never reuse the old `SESSION_SECRET`) |
| Backend | `FRONTEND_URL` | `https://your-frontend.onrender.com` |
| Frontend | `NEXT_PUBLIC_API_URL` | `https://your-backend.onrender.com` |

Before deploying this schema migration against an existing database, take a MongoDB backup. Startup migrates legacy table/session fields, drops the old active-session TTL index, and creates unique indexes; pre-existing duplicate usernames, table numbers, checkout IDs, or turnover samples must be resolved if an index build fails. Test the deployed API and staff workflow with a test table before using it for service.

---

## Key Highlights

- QR-based table session architecture
- Migrated from EJS to Next.js (React) frontend
- Backend serves pure JSON API — no server-rendered views
- Cross-site cookie support for split deployments
- JWT auth for all three panels: 15-minute access token + rotating refresh token
- Complete backend suite ([test guide](test/README.md)) and 62-check security regression covering CSRF, JWT forgery,
  refresh replay, NoSQL injection, price tampering, IDOR and booking/checkout races
- Idempotent cash and demo online checkout, staff-confirmed cleaning, and archive-based day close
