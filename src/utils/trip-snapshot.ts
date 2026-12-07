import { ObjectId } from "mongodb";
import type { ClientSession } from "mongodb";

import { getClient, getDatabase } from "../config/db.js";
import { getEnv } from "../config/env.js";
import { BUSES_COLLECTION, type BusDocument } from "../types/bus.js";
import { LOCATIONS_COLLECTION, type LocationDocument } from "../types/location.js";
import { ROUTES_COLLECTION, type RouteDocument } from "../types/route.js";
import { SCHEDULE_TEMPLATES_COLLECTION, type ScheduleTemplateDocument } from "../types/schedule-template.js";
import { TRIPS_COLLECTION, type TripDocument, type TripStopSnapshot } from "../types/trip.js";

const DHAKA_OFFSET_MINUTES = 6 * 60;

export class TripReferenceUnavailableError extends Error {
  constructor(message = "The selected active bus, route or route location is unavailable in this operator") {
    super(message);
    this.name = "TripReferenceUnavailableError";
  }
}
export class TripServiceDateMismatchError extends Error {
  constructor() {
    super("serviceDate must match the Bangladesh-local calendar date of departureAt");
    this.name = "TripServiceDateMismatchError";
  }
}
export class TripBusScheduleConflictError extends Error {
  constructor() {
    super("This bus already has a non-cancelled trip that overlaps or violates the configured turnaround time");
    this.name = "TripBusScheduleConflictError";
  }
}
export class TripAlreadyGeneratedError extends Error {
  constructor() {
    super("A trip already exists for this schedule template and service date");
    this.name = "TripAlreadyGeneratedError";
  }
}
export class TripTemplateInactiveError extends Error {
  constructor() {
    super("The schedule template changed or is no longer active; reload and retry");
    this.name = "TripTemplateInactiveError";
  }
}

export interface TripSnapshotSource {
  bus: BusDocument;
  route: RouteDocument;
  locationsById: Map<string, LocationDocument>;
}
export interface TripSnapshotInput {
  operatorId: string;
  actorUserId: string;
  routeId: string;
  busId: string;
  serviceDate: string;
  departureAt: Date;
  scheduleTemplateId?: ObjectId;
  scheduleTemplateUpdatedAt?: Date;
}
export interface SerializedTripStop {
  locationId: string;
  locationName: string;
  city: string;
  sequence: number;
  arrivalAt: string;
  departureAt: string;
  boardingAllowed: boolean;
  droppingAllowed: boolean;
}
export interface SerializedOperatorTrip {
  id: string;
  operatorId: string;
  routeId: string;
  busId: string;
  scheduleTemplateId?: string;
  serviceDate: string;
  departureAt: string;
  arrivalAt: string;
  originLocationId: string;
  destinationLocationId: string;
  routeNameSnapshot: string;
  busRegistrationSnapshot: string;
  stops: SerializedTripStop[];
  seatLayoutSnapshot: BusDocument["seatLayout"];
  status: TripDocument["status"];
  cancellationReason?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export function dhakaLocalDateFromInstant(value: Date): string {
  return new Date(value.getTime() + DHAKA_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}
export function dhakaLocalDateTimeToInstant(serviceDate: string, localTime: string): Date {
  return new Date(serviceDate + "T" + localTime + ":00+06:00");
}

export async function loadTripSnapshotSource(
  operatorId: string,
  routeId: string,
  busId: string,
  session?: ClientSession,
): Promise<TripSnapshotSource> {
  const database = getDatabase();
  const operatorObjectId = new ObjectId(operatorId);
  const [bus, route] = await Promise.all([
    database.collection<BusDocument>(BUSES_COLLECTION).findOne(
      { _id: new ObjectId(busId), operatorId: operatorObjectId, status: "ACTIVE" },
      session ? { session } : {},
    ),
    database.collection<RouteDocument>(ROUTES_COLLECTION).findOne(
      { _id: new ObjectId(routeId), operatorId: operatorObjectId, status: "ACTIVE" },
      session ? { session } : {},
    ),
  ]);
  if (!bus || !route) throw new TripReferenceUnavailableError();

  const locationIds = route.stops.map((stop) => stop.locationId);
  const locations = await database.collection<LocationDocument>(LOCATIONS_COLLECTION)
    .find(
      { _id: { $in: locationIds }, status: "ACTIVE" },
      session ? { session } : {},
    )
    .toArray();
  const locationsById = new Map(locations.map((location) => [location._id.toHexString(), location]));
  const uniqueLocationCount = new Set(locationIds.map((locationId) => locationId.toHexString())).size;
  if (locationsById.size !== uniqueLocationCount) {
    throw new TripReferenceUnavailableError("One or more active route locations are unavailable");
  }
  return { bus, route, locationsById };
}

export function buildTripDocument(source: TripSnapshotSource, input: TripSnapshotInput): TripDocument {
  if (dhakaLocalDateFromInstant(input.departureAt) !== input.serviceDate) {
    throw new TripServiceDateMismatchError();
  }
  const arrivalAt = new Date(
    input.departureAt.getTime() + source.route.estimatedDurationMinutes * 60_000,
  );
  const stops: TripStopSnapshot[] = source.route.stops.map((stop) => {
    const location = source.locationsById.get(stop.locationId.toHexString());
    if (!location) throw new TripReferenceUnavailableError("A route location is unavailable");
    return {
      locationId: stop.locationId,
      locationName: location.name,
      city: location.city,
      sequence: stop.sequence,
      arrivalAt: new Date(input.departureAt.getTime() + stop.arrivalOffsetMinutes * 60_000),
      departureAt: new Date(input.departureAt.getTime() + stop.departureOffsetMinutes * 60_000),
      boardingAllowed: stop.boardingAllowed,
      droppingAllowed: stop.droppingAllowed,
    };
  });

  const now = new Date();
  const document: TripDocument = {
    _id: new ObjectId(),
    operatorId: new ObjectId(input.operatorId),
    routeId: source.route._id,
    busId: source.bus._id,
    serviceDate: input.serviceDate,
    departureAt: input.departureAt,
    arrivalAt,
    originLocationId: source.route.originLocationId,
    destinationLocationId: source.route.destinationLocationId,
    routeNameSnapshot: source.route.name,
    busRegistrationSnapshot: source.bus.registrationNumber,
    stops,
    seatLayoutSnapshot: structuredClone(source.bus.seatLayout),
    status: "SCHEDULED",
    createdBy: input.actorUserId,
    createdAt: now,
    updatedAt: now,
  };
  if (input.scheduleTemplateId) document.scheduleTemplateId = input.scheduleTemplateId;
  return document;
}

/**
 * Creates a trip atomically. Resource guard writes serialize competing
 * assignments for the same bus and coordinate with route/location deactivation.
 */
export async function createTripWithConflictCheck(input: TripSnapshotInput): Promise<TripDocument> {
  const database = getDatabase();
  const operatorObjectId = new ObjectId(input.operatorId);
  const busObjectId = new ObjectId(input.busId);
  const routeObjectId = new ObjectId(input.routeId);
  const session = getClient().startSession();
  let createdDocument: TripDocument | undefined;

  try {
    await session.withTransaction(async () => {
      const buses = database.collection<BusDocument>(BUSES_COLLECTION);
      const routes = database.collection<RouteDocument>(ROUTES_COLLECTION);
      const locations = database.collection<LocationDocument>(LOCATIONS_COLLECTION);
      const trips = database.collection<TripDocument>(TRIPS_COLLECTION);

      if (input.scheduleTemplateId) {
        const templates = database.collection<ScheduleTemplateDocument>(SCHEDULE_TEMPLATES_COLLECTION);
        const templateLock = await templates.updateOne(
          { _id: input.scheduleTemplateId, operatorId: operatorObjectId, status: "ACTIVE", ...(input.scheduleTemplateUpdatedAt ? { updatedAt: input.scheduleTemplateUpdatedAt } : {}) },
          { $inc: { generationRevision: 1 } },
          { session },
        );
        if (templateLock.matchedCount !== 1) throw new TripTemplateInactiveError();

        const alreadyGenerated = await trips.findOne(
          { scheduleTemplateId: input.scheduleTemplateId, serviceDate: input.serviceDate },
          { session, projection: { _id: 1 } },
        );
        if (alreadyGenerated) throw new TripAlreadyGeneratedError();
      }

      const busLock = await buses.updateOne(
        { _id: busObjectId, operatorId: operatorObjectId, status: "ACTIVE" },
        { $inc: { tripAssignmentVersion: 1 } },
        { session },
      );
      if (busLock.matchedCount !== 1) {
        throw new TripReferenceUnavailableError("The selected bus is not active in this operator");
      }

      const routeLock = await routes.updateOne(
        { _id: routeObjectId, operatorId: operatorObjectId, status: "ACTIVE" },
        { $inc: { tripAssignmentVersion: 1 } },
        { session },
      );
      if (routeLock.matchedCount !== 1) {
        throw new TripReferenceUnavailableError("The selected route is not active in this operator");
      }

      const route = await routes.findOne(
        { _id: routeObjectId, operatorId: operatorObjectId, status: "ACTIVE" },
        { session },
      );
      if (!route) throw new TripReferenceUnavailableError("The selected route is not active in this operator");

      const uniqueLocationIds = [...new Map(
        route.stops.map((stop) => [stop.locationId.toHexString(), stop.locationId]),
      ).values()];
      const locationLock = await locations.updateMany(
        { _id: { $in: uniqueLocationIds }, status: "ACTIVE" },
        { $inc: { tripAssignmentVersion: 1 } },
        { session },
      );
      if (locationLock.matchedCount !== uniqueLocationIds.length) {
        throw new TripReferenceUnavailableError("One or more route locations are no longer active");
      }

      const source = await loadTripSnapshotSource(input.operatorId, input.routeId, input.busId, session);
      const document = buildTripDocument(source, input);
      const turnaroundMs = getEnv().TRIP_TURNAROUND_MINUTES * 60_000;

      const conflictingTrip = await trips.findOne(
        {
          operatorId: operatorObjectId,
          busId: busObjectId,
          status: { $in: ["SCHEDULED", "COMPLETED"] },
          departureAt: { $lt: new Date(document.arrivalAt.getTime() + turnaroundMs) },
          arrivalAt: { $gt: new Date(document.departureAt.getTime() - turnaroundMs) },
        },
        { session, projection: { _id: 1 } },
      );
      if (conflictingTrip) throw new TripBusScheduleConflictError();

      await trips.insertOne(document, { session });
      createdDocument = document;
    });
  } finally {
    await session.endSession();
  }

  if (!createdDocument) throw new Error("Trip transaction completed without creating a trip");
  return createdDocument;
}

export function serializeTrip(document: TripDocument): SerializedOperatorTrip {
  const result: SerializedOperatorTrip = {
    id: document._id.toHexString(),
    operatorId: document.operatorId.toHexString(),
    routeId: document.routeId.toHexString(),
    busId: document.busId.toHexString(),
    serviceDate: document.serviceDate,
    departureAt: document.departureAt.toISOString(),
    arrivalAt: document.arrivalAt.toISOString(),
    originLocationId: document.originLocationId.toHexString(),
    destinationLocationId: document.destinationLocationId.toHexString(),
    routeNameSnapshot: document.routeNameSnapshot,
    busRegistrationSnapshot: document.busRegistrationSnapshot,
    stops: document.stops.map((stop) => ({
      locationId: stop.locationId.toHexString(),
      locationName: stop.locationName,
      city: stop.city,
      sequence: stop.sequence,
      arrivalAt: stop.arrivalAt.toISOString(),
      departureAt: stop.departureAt.toISOString(),
      boardingAllowed: stop.boardingAllowed,
      droppingAllowed: stop.droppingAllowed,
    })),
    seatLayoutSnapshot: structuredClone(document.seatLayoutSnapshot),
    status: document.status,
    createdBy: document.createdBy,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
  if (document.scheduleTemplateId) result.scheduleTemplateId = document.scheduleTemplateId.toHexString();
  if (document.cancellationReason !== undefined) result.cancellationReason = document.cancellationReason;
  return result;
}
