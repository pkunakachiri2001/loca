# Famba Bus Ticketing Module — Decisions, Roles & Architecture Record

> **Status:** Living Decision Document (Finalized — v1.0 — Roles, Database, Payments & Ticket Policies Locked)  
> **Scope:** Online bus ticket purchasing (EcoCash USD & InnBucks USD) + On-board QR ticket scanning for Famba's first partner bus company.  
> **Purpose:** Single source of truth for confirmed decisions, role boundaries, database schema, payment/settlement rules, ticket policies, engineering constraints, and deferred features.

---

## 1. Confirmed Decisions Log (v1 Scope)

| ID | Topic | Confirmed Decision | Rationale / Notes |
| :--- | :--- | :--- | :--- |
| **DEC-01** | Rollout Scope | **One partner bus company first** | Keep schema multi-tenant (`companyId`-scoped) from day one so onboarding additional bus operators later requires zero schema rewrite, while UX and onboarding stay focused on the launch partner. |
| **DEC-02** | Seating Model | **Capacity-based seating (NO visual seat picker)** | Walk-in/cash passengers board and sit anywhere, so assigned seat numbers create friction. Availability is tracked purely by seat count per trip segment. |
| **DEC-03** | Routes & Fares | **Dynamic operator-defined multi-stop routes with intermediate fares** | Operators define their own routes, ordered stops (e.g. `Harare → Kadoma → Kwekwe → Gweru → Bulawayo`), and stop-to-stop fare matrix instead of fixed/hardcoded routes. |
| **DEC-04** | Cash / Walk-In Handling | **Exclude cash logging in v1** | Keep v1 focused on online tickets. To prevent overselling alongside offline cash passengers, operators set an **online seat allocation / cap** per trip (e.g. sell up to 40 of 65 seats online; leave 25 for rank/roadside cash). Revisit conductor cash logging in Phase 2. |
| **DEC-05** | Currency & Payments | **USD-only initially via EcoCash USD + InnBucks USD** | Deeper payment/settlement flow (Paynow merchant setup, commissions, payouts, timeouts, refunds) will be finalized in the next discussion pass. |
| **DEC-06** | Passenger Accounts | **Famba account required (`CUSTOMER`)** | Buyers must sign in to a Famba account to book and access tickets. Supports ticket history, WhatsApp/in-app notifications, loyalty points, and reduces spam/abuse. |
| **DEC-07** | Staff Hierarchy | **No Rank Clerks in v1** | Keep operational roles lean: `BUS_OPERATOR` (Owner/Manager) + `BUS_CONDUCTOR` (On-board Scanner). Revisit `BUS_CLERK` only if station counter sales are needed later. |
| **DEC-08** | Conductor Trip Visibility | **Conductors only see trips explicitly assigned to them** | A `BUS_CONDUCTOR` cannot browse other company trips or crews; the `BUS_OPERATOR` explicitly assigns which conductor(s) own a given trip. |
| **DEC-09** | Data Model Separation | **Dedicated Bus Ticketing tables** | Do **not** overload the existing vehicle-rental `Listing` / `Booking` / `Availability` models. Introduce dedicated bus ticketing models linked by `companyId`. |
| **DEC-10** | Multi-Passenger Tickets | **1 individual QR ticket per passenger** | `BusTicketOrder` (1 Paynow checkout) → N `BusTicket` rows (1 QR pass per passenger). Clean boarding & scanning even if group members board at slightly different times. |
| **DEC-11** | Multi-Stop Seat Reuse | **Segment-aware capacity (Option A)** | A passenger booked `Harare (0) → Kadoma (1)` frees that capacity from `Kadoma (1)` onward for `Kadoma (1) → Bulawayo (4)` on the same bus. Conductor PWA will include per-stop **Alighting Alerts** so crew can verify passengers alight at their paid stop. |
| **DEC-12** | Trip Scheduling | **Recurring-rule schedule engine** | Operators define reusable schedule rules (daily / specific weekdays / date bounds / rolling booking horizon) plus per-date exceptions (skip holiday, swap bus, override time/cap) that idempotently materialize concrete `BusTrip` departures. |
| **DEC-13** | Initial Payment Mode | **Per-company Sandbox / Live toggle** | `BusPaymentConfig` defaults to `SANDBOX` (dummy EcoCash USD / InnBucks USD simulator) and flips cleanly to `LIVE` once the partner bus operator enters their Paynow USD Integration ID & Key. |
| **DEC-14** | Paynow Settlement Model | **Bus Company's own Paynow USD credentials** | Each bus operator stores their own Paynow USD Integration ID and AES-256-GCM encrypted Integration Key (`BusPaymentConfig`). EcoCash USD & InnBucks USD funds settle directly into the partner bus operator's Paynow account. |
| **DEC-15** | Platform Fee / Commission | **Zero platform fee (`$0.00` / `0%`) for pilot launch** | Configurable per company (`platformFeeFlatUsd`, `platformFeePct`, `feePayer`) and snapshotted onto every `BusTicketOrder` (`subtotalAmount`, `platformFeeAmount`, `totalAmount`) so future fees require zero schema changes. |
| **DEC-16** | Seat-Hold & Polling | **10-minute seat hold + 5-second live polling** | Both EcoCash USD and InnBucks USD hold segment capacity for 10 minutes (`holdExpiresAt`). Checkout polls `GET /api/bus/orders/:id/status` every 5 seconds alongside SHA-512 verified Paynow webhooks, auto-releasing unpaid seats immediately at expiry. |
| **DEC-17** | Cancellation & Reschedule Policy | **Reschedule-only up to 2 hours before departure** | Passengers can self-reschedule a `PAID` ticket to another departure on the same route segment up to 2 hours (`120 min`) before departure (old ticket cancels & frees capacity; new signed QR issued). Missed buses and passenger cancellations are non-refundable; full refund eligibility triggers **only** when the `BUS_OPERATOR` cancels a trip. |
| **DEC-18** | Customer Service Masking | **Persona-based masking (`PASSENGER` vs. `IMPORTER` vs. `ALL`)** | Bus passengers see only travel & bus ticketing navigation (`Bus Tickets`, `My Tickets`, `Bookings`, `Help`) — `Vehicle Valuation`, `Import Cover`, and `Insurance` are masked from both the navbar and direct routes unless the user signs up as a `Car Importer` or opts in under Account Settings (`/dashboard/profile`). |

---

## 2. Role-Based Access Control (RBAC)

To maintain strict workspace isolation across Famba (matching how `INSURANCE_AGENT` is isolated from `COMPANY_OWNER` / Car Import CRM), the Bus Ticketing module uses **two existing roles** and **two new bus-specific roles**:

- `CUSTOMER` *(existing)* — Passengers buying tickets.
- `ADMIN` *(existing)* — Famba platform administrators.
- `BUS_OPERATOR` *(new)* — Bus company owner / operations manager (approved by Famba `ADMIN`).
- `BUS_CONDUCTOR` *(new)* — On-board ticket scanner staff (**created & revoked exclusively by their `BUS_OPERATOR`**; never available via public self-registration).

### Role Landing & Navigation Isolation

| Role | Default Home Route | Visible Bus Surfaces | Strictly Blocked From |
| :--- | :--- | :--- | :--- |
| `CUSTOMER` | `/dashboard` | `/buses` (search & buy), `/dashboard/tickets` (QR tickets & history) | `/bus-ops`, `/bus/scanner`, `/company/transit`, `/insurance/dashboard`, `/admin` |
| `BUS_OPERATOR` | `/bus-ops` | Fleet, Routes & Fares, Trips & Assignments, Conductors, Manifests & Revenue | `/company/transit` (Car Dealer CRM), `/insurance/dashboard`, `/admin`, other operators' data |
| `BUS_CONDUCTOR` | `/bus/scanner` | Mobile PWA scanner for **explicitly assigned trips only** | `/bus-ops` settings/fares/revenue, unassigned trips, refunds/cancellations, all other Famba portals |
| `ADMIN` | `/admin` | Operator onboarding/approval, platform audit, payment dispute tools | — |

### Permissions Matrix

| Capability | `CUSTOMER` | `BUS_CONDUCTOR` | `BUS_OPERATOR` | `ADMIN` |
| :--- | :---: | :---: | :---: | :---: |
| Search routes & stop-to-stop USD fares | Yes | — | Yes | Yes |
| Buy ticket (EcoCash USD / InnBucks USD) | Yes | — | — | — |
| View own active & past QR tickets | Yes | — | — | — |
| Create/edit buses, routes, ordered stops, fares | — | — | Yes (own company) | Audit |
| Schedule trips & set online seat cap | — | — | Yes (own company) | Audit |
| Create / suspend conductor accounts | — | — | Yes (own company) | Yes |
| Assign conductor(s) to specific trips | — | — | Yes (own company) | — |
| Download assigned trip manifest for offline scan | — | Yes (assigned only) | Yes (own company) | — |
| Scan QR / enter fallback code & mark `BOARDED` | — | Yes (assigned only) | Yes (own company) | — |
| View passenger list for assigned trip | — | Yes (assigned only) | Yes (own company) | Yes |
| View company totals, Paynow settlements & analytics | — | **No** | Yes (own company) | Yes |
| Cancel / reschedule / refund tickets | Request only* | **No** | Yes (own company) | Yes |
| Approve / suspend partner bus companies | — | — | — | Yes |

*\*Exact customer cancellation/reschedule cutoff window to be finalized in the payments & policy discussion.*

---

## 3. Database Schema & Data Integrity Design (PostgreSQL / Prisma)

### 3.1 Additions to Existing Famba Schema (`apps/api/prisma/schema.prisma`)
- **`enum UserRole`:** Add `BUS_OPERATOR` and `BUS_CONDUCTOR`.
- **`enum ServiceCategory`:** Add `BUS_TICKETING` (distinct from whole-vehicle charter `BUS_RENTAL`).
- **Multi-tenant root:** Every bus table references `Company.id` (`companyId`), keeping v1 focused on the single launch partner while supporting N operators later with zero schema migration.

### 3.2 Entity Relationship Overview

```text
Company ──┬── BusStaff ── User (conductors & operator staff)
          ├── Bus (fleet vehicles, physical capacity, default online cap)
          ├── BusRoute ──┬── BusRouteStop (ordered stops + time offsets)
          │              └── BusRouteFare (originStop → destStop USD fare matrix)
          ├── BusScheduleRule ── BusScheduleException (recurring departures + holiday/swap overrides)
          │        │ (idempotent materialization via unique [scheduleRuleId, serviceDate])
          └── BusTrip ──┬── BusTripConductor ── BusStaff (explicit trip assignment: DEC-08)
                        ├── BusTicketOrder (1 EcoCash/InnBucks Paynow transaction)
                        │      └── BusTicket (1 QR pass per passenger + immutable snapshots)
                        └── TicketScanLog (append-only online & offline scan audit)
```

### 3.3 Table Specifications

1. **`BusStaff` (`bus_staff`)**
   - `id`, `companyId`, `userId`, `staffRole` (`OPERATOR_MANAGER | CONDUCTOR`), `employeeCode?`, `isActive Boolean @default(true)`, `createdAt`, `updatedAt`.
   - Constraints: `@@unique([companyId, userId])`.
   - Revoking a conductor sets `BusStaff.isActive = false` and `User.status = 'SUSPENDED'` while preserving historical audit logs.

2. **`Bus` (`buses`)**
   - `id`, `companyId`, `fleetNumber`, `registrationNumber`, `name`, `totalCapacity Int`, `defaultOnlineSeatCap Int`, `amenities String[]`, `isActive Boolean @default(true)`.
   - Constraints: `@@unique([companyId, registrationNumber])`.

3. **`BusRoute` (`bus_routes`)**
   - `id`, `companyId`, `code` (e.g. `HRE-BYO`), `name` (e.g. `Harare → Bulawayo`), `isActive Boolean @default(true)`.
   - Each direction is modeled as its own directed route (`Harare → Bulawayo` and `Bulawayo → Harare`) so stop ordering, pickup points, time offsets, and fares can vary by direction.

4. **`BusRouteStop` (`bus_route_stops`)**
   - `id`, `routeId`, `stopOrder Int` (`0, 1, 2, ...`), `cityName`, `boardingPoint`, `offsetMinutes Int` (minutes from departure for ETA calculation), `canBoard Boolean @default(true)`, `canAlight Boolean @default(true)`, `latitude Float?`, `longitude Float?`.
   - Constraints: `@@unique([routeId, stopOrder])`.

5. **`BusRouteFare` (`bus_route_fares`)**
   - `id`, `routeId`, `originStopId`, `destinationStopId`, `fareAmount Decimal @db.Decimal(10, 2)`, `currency String @default("USD")`, `isActive Boolean @default(true)`.
   - Constraints: `@@unique([routeId, originStopId, destinationStopId])`.
   - Application validation enforces `originStop.stopOrder < destinationStop.stopOrder`. Setting `isActive = false` allows operators to block unprofitable short hops.

6. **`BusScheduleRule` (`bus_schedule_rules`) — Recurring-Rule Engine**
   - `id`, `companyId`, `routeId`, `busId` (default bus), `defaultConductorStaffId String?`.
   - `name` (e.g. `06:00 Daily Harare → Bulawayo`), `timezone String @default("Africa/Harare")`, `departureTimeLocal String` (`HH:mm` wall-clock time).
   - `recurrenceType` (`DAILY | WEEKLY | SPECIFIC_DAYS`), `daysOfWeek Int[]` (ISO weekdays `1=Mon..7=Sun`), `effectiveFrom DateTime @db.Date`, `effectiveUntil DateTime? @db.Date`.
   - `horizonDays Int @default(14)` (rolling window of materialized trips available to book), `onlineSeatCapOverride Int?`, `isActive Boolean @default(true)`.

7. **`BusScheduleException` (`bus_schedule_exceptions`)**
   - `id`, `scheduleRuleId`, `exceptionDate DateTime @db.Date`, `type` (`SKIP | OVERRIDE_BUS | OVERRIDE_TIME | OVERRIDE_CAP | OVERRIDE_CONDUCTOR`), `overrideBusId?`, `overrideDepartureTimeLocal?`, `overrideOnlineSeatCap?`, `overrideConductorStaffId?`, `reason?`.
   - Constraints: `@@unique([scheduleRuleId, exceptionDate])`.
   - *Safety rule:* Materialization upserts concrete `BusTrip` rows idempotently (`@@unique([scheduleRuleId, serviceDate])`) and **never** silently mutates trips that already have `PAID` or `BOARDED` tickets.

8. **`BusTrip` (`bus_trips`) & `BusTripConductor` (`bus_trip_conductors`)**
   - `BusTrip`: `id`, `companyId`, `routeId`, `busId`, `scheduleRuleId String?`, `serviceDate DateTime @db.Date`, `tripCode String @unique`, `departureTime DateTime`, `estimatedArrivalTime DateTime?`, `totalCapacity Int` (snapshotted), `onlineSeatCap Int` (`<= totalCapacity`), `status` (`SCHEDULED | BOARDING | DEPARTED | COMPLETED | CANCELLED`), `manifestVersion Int @default(1)`.
   - Constraints: `@@unique([scheduleRuleId, serviceDate])`, `@@index([companyId, serviceDate, status])`.
   - `BusTripConductor`: `id`, `tripId`, `staffId`, `assignedAt`, `assignedByUserId` (`@@unique([tripId, staffId])`). Enforces **DEC-08** on every conductor query.

9. **`BusTicketOrder` (`bus_ticket_orders`)**
   - `id`, `orderRef String @unique`, `companyId`, `tripId`, `buyerUserId`, `ticketCount Int`, `totalAmount Decimal @db.Decimal(10, 2)`, `currency String @default("USD")`.
   - Payment fields: `paymentMethod` (`ECOCASH | INNBUCKS`), `payerPhone`, `paynowReference String? @unique`, `paynowPollUrl?`, `paynowTransactionId?`, `innbucksAuthCode?`, `innbucksExpiresAt DateTime?`.
   - Lifecycle: `status` (`HELD | PAID | EXPIRED | FAILED | CANCELLED | REFUNDED`), `holdExpiresAt DateTime`, `paidAt DateTime?`.

10. **`BusTicket` (`bus_tickets`)**
    - `id`, `orderId`, `tripId`, `companyId`, `buyerUserId`, `ticketCode String @unique` (6–8 char manual fallback, no `0/O/1/I`), `qrToken String @unique` (`FMB1.<payload>.<sig>`).
    - Passenger fields: `passengerName`, `passengerPhone`, `passengerIdLast4?`.
    - Immutable snapshots: `originStopId`, `destinationStopId`, `originStopOrder Int`, `destinationStopOrder Int`, `originStopName`, `destinationStopName`, `fareAmount Decimal @db.Decimal(10, 2)`, `currency String @default("USD")`.
    - Lifecycle & boarding: `status` (`HELD | PAID | BOARDED | ALIGHTED | CANCELLED | EXPIRED | REFUNDED`), `boardedAt DateTime?`, `boardedByStaffId String?`, `boardedStopId String?`, `alightedAt DateTime?`.
    - Indexes: `@@index([tripId, status, originStopOrder, destinationStopOrder])`, `@@index([buyerUserId, createdAt])`.

11. **`TicketScanLog` (`ticket_scan_logs`)**
    - `id`, `companyId`, `tripId`, `ticketId String?`, `scannedCode`, `scannedByUserId`, `result` (`VALID_BOARDED | ALREADY_BOARDED | WRONG_TRIP | UNPAID_OR_EXPIRED | CANCELLED | INVALID_SIGNATURE | NOT_FOUND`), `scannedAt DateTime`, `syncedAt DateTime @default(now())`, `wasOffline Boolean @default(false)`, `deviceId?`, `stopName?`.

### 3.4 Segment-Aware Capacity & Concurrency Algorithm
When a customer requests `qty` tickets from `originOrder` to `destOrder` on `tripId`:
1. Open a PostgreSQL interactive transaction and acquire a row lock: `SELECT id FROM bus_trips WHERE id = $tripId FOR UPDATE`.
2. Fetch all tickets on `tripId` where:
   - `status IN ('PAID', 'BOARDED')`, **OR** (`status = 'HELD'` AND `order.holdExpiresAt > NOW()`), **AND**
   - `originStopOrder < destOrder AND destinationStopOrder > originOrder` (strict leg overlap — a rider alighting at `originOrder` does **not** block someone boarding at `originOrder`).
3. For every elementary leg `k ∈ [originOrder, destOrder - 1]`, compute `occupied[k] = count(tickets where originStopOrder <= k < destinationStopOrder)`.
4. Verify `max(occupied[k]) + qty <= trip.onlineSeatCap`.
5. Insert `BusTicketOrder (HELD)` + `qty` `BusTicket (HELD)` rows and commit, then invoke Paynow EcoCash/InnBucks outside the DB lock.

---

## 4. Existing Famba Assets to Reuse vs. Gaps to Build

### Already Available in Codebase
- **Paynow SDK (`paynow@2.2.2`)** in `apps/api/src/services/paynow.ts` and `apps/api/src/routes/payments.ts`:
  - Supports Express Checkout (`sendMobile`), Web Checkout (`send`), and transaction polling (`pollTransaction`).
  - Native SDK already parses **InnBucks** responses (`authorizationcode`, `deep_link_url`, `expires_at`) when called with `method = 'innbucks'`.
- **QR Code Generation:** `qrcode` npm package already installed in `apps/api`.
- **WhatsApp Delivery:** Self-hosted Evolution/CodeChat sender in `apps/api/src/services/whatsapp/sender.ts` (`sendText`, `sendImage`) ready to deliver digital QR tickets directly to passengers' WhatsApp numbers.
- **Core Platform Infrastructure:** PostgreSQL + Prisma (`apps/api/prisma/schema.prisma`), JWT auth + RBAC middleware, `Notification`, `Socket.IO`, and `ioredis`.

### New Capabilities Required
1. **Bus Ticketing Prisma Schema & API Routes:** `Bus`, `BusRoute`, `RouteStop`, `RouteFare`, `BusTrip`, `BusTicket`, `TicketScanLog`, plus `BUS_OPERATOR` & `BUS_CONDUCTOR` user roles (with `companyId` staff linkage).
2. **Segment-Aware Capacity Engine:** Computes available seats for any `(originStopOrder → destinationStopOrder)` leg by checking the maximum occupied + actively held seats across all intermediate segments between those two stops against `trip.onlineSeatCap` (which is `<= bus.capacity`).
3. **Extended Paynow Service:** Add explicit `ecocash` and `innbucks` express checkout methods, **mandatory webhook SHA-512 hash verification**, server-side `pollTransaction` confirmation, and local QR generation for InnBucks authorization codes.
4. **Cryptographically Signed QR Tickets:** Compact signed token (`FMB1.<payload>.<signature>`) + 6-character human-readable fallback code (e.g. `FMB-7K29`).
5. **Conductor Scanner PWA (`/bus/scanner`):** Browser camera QR scanning, flashlight/torch toggle, audio/haptic Green/Red feedback, manual code entry, and **IndexedDB offline manifest caching + background scan sync**.
6. **Bus Operator Console (`/bus-ops`):** Fleet setup, visual multi-stop route & fare-matrix editor, trip scheduler with conductor assignment, conductor management, and live boarding manifest.
7. **Passenger Ticketing UI (`/buses` & `/dashboard/tickets`):** Route/stop search, live fare & capacity display, EcoCash/InnBucks checkout with live status polling, and QR ticket wallet.

---

## 5. Engineering Constraints & Critical Caveats to Avoid

### Must-Solve Before Launch
1. **Paynow Webhook Forgery (Security Gap in Existing `payments.ts`):**
   - Existing `POST /api/payments/paynow-webhook` marks payments `COMPLETED` without verifying `paynow.verifyHash(req.body)` or confirming the paid amount.
   - **Rule:** For bus tickets, always verify `paynow.verifyHash(req.body)`, cross-verify with `paynow.pollTransaction(pollUrl)`, check `paidAmount >= expectedFareUsd`, and make ticket issuance strictly idempotent.
2. **Deprecated Google Charts QR URL in `paynow@2.2.2`:**
   - The installed SDK returns `innbucks_info[0].qr_code` pointing to the deprecated Google Charts API.
   - **Rule:** Never render Paynow's `qr_code` URL; generate the InnBucks QR locally via `qrcode` from `authorizationcode` / `deep_link_url`, and also display the tap-to-open deep link + copyable authorization code.
3. **Intermittent / Zero Signal on Highways & Congested Ranks:**
   - Scanning cannot block on live network calls during boarding.
   - **Rule:** Conductor syncs their assigned trip manifest to `IndexedDB` before departure; QR verification runs locally in `<100ms` using the synced manifest + cryptographic signature, queues scan events offline, and syncs back automatically when online.
4. **Double-Boarding & WhatsApp Screenshot Fraud:**
   - Passengers can forward their QR ticket image to another person.
   - **Rule:**
     - Atomic single-use transition: `PAID → BOARDED` (`boardedAt`, `boardedById`, `boardedStopId`).
     - Re-scanning flashes **RED** showing the exact time & stop it was already used.
     - Scanner displays **Passenger Name, Phone last-4, Passenger Count, and Origin → Destination** clearly.
     - Restrict active offline boarding to the assigned conductor device(s) and flag any conflicting sync immediately in `TicketScanLog`.
5. **Seat Concurrency During Pending EcoCash / InnBucks Checkout:**
   - Two passengers paying for the last available seat at the same time.
   - **Rule:** Place a short-lived **`HELD`** reservation (e.g. 8–10 minutes TTL) inside a DB transaction/lock before initiating Paynow checkout. Auto-release expired holds so abandoned EcoCash USSD prompts or expired InnBucks codes never permanently lock seats.
6. **Unsigned Plaintext QR Payloads:**
   - Plain JSON QRs can be forged trivially to trick offline scanners.
   - **Rule:** Keep QR payload short (fast scan on cracked/dim screens) and cryptographically signed so tampered/forged codes fail offline verification immediately.
7. **Wrong-Bus / Wrong-Date Boarding:**
   - Passenger tries to board the 06:00 bus with a 10:00 ticket.
   - **Rule:** Scanner is locked to the conductor's selected assigned `tripId`; scanning a valid Famba ticket from another trip returns a loud **"WRONG TRIP"** alert showing the ticket's actual route and departure time.
8. **Budget Android Hardware & Lighting:**
   - Conductors scan in bright sunlight or dark pre-dawn ranks.
   - **Rule:** Enforce HTTPS (required for browser camera `getUserMedia`), include a torch toggle, high-contrast Green/Red full-screen scan banners + beep/vibration, and a 6-character manual lookup code fallback.

---

## 6. Deferred Features — Revisit Backlog (Post-v1)

Items intentionally kept out of v1 so we ship cleanly and fast, preserved here to revisit later:

- [ ] **Conductor Walk-In Cash Logging:** `+1 Cash Passenger` button in `/bus/scanner` with stop-to-stop fare autofill, append-only `CashSeatLog` (no hard deletes, audited void reasons only), and end-of-trip conductor cash-up reconciliation for the operator.
- [ ] **ZiG / Multi-Currency Payments:** Adding ZiG alongside USD (requires separate Paynow USD and ZiG merchant Integration IDs/Keys — never mix under one key).
- [ ] **Station / Rank Clerks (`BUS_CLERK`):** Limited counter-sales login for Roadport/terminus booking desks without full `BUS_OPERATOR` permissions.
- [ ] **Multi-Operator Bus Marketplace:** Public operator directory, cross-operator route search comparison, and self-serve bus company onboarding flow.
- [ ] **Seat Picker / Coach Layout (VIP / Executive Buses):** Optional per-bus flag (`seatingMode: 'CAPACITY' | 'ASSIGNED'`) if a future luxury coach operator requires numbered seats.
- [ ] **Live Bus GPS Tracking Link:** Connect active `BusTrip` records to Famba's `/tracking` view so ticketed passengers can see live bus ETA.
- [ ] **Group / Return Tickets & Promo Codes:** Multi-passenger single QR vs. per-passenger QR, return-trip bundles, and Famba coupon/loyalty redemption on bus fares.

---

## 7. Finalized Payment, Settlement & Policy Rules (v1.0)

- **Direct Operator Settlement:** Webhook endpoint `POST /api/bus/payments/paynow-webhook/:companyId` decrypts the owning bus company's Paynow Integration Key, verifies `paynow.verifyHash(req.body)`, cross-checks `paynow.pollTransaction(pollUrl)` and `paidAmount >= order.totalAmount`, and idempotently activates tickets.
- **Encryption at Rest:** Operator `paynowIntegrationKeyEncrypted` is encrypted via AES-256-GCM (`apps/api/src/services/bus/credentialCrypto.ts`) and never returned in plaintext by any API response.
- **Pilot Fee Snapshot:** Every `BusTicketOrder` stores `subtotalAmount`, `platformFeeAmount` (`0.00` for pilot), and `totalAmount`.
- **Reschedule Cutoff & Operator Trip Cancel:** `POST /api/bus/tickets/:ticketId/reschedule` enforces the `120`-minute pre-departure cutoff and runs segment-aware `FOR UPDATE` locking on the destination trip. `POST /api/bus/ops/trips/:tripId/cancel` cancels the trip and transitions all `PAID` tickets to `REFUNDED` with passenger notifications.

---

## 8. Conductor Scanner Hardening (Pre-Android APK Phase 1)

- **Asymmetric Ed25519 Ticket Signatures (`FMB2.*`):** `apps/api/src/services/bus/ticketCrypto.ts` signs all new QR tokens with Ed25519 (`FMB2.<base64url-payload>.<base64url-sig>`) while keeping backward-compatible verification for legacy `FMB1.*` HMAC tokens. `GET /api/bus/conductor/trips/:tripId/manifest` exports the public verification key (`verificationKey.publicKeyPem`, `algorithm: 'Ed25519'`) so offline conductor apps can cryptographically verify last-minute tickets bought *after* manifest download without shipping any private signing secret to devices.
- **Idempotent Offline Sync (`clientScanId`):** `TicketScanLog.clientScanId` (`String? @unique`) guarantees that flaky-3G retries of `POST /api/bus/conductor/trips/:tripId/sync-scans` replay the original verdict without creating duplicate audit rows. Incoming offline batches are sorted chronologically (`scannedAt ASC`) and flag cross-device double-boarding conflicts (`conflict: true`, `conflictCount`).
- **Cancelled-Trip & Revocation Guards:** Scanning against a `CANCELLED` trip returns HTTP `400` (`"This departure has been cancelled. Do not board passengers."`). Suspended conductors or unassigned staff are blocked immediately (`403`) on manifest, scan, and sync endpoints.

---

## 9. Bus Operator Dispatch, Route Lifecycle & Fixed Return Turnarounds (v1.1)

- **DEC-19 (Dispatch Filters & Date Grouping):** Operator `Trips & Assignments` supports quick day chips (`Today`, `Tomorrow`, `Next 7 Days`, `All`), date picker, Route filter, Conductor filter (including **`Unassigned Only`** alert filter), Status filter, and date-grouped headers.
- **DEC-20 (Passenger-Safe Route & Rule Lifecycle):** Operators never hard-delete routes or rules. Retiring a route (`isActive = false`) hides it from customer search while preserving historical manifests/receipts. Pausing or ending a recurring rule (`effectiveUntil` / `isActive = false`) automatically cancels unbooked future trips while protecting any trip with `PAID`/`BOARDED` passengers.
- **DEC-21 (1-Click Reverse Route & Paired Return Turnarounds):** Creating a multi-stop route offers 1-click reverse-route generation (reversing stops, recalculating offsets, mirroring USD fares, and linking via `reverseRouteId`). Recurring rules support `ONE_WAY`, `SAME_DAY_RETURN` (e.g., Harare ↔ Mutare with turnaround buffer validation), and `NEXT_DAY_RETURN` (e.g., Harare ↔ Bulawayo), generating separate outbound & return `BusTrip` manifests linked via `pairedTripId` for 1-click paired bus/conductor swaps.
- **DEC-22 (Customer Return Booking):** Passengers book outbound and return as two simple independent trips (keeping per-leg QR security and rescheduling simple).

---

## 10. Payment Hardening, Reconciliation & Anti-Forgery Controls (v1.2)

- **DEC-23 (Late-Payment Race Protection):** If Paynow confirms `Paid` after an order's 10-minute seat hold already expired, the backend re-verifies segment capacity under lock: if seats remain available, the ticket is honored and issued; if genuinely full, the order transitions to `PAID_OVERBOOKED_REFUND_REQUIRED`, notifies both operator and passenger, and enters the Pending Refunds Queue.
- **DEC-24 (Background Reconciliation & Instant Seat Release):** A 60-second backend worker (`apps/api/src/services/bus/reconciler.ts`) polls Paynow on stale `LIVE` `HELD` orders before expiring them (preventing lost tickets when browsers close) and immediately releases seats on `Cancelled` / `Failed` / `Disputed` Paynow statuses.
- **DEC-25 (Checkout Idempotency & Zimbabwe Carrier Validation):** Orders accept `idempotencyKey` to dedupe double-tap submissions on flaky 3G, validate Econet (`077`/`078`) prefixes for EcoCash USD, and support switching payment methods (`POST /api/bus/orders/:orderId/retry-payment`) without re-entering passenger details.
- **DEC-26 (Operator Finance & Readiness Suite):** `/bus-ops → Payments` includes a Pending Refunds Queue (`Mark Refund Paid` + payout reference + passenger notification), Daily Reconciliation Ledger (`EcoCash USD` vs. `InnBucks USD` + CSV export), and a **Test Paynow Connection & Webhook Readiness** pre-flight check before enabling `LIVE` mode.
- **DEC-27 (Conductor Trip Lifecycle, Smart Time Guardrails & Late-Origin Override):**
  - **Pre-boarding window:** Boarding opens **2 hours before scheduled departure** (`departureTime - 120m`). Earlier scan attempts (e.g. scanning tomorrow's bus today) are hard-blocked both on the API and offline in the Android APK.
  - **Delayed departure handling:** When a conductor opens or scans at a stop that is **> 60 minutes past its scheduled stop time**, the app prompts once with 3 operational actions: **Bus is Delayed** (logs delay and unlocks scanning for the shift without nagging per passenger), **Departed → Move to Next Stop**, or **End / Complete Trip**.
  - **Hard auto-close:** Once the conductor taps **End Trip** (setting `COMPLETED`) **or** the clock passes **4 hours after scheduled arrival** (`estimatedArrivalTime + 240m`), scanning hard-locks permanently.
  - **Late-origin passenger policy:** If a passenger whose ticket origin stop has already passed (e.g., Harare ticket presented at Kadoma) scans their pass, the app displays an **Amber Confirmation Gate** requiring explicit **Admit Late Passenger** or **Reject** action from the conductor, recorded in `TicketScanLog` for operator audit.
- **DEC-28 (Passenger Ticket Lifecycle States & 2-Tab Travel History Archive):**
  - **Never delete past tickets:** Customer tickets are permanent EcoCash/InnBucks USD payment and travel receipts and are never auto-deleted.
  - **Two-tab layout (`/dashboard/tickets`):** **`Upcoming & Active`** holds only currently usable or in-transit tickets (sorted soonest departure first); **`Travel History`** archives completed, missed, rescheduled, and refunded tickets (sorted most recent first) with dimmed QR stamps (`Used`, `Expired`, `Replaced`, `Refunded`) and **`Print Receipt`**.
  - **Real-time states aligned with DEC-27:** `CONFIRMED` (>2h before departure, self-service `Reschedule` active) → `READY TO BOARD` (within 2h before departure up to +60m after departure, `Reschedule` closed) → `DEPARTED / LATE` (>60m past departure until trip completes or `arrival + 4h`, QR stays active for delayed coaches / en-route catch-up) → `ON BOARD • SCANNED` (while trip is active) → auto-archived into **`Travel History`** as `COMPLETED` (scanned) or `MISSED BUS` (unscanned) once the trip is `COMPLETED` or past `estimatedArrivalTime + 4h`.
