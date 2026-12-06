import { getDatabase } from "./db.js";
import {
  ACTIVE_OPERATOR_STATUSES,
  OPERATORS_COLLECTION,
  type OperatorDocument,
} from "../types/operator.js";
import {
  OPERATOR_INVITATIONS_COLLECTION,
  type OperatorInvitationDocument,
} from "../types/operator-invitation.js";
import {
  OPERATOR_MEMBERSHIPS_COLLECTION,
  type OperatorMembershipDocument,
} from "../types/operator-membership.js";
import { LOCATIONS_COLLECTION, type LocationDocument } from "../types/location.js";
import { BUSES_COLLECTION, type BusDocument } from "../types/bus.js";
import { ROUTES_COLLECTION, type RouteDocument } from "../types/route.js";
import {
  SCHEDULE_TEMPLATES_COLLECTION,
  type ScheduleTemplateDocument,
} from "../types/schedule-template.js";
import { TRIPS_COLLECTION, type TripDocument } from "../types/trip.js";

const activeStatuses = [...ACTIVE_OPERATOR_STATUSES] as string[];
const activeRegistrationFilter = { status: { $in: activeStatuses } };

/**
 * Creates the indexes required by TransitFlow.
 *
 * MongoDB createIndexes is idempotent for matching definitions, so this can
 * safely run on every application startup.
 */
export async function initializeIndexes(): Promise<void> {
  const database = getDatabase();
  const operators = database.collection<OperatorDocument>(OPERATORS_COLLECTION);

  await operators.createIndexes([
    // At most one PENDING application per applicant.
    {
      key: { applicantUserId: 1 },
      name: "uniq_pending_applicant",
      unique: true,
      partialFilterExpression: { status: "PENDING" },
    },
    // At most one active (PENDING/APPROVED/SUSPENDED) operator per registration number.
    {
      key: { registrationNumber: 1 },
      name: "uniq_active_registration",
      unique: true,
      partialFilterExpression: activeRegistrationFilter,
    },
    // Admin application listing.
    { key: { status: 1, createdAt: -1 }, name: "status_createdAt" },
    // Applicant application history.
    { key: { applicantUserId: 1, createdAt: -1 }, name: "applicant_createdAt" },
  ]);

  await initializeInvitationIndexes(database);
  await initializeOperatorMembershipIndexes(database);
  await initializeLocationIndexes(database);
  await initializeFleetIndexes(database);
}

/** Creates the indexes required by operator invitations. */
async function initializeInvitationIndexes(database: import("mongodb").Db): Promise<void> {
  const invitations = database.collection<OperatorInvitationDocument>(
    OPERATOR_INVITATIONS_COLLECTION,
  );

  await invitations.createIndexes([
    // Token lookup + single-use guarantee (raw tokens are never stored).
    { key: { tokenHash: 1 }, name: "uniq_invitation_token_hash", unique: true },
    // At most one PENDING invitation per operator + email.
    {
      key: { operatorId: 1, email: 1 },
      name: "uniq_pending_invitation_operator_email",
      unique: true,
      partialFilterExpression: { status: "PENDING" },
    },
    // Owner invitation listing.
    { key: { operatorId: 1, createdAt: -1 }, name: "invitation_operator_createdAt" },
    // Cross-operator email lookups / invitee history.
    { key: { email: 1, status: 1, createdAt: -1 }, name: "invitation_email_status_createdAt" },
    // Lazy expiry sweep.
    { key: { status: 1, expiresAt: 1 }, name: "invitation_status_expiresAt" },
  ]);
}

/**
 * Creates the indexes required by operator memberships.
 *
 * The unique pair index is intentionally not partial: even REMOVED memberships
 * retain the pair's identity, so rejoining reactivates the same record instead
 * of creating duplicate membership history.
 */
async function initializeOperatorMembershipIndexes(
  database: import("mongodb").Db,
): Promise<void> {
  const memberships = database.collection<OperatorMembershipDocument>(
    OPERATOR_MEMBERSHIPS_COLLECTION,
  );

  await memberships.createIndexes([
    {
      key: { operatorId: 1, userId: 1 },
      name: "uniq_operator_membership",
      unique: true,
    },
    {
      key: { userId: 1, status: 1, createdAt: -1 },
      name: "membership_user_status_createdAt",
    },
    {
      key: { operatorId: 1, status: 1, role: 1, createdAt: -1 },
      name: "membership_operator_status_role_createdAt",
    },
  ]);
}

/** Creates indexes for the platform-wide reusable location catalogue. */
async function initializeLocationIndexes(database: import("mongodb").Db): Promise<void> {
  const locations = database.collection<LocationDocument>(LOCATIONS_COLLECTION);

  await locations.createIndexes([
    { key: { slug: 1 }, name: "uniq_location_slug", unique: true },
    { key: { status: 1, type: 1, normalizedName: 1 }, name: "location_status_type_name" },
    { key: { coordinates: "2dsphere" }, name: "location_coordinates_2dsphere" },
  ]);
}

/** Creates indexes for operator-owned fleet, routes, templates and dated trips. */
async function initializeFleetIndexes(database: import("mongodb").Db): Promise<void> {
  const buses = database.collection<BusDocument>(BUSES_COLLECTION);
  await buses.createIndexes([
    {
      key: { operatorId: 1, registrationNumber: 1 },
      name: "uniq_bus_operator_registration",
      unique: true,
    },
    { key: { operatorId: 1, status: 1, createdAt: -1 }, name: "bus_operator_status_createdAt" },
  ]);

  const routes = database.collection<RouteDocument>(ROUTES_COLLECTION);
  await routes.createIndexes([
    {
      key: { operatorId: 1, originLocationId: 1, destinationLocationId: 1, status: 1 },
      name: "route_operator_od_status",
    },
    { key: { operatorId: 1, status: 1, createdAt: -1 }, name: "route_operator_status_createdAt" },
    { key: { operatorId: 1, "stops.locationId": 1, status: 1 }, name: "route_operator_stop_status" },
  ]);

  const templates = database.collection<ScheduleTemplateDocument>(
    SCHEDULE_TEMPLATES_COLLECTION,
  );
  await templates.createIndexes([
    { key: { operatorId: 1, status: 1, departureTime: 1 }, name: "template_operator_status_time" },
    { key: { operatorId: 1, routeId: 1, status: 1 }, name: "template_operator_route_status" },
  ]);

  const trips = database.collection<TripDocument>(TRIPS_COLLECTION);
  await trips.createIndexes([
    {
      key: { scheduleTemplateId: 1, serviceDate: 1 },
      name: "uniq_template_trip_service_date",
      unique: true,
      partialFilterExpression: { scheduleTemplateId: { $exists: true } },
    },
    { key: { operatorId: 1, serviceDate: 1, status: 1, departureAt: 1 }, name: "trip_operator_date_status_departure" },
    { key: { operatorId: 1, busId: 1, status: 1, departureAt: 1, arrivalAt: 1 }, name: "trip_bus_conflict_lookup" },
    {
      key: { operatorId: 1, originLocationId: 1, destinationLocationId: 1, serviceDate: 1, status: 1, departureAt: 1 },
      name: "trip_operator_od_date_status_departure",
    },
    {
      key: { originLocationId: 1, destinationLocationId: 1, serviceDate: 1, status: 1, departureAt: 1 },
      name: "trip_od_date_status_departure",
    },
    { key: { operatorId: 1, routeId: 1, serviceDate: 1 }, name: "trip_operator_route_date" },
  ]);
}
