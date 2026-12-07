# TransitFlow Phase 5.1 — Domain Design

> Status: agreed domain design and backend foundations; Stages 5.2–5.5 API implementation status is recorded below. No frontend UI is implied.
> Decision date: 2026-12-06.

## 1. Confirmed design choices

- Scheduling supports both recurring templates and individually managed dated trips.
- Routes reference reusable locations in a separate collection.
- Bus seat layouts are flexible visual layouts, not merely a list of seat labels.
- Operator permissions are action-based. Owner and Manager manage Phase 5 operations; Counter Agent is read-only for Phase 5.
- A recurring template is a rule, not a trip. Each generated departure becomes its own dated Trip record.

## 2. Collections and ownership

| Collection | Scope | Purpose |
|---|---|---|
| `locations` | Platform-wide | Reusable bus terminals and stops |
| `buses` | Operator-scoped | Physical vehicles and seat layouts |
| `routes` | Operator-scoped | Reusable ordered journeys through locations |
| `schedule_templates` | Operator-scoped | Recurring weekly departure rules |
| `trips` | Operator-scoped | Concrete dated departures |

All operator-owned documents carry an `operatorId: ObjectId`. A query or write must derive that ID from the verified `req.operatorContext`, not from a client-provided body field or global user property.

The location catalogue is shared across operators and maintained by PLATFORM_ADMIN. Operators can reference active locations but cannot create or modify the shared catalogue through their company APIs. This avoids separate spellings/duplicates for the same physical terminal and supports cross-operator passenger search in Phase 6.

## 3. Domain model

### Location

A shared physical bus terminal or stop. It has a unique slug, display name, normalized name, aliases, type, city, district, division, optional address and optional GeoJSON point. Coordinates use GeoJSON order `[longitude, latitude]`. Inactive locations cannot be selected for new routes.

### Bus

A physical vehicle owned by one operator. It stores a normalized registration number, optional display name, vehicle type, service type, amenities, operational status and seat layout. Registration number is unique within an operator, regardless of bus status.

Seat layout uses a 1000 × 1000 logical canvas. Each seat has a stable ID, display label, category and x/y/width/height position, with optional rotation and deck level. This can represent 2+2, 2+1, sleeper and double-decker arrangements without hardcoding a single grid.

Passenger capacity is derived from `seatLayout.seats.length`; it is not stored separately and cannot drift out of sync. Increment the seat layout version when the layout changes. A trip stores a snapshot of the layout used when it was created.

Bus statuses: `ACTIVE`, `MAINTENANCE`, `INACTIVE`. Only ACTIVE buses may be assigned to new trips or used to generate trips.

### Route

A reusable operator-owned journey. It stores its name, explicit origin/destination location IDs, estimated duration, optional distance, status and an ordered `stops` array. Each stop references a shared location and stores sequence, arrival/departure minute offsets from the route departure, and whether boarding/dropping is allowed.

Origin and destination IDs are also stored at the route root for efficient origin/destination filtering. They must match the first and last entries in `stops`. Sequence values must be unique and ordered; every referenced location must be active.

Route statuses: `ACTIVE`, `INACTIVE`. Only ACTIVE routes may be assigned to new trips or used for generation.

### Schedule template

One recurring departure rule for a particular operator, bus and route. It contains ISO weekdays (Monday = 1 through Sunday = 7), a local departure time in `HH:mm`, an effective date range and timezone `Asia/Dhaka`.

Statuses: `ACTIVE`, `PAUSED`, `ARCHIVED`. Pausing/archiving a template stops future generation; it does not rewrite or cancel trips already generated from it.

Template generation is an explicit operation over a requested date range. Each eligible date creates an independent Trip. A unique index on `(scheduleTemplateId, serviceDate)` makes generation idempotent for each template/date pair. A template can have multiple distinct departures by using separate templates.

### Trip

One concrete dated departure, created manually or generated from a template. It stores operator, bus and route references, Bangladesh-local service date, actual departure/arrival instants, origin/destination, lifecycle status and snapshots of route name, bus registration, ordered stop names/times and seat layout.

Trip timestamps are stored as MongoDB Dates (UTC instants). Template local times and service dates are interpreted in `Asia/Dhaka` (UTC+06:00). API date-time values must be ISO 8601 with an explicit offset; date-only fields use `YYYY-MM-DD`.

The snapshots ensure that later edits to a bus seat layout, route stops or location display name do not silently change an already-created departure. Changes apply to future trips only. Phase 6 will create seat inventory/booking records against each trip and its seat snapshot.

Trip statuses: `SCHEDULED`, `CANCELLED`, `COMPLETED`. Booking availability states such as FULL or SOLD_OUT are not Phase 5 trip statuses; they belong to Phase 6 inventory.

## 4. Lifecycle and integrity rules

- Never hard-delete buses, routes, templates or trips. Use status changes so historical trips and references remain explainable.
- Inactive/maintenance buses and inactive routes cannot be used for new trips or template generation.
- A bus and route referenced by a trip must belong to the same operator as that trip.
- A trip is an immutable snapshot of the route/bus configuration at creation, apart from its operational lifecycle fields.
- A template update affects future generation only. It does not rewrite already-generated trips.
- The same bus must not be assigned to overlapping, non-cancelled trips. The existing index supports candidate lookup but cannot enforce interval overlap by itself; the service layer performs the interval check transactionally.
- The minimum idle buffer is configured by `TRIP_TURNAROUND_MINUTES` (integer 0–1440, default 60). A value of 0 disables the additional buffer but never disables overlap prevention. SCHEDULED and COMPLETED trips block an assignment; CANCELLED trips do not. The exact configured gap is allowed.
- Every company query must include the verified operator ID. Referenced buses, routes and templates must be fetched with that same operator ID to prevent cross-company references.

## 5. Permission matrix

All permissions below apply only after `requireOperatorMembership` has verified an ACTIVE membership for the explicit operator ID.

| Phase 5 action | Owner | Manager | Counter Agent |
|---|---:|---:|---:|
| View buses, routes, schedules and trips | Yes | Yes | Yes |
| Create buses and routes | Yes | Yes | No |
| Update buses and routes | Yes | Yes | No |
| Deactivate/activate buses and routes | Yes | Yes | No |
| Create/update schedule templates | Yes | Yes | No |
| Pause/resume templates | Yes | Yes | No |
| Generate dated trips from templates | Yes | Yes | No |
| Create/update dated trips | Yes | Yes | No |
| Cancel a dated trip | Yes | Yes | No |
| Hard-delete operational records | No | No | No |

PLATFORM_ADMIN manages the global location catalogue. This is separate from operator membership permissions. Counter-agent ticket sales and booking permissions are not decided here; those belong to Phase 6.

The backend permission matrix is defined in `src/types/operator-permission.ts`, checked by `src/utils/operator-permissions.ts`, and exposed as middleware by `src/middlewares/operator-permission.middleware.ts`.

## 6. API contract and implementation

The bus endpoints are implemented in Stage 5.2. The location catalogue and operator route endpoints are implemented in Stage 5.3. Schedule-template and dated-trip endpoints are implemented in Stage 5.4.

### Shared locations

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/locations?q=&district=&type=` | Public read of active locations |
| POST | `/api/admin/locations` | PLATFORM_ADMIN |
| PATCH | `/api/admin/locations/:locationId` | PLATFORM_ADMIN |
| POST | `/api/admin/locations/:locationId/deactivate` | PLATFORM_ADMIN |

Location API implementation details:
- Public GET returns ACTIVE locations only and supports `q`, `city`, `district`, `division`, `type`, `page` and `limit` filters.
- Create/update requests are strict. Slugs are normalized to lowercase kebab-case and must be unique. `normalizedName` is server-derived from the display name.
- Coordinates enter the API as `longitude` and `latitude`; the service stores a GeoJSON Point using `[longitude, latitude]` order.
- Deactivation changes status to INACTIVE and is rejected with 409 while any ACTIVE route references the location. It is not a delete.
- Reactivation uses PATCH with `status: "ACTIVE"`. Inactive locations remain available in route detail/list serialization for historical context, but cannot be selected when creating/updating/reactivating an active route.

### Buses

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/operators/:operatorId/buses` | All active operator members |
| POST | `/api/operators/:operatorId/buses` | Owner, Manager |
| GET | `/api/operators/:operatorId/buses/:busId` | All active operator members |
| PATCH | `/api/operators/:operatorId/buses/:busId` | Owner, Manager |
| POST | `/api/operators/:operatorId/buses/:busId/deactivate` | Owner, Manager |

Bus API implementation details:
- List filters: `page`, `limit`, `status`, `vehicleType`, `serviceType` and `q` (literal text search across registration number/display name).
- Create normalizes registration numbers to uppercase and collapses repeated spaces. The compound unique index prevents duplicates within an operator, including inactive buses.
- Seat layout input contains only the seat array. The server assigns the 1000 × 1000 canvas and layout version. Seat IDs and labels must be unique; seat positions must fit inside the canvas; the API accepts 1–120 seats.
- Capacity is returned as the derived number of seats, not persisted as a separate property.
- PATCH is partial and may set status to `ACTIVE` or `MAINTENANCE`. An INACTIVE bus is reactivated using PATCH with `status: "ACTIVE"`; other edits to an inactive bus are rejected until it is reactivated.
- POST `deactivate` changes ACTIVE/MAINTENANCE to INACTIVE. A second deactivation returns 409. Its registration remains reserved, and existing trips are not rewritten.
- Updates compare the bus's observed `updatedAt` and status before writing. If another request changes the bus in between, the stale update returns 409.

### Routes

| Method | Endpoint | Access |
|---|---|---|
| GET | `/api/operators/:operatorId/routes` | All active operator members |
| POST | `/api/operators/:operatorId/routes` | Owner, Manager |
| GET | `/api/operators/:operatorId/routes/:routeId` | All active operator members |
| PATCH | `/api/operators/:operatorId/routes/:routeId` | Owner, Manager |
| POST | `/api/operators/:operatorId/routes/:routeId/deactivate` | Owner, Manager |

Route API implementation details:
- Every route is scoped to the operator ID established by `requireOperatorMembership`; company scope is never taken from a client body field.
- A route request supplies only its ordered `stops` array; the service derives `originLocationId` from the first stop and `destinationLocationId` from the final stop.
- Stop sequence starts at 1 and must be contiguous. Location IDs cannot repeat within a route. First stop must allow boarding; final stop must allow drop-off.
- Stop arrival/departure minute offsets must be chronological. The destination arrival offset must not exceed the route estimated duration.
- All referenced locations must exist and be ACTIVE when a route is created, updated or reactivated.
- List filters: `page`, `limit`, `status`, `originLocationId`, `destinationLocationId` and `q` (literal route-name search). Responses enrich stop references with shared location display information.
- Deactivation changes status to INACTIVE rather than deleting the route. A route may be reactivated by PATCH with `status: "ACTIVE"` only when every referenced location is ACTIVE.
- Route details can still display inactive locations for an inactive historical route; location changes do not rewrite the route's location references.

### Schedule templates and trips

| Method | Endpoint | Access |
|---|---|---|
| GET/POST | `/api/operators/:operatorId/schedule-templates` | Read: all; create: Owner/Manager |
| GET/PATCH | `/api/operators/:operatorId/schedule-templates/:templateId` | Read: all; update: Owner/Manager |
| POST | `/api/operators/:operatorId/schedule-templates/:templateId/pause` | Owner, Manager |
| POST | `/api/operators/:operatorId/schedule-templates/:templateId/generate` | Owner, Manager |
| GET/POST | `/api/operators/:operatorId/trips` | Read: all; create: Owner/Manager |
| GET/PATCH | `/api/operators/:operatorId/trips/:tripId` | Read: all; update: Owner/Manager |
| POST | `/api/operators/:operatorId/trips/:tripId/cancel` | Owner, Manager |

Schedule-template implementation:
- Create accepts `name`, `routeId`, `busId`, ISO weekdays (Monday=1 through Sunday=7), local `departureTime` in HH:mm, `effectiveFrom` and optional `effectiveUntil`. The API assigns `timezone: "Asia/Dhaka"`, ACTIVE status, operator ID and creator metadata.
- A template can reference only an ACTIVE bus and ACTIVE route belonging to the operator in the URL. The route's locations must also be ACTIVE.
- GET listing filters: `page`, `limit`, `status`, `routeId`, `busId` and `q`.
- PATCH updates template details and may clear `effectiveUntil` with null. PAUSED templates resume with PATCH `status: "ACTIVE"`; ARCHIVED templates can be archived using PATCH `status: "ARCHIVED"` and cannot be reopened. POST `/:templateId/pause` performs ACTIVE -> PAUSED.
- Generation accepts inclusive `startDate` and `endDate`, with a maximum request range of 90 calendar dates. Only ACTIVE templates generate. Dates outside the effective period or on non-selected weekdays are skipped. Existing template/date pairs are skipped as `ALREADY_EXISTS`; the existing unique index enforces idempotency.

Dated-trip implementation:
- Manual create accepts `routeId`, `busId`, Bangladesh-local `serviceDate` (YYYY-MM-DD) and `departureAt` as ISO 8601 date-time with an explicit timezone offset. The supplied service date must match the Bangladesh-local date represented by the departure instant.
- Manual and generated trips require an ACTIVE bus, ACTIVE route and ACTIVE route locations in the same operator.
- Trip timestamps are stored as UTC MongoDB Dates. Template departure time and date generation are interpreted in `Asia/Dhaka`.
- Each trip snapshots route name, bus registration, seat layout and ordered stop location names/times. Later source-record edits do not rewrite an existing trip.
- GET listing filters: `page`, `limit`, `status`, `fromDate`, `toDate`, `routeId`, `busId`, `originLocationId` and `destinationLocationId`.
- PATCH currently permits only SCHEDULED -> COMPLETED. POST `/:tripId/cancel` accepts a reason and permits SCHEDULED -> CANCELLED. These lifecycle transitions are one-way.

All write schemas are strict Zod objects. Server-managed fields such as `operatorId`, IDs, snapshots, status transitions and audit timestamps are not accepted from clients unless an endpoint explicitly owns that transition. Trip creation and template generation share the Stage 5.5 transaction-backed conflict guard. A manual trip conflict returns 409; template generation reports a per-date `BUS_CONFLICT` skip.

## 7. MongoDB indexes

The live definitions are in `src/config/indexes.ts` and are created during the existing startup index initialization.

| Collection | Index | Purpose |
|---|---|---|
| locations | `uniq_location_slug` | Unique shared location key |
| locations | `location_status_type_name` | Active location catalogue filtering |
| locations | `location_coordinates_2dsphere` | Optional geographic lookup |
| buses | `uniq_bus_operator_registration` | Registration unique per operator |
| buses | `bus_operator_status_createdAt` | Operator fleet listing |
| routes | `route_operator_od_status` | Origin/destination lookup |
| routes | `route_operator_status_createdAt` | Operator route listing |
| routes | `route_operator_stop_status` | Routes containing a stop |
| schedule_templates | `template_operator_status_time` | Operator timetable listing |
| schedule_templates | `template_operator_route_status` | Templates for a route |
| trips | `uniq_template_trip_service_date` | Idempotent template generation |
| trips | `trip_operator_date_status_departure` | Operator trip/date listing |
| trips | `trip_bus_conflict_lookup` | Same-bus overlap checks |
| trips | `trip_operator_od_date_status_departure` | Operator origin/destination/date search |
| trips | `trip_od_date_status_departure` | Cross-operator passenger search in Phase 6 |
| trips | `trip_operator_route_date` | Route schedule lookup |

## 8. Stage implementation status

### Stage 5.1 — Domain design and foundations
Complete. Domain types, collection names, MongoDB indexes, API contract, permission matrix and these design notes are established.

### Stage 5.2 — Bus management APIs
Complete. Bus list/create/detail/update/deactivate endpoints are implemented with operator membership and action-permission checks, strict Zod validation, registration uniqueness, versioned seat layouts, derived capacity and integration tests.

Files: `src/validations/operator-bus.validation.ts`, `src/services/operator-bus.service.ts`, `src/controllers/operator-bus.controller.ts`, `src/routes/operator-bus.routes.ts`, and the bus router mount in `src/app.ts`.

Tests: `test/operator-bus.validation.test.ts` and `test/operator-bus.integration.test.ts`.

### Stage 5.3 — Shared locations and route management APIs
Complete. Implemented public active-location search, PLATFORM_ADMIN create/update/deactivate/reactivate, route create/list/detail/update/deactivate/reactivate, strict Zod schemas, location-reference and stop-timing validation, operator membership/action permissions, and isolated integration tests.

Files: `src/validations/location.validation.ts`, `src/services/location.service.ts`, `src/controllers/location.controller.ts`, `src/routes/location.routes.ts`; `src/validations/operator-route.validation.ts`, `src/services/operator-route.service.ts`, `src/controllers/operator-route.controller.ts`, `src/routes/operator-route.routes.ts`; both routers are mounted from `src/app.ts`.

Tests: `test/location.validation.test.ts`, `test/operator-route.validation.test.ts`, `test/locations-routes.integration.test.ts`.

### Stage 5.4 — Schedule templates and dated trips
Complete. Implemented operator-scoped recurring schedule-template list/create/detail/update/pause/resume/archive and explicit date-range generation, along with manual dated-trip creation, list/detail, completion and cancellation. Generation is idempotent per template/service date and uses `Asia/Dhaka`; trips store UTC instants and immutable bus/route/stop snapshots.

Files: `src/validations/operator-schedule.validation.ts`, `src/services/operator-schedule.service.ts`, `src/controllers/operator-schedule.controller.ts`, `src/routes/operator-schedule.routes.ts`; `src/validations/operator-trip.validation.ts`, `src/services/operator-trip.service.ts`, `src/controllers/operator-trip.controller.ts`, `src/routes/operator-trip.routes.ts`, and shared `src/utils/trip-snapshot.ts`. Both routers are mounted from `src/app.ts`.

Tests: `test/operator-schedule.validation.test.ts`, `test/operator-trip.validation.test.ts` and `test/schedule-trips.integration.test.ts`.

### Stage 5.5 — Trip conflict validation and hardening
Complete. Manual trip creation and recurring-template generation use a shared MongoDB transaction that revalidates the ACTIVE bus, route and route locations before building snapshots and inserting a trip.

- Same-bus conflict detection is operator-scoped and compares UTC departure/arrival intervals. It rejects interval overlap and gaps below the configured turnaround. An exact minimum gap is allowed.
- `TRIP_TURNAROUND_MINUTES` is a validated backend setting: integer 0–1440, default 60. A value of 0 disables only the additional buffer; overlap prevention remains active. The value is system-wide, not per operator.
- `SCHEDULED` and `COMPLETED` trips block bus reuse; `CANCELLED` trips release the assignment.
- The transaction increments internal assignment revisions on the bus, route and referenced locations. This serializes competing assignments and coordinates with concurrent resource edits/deactivation. Generated trips also lock the template revision and verify the observed `updatedAt`, preventing stale template settings from being used.
- Manual trip conflicts return HTTP 409. Template generation records `BUS_CONFLICT` for that date and continues with other eligible dates.
- The existing `trip_bus_conflict_lookup` index is reused; no new index or migration/backfill was needed.

Files updated: `src/config/env.ts`, `src/utils/trip-snapshot.ts`, internal revision fields in `src/types/bus.ts`, `route.ts`, `location.ts` and `schedule-template.ts`, related create services, trip/schedule services and controllers. `.env.example` documents the new environment setting.

Tests: `test/env.test.ts` covers turnaround configuration. The expanded `test/schedule-trips.integration.test.ts` covers overlap, exact turnaround boundary, cancelled/completed states, different buses, concurrent assignments and generated conflict reporting.

### Phase 5 — Complete
Stages 5.1–5.5 are complete. Next is Phase 6 — Passenger Search & Ticket Booking.
