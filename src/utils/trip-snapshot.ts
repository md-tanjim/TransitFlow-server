import { ObjectId } from "mongodb";

import { getDatabase } from "../config/db.js";
import { BUSES_COLLECTION, type BusDocument } from "../types/bus.js";
import { LOCATIONS_COLLECTION, type LocationDocument } from "../types/location.js";
import { ROUTES_COLLECTION, type RouteDocument } from "../types/route.js";
import type { TripDocument, TripStopSnapshot } from "../types/trip.js";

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

export interface TripSnapshotSource {
  bus: BusDocument;
  route: RouteDocument;
  locationsById: Map<string, LocationDocument>;
}

export interface TripSnapshotInput {
  operatorId: string;
  actorUserId: string;
  serviceDate: string;
  departureAt: Date;
  scheduleTemplateId?: ObjectId;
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

/** Builds one instant from a Bangladesh-local date and HH:mm template time. */
export function dhakaLocalDateTimeToInstant(serviceDate: string, localTime: string): Date {
  return new Date(serviceDate + "T" + localTime + ":00+06:00");
}

export async function loadTripSnapshotSource(
  operatorId: string,
  routeId: string,
  busId: string,
): Promise<TripSnapshotSource> {
  const database = getDatabase();
  const operatorObjectId = new ObjectId(operatorId);
  const [bus, route] = await Promise.all([
    database.collection<BusDocument>(BUSES_COLLECTION).findOne({
      _id: new ObjectId(busId),
      operatorId: operatorObjectId,
      status: "ACTIVE",
    }),
    database.collection<RouteDocument>(ROUTES_COLLECTION).findOne({
      _id: new ObjectId(routeId),
      operatorId: operatorObjectId,
      status: "ACTIVE",
    }),
  ]);

  if (!bus || !route) throw new TripReferenceUnavailableError();

  const locationIds = route.stops.map((stop) => stop.locationId);
  const locations = await database.collection<LocationDocument>(LOCATIONS_COLLECTION)
    .find({ _id: { $in: locationIds }, status: "ACTIVE" })
    .toArray();
  const locationsById = new Map(locations.map((location) => [location._id.toHexString(), location]));

  if (locationsById.size !== locationIds.length) {
    throw new TripReferenceUnavailableError("One or more active route locations are unavailable");
  }

  return { bus, route, locationsById };
}

export function buildTripDocument(
  source: TripSnapshotSource,
  input: TripSnapshotInput,
): TripDocument {
  if (dhakaLocalDateFromInstant(input.departureAt) !== input.serviceDate) {
    throw new TripServiceDateMismatchError();
  }

  const operatorId = new ObjectId(input.operatorId);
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
    operatorId,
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

