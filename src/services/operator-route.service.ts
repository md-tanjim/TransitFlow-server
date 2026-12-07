import { ObjectId } from "mongodb";
import type { Filter } from "mongodb";

import { getDatabase } from "../config/db.js";
import { LOCATIONS_COLLECTION, type LocationDocument } from "../types/location.js";
import { ROUTES_COLLECTION, type RouteDocument, type RouteStop } from "../types/route.js";
import type { CreateOperatorRouteInput, ListOperatorRoutesQuery, UpdateOperatorRouteInput } from "../validations/operator-route.validation.js";

export class OperatorRouteNotFoundError extends Error {
  constructor(message = "Route not found") { super(message); this.name = "OperatorRouteNotFoundError"; }
}
export class OperatorRouteLocationNotFoundError extends Error {
  constructor(message = "One or more route locations were not found") { super(message); this.name = "OperatorRouteLocationNotFoundError"; }
}
export class OperatorRouteLocationInactiveError extends Error {
  constructor(message = "Inactive locations cannot be used in a new or updated route") { super(message); this.name = "OperatorRouteLocationInactiveError"; }
}
export class OperatorRouteStatusConflictError extends Error {
  constructor(message = "The route status does not allow this operation") { super(message); this.name = "OperatorRouteStatusConflictError"; }
}
export class OperatorRouteTimingError extends Error {
  constructor(message = "Route stop timing is inconsistent with the estimated duration") { super(message); this.name = "OperatorRouteTimingError"; }
}

export interface SerializedRouteStop {
  locationId: string;
  sequence: number;
  arrivalOffsetMinutes: number;
  departureOffsetMinutes: number;
  boardingAllowed: boolean;
  droppingAllowed: boolean;
  location: { id: string; slug: string; name: string; nameBangla?: string; city: string; district: string; division: string; type: LocationDocument["type"] };
}

export interface SerializedOperatorRoute {
  id: string;
  operatorId: string;
  name: string;
  originLocationId: string;
  destinationLocationId: string;
  origin: SerializedRouteStop["location"];
  destination: SerializedRouteStop["location"];
  stops: SerializedRouteStop[];
  distanceKm?: number;
  estimatedDurationMinutes: number;
  status: RouteDocument["status"];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OperatorRouteListResult {
  items: SerializedOperatorRoute[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

function escapeSearchText(value: string): string {
  const specialCharacters = ".^$*+?()[]{}|\\";
  return [...value].map((character) => specialCharacters.includes(character) ? "\\" + character : character).join("");
}

function mapLocation(location: LocationDocument): SerializedRouteStop["location"] {
  const result: SerializedRouteStop["location"] = {
    id: location._id.toHexString(), slug: location.slug, name: location.name,
    city: location.city, district: location.district, division: location.division, type: location.type,
  };
  if (location.nameBangla !== undefined) result.nameBangla = location.nameBangla;
  return result;
}

function serializeRoute(route: RouteDocument, locationsById: Map<string, LocationDocument>): SerializedOperatorRoute {
  const stops = route.stops.map((stop) => {
    const location = locationsById.get(stop.locationId.toHexString());
    if (!location) throw new OperatorRouteLocationNotFoundError();
    const serialized: SerializedRouteStop = {
      locationId: stop.locationId.toHexString(),
      sequence: stop.sequence,
      arrivalOffsetMinutes: stop.arrivalOffsetMinutes,
      departureOffsetMinutes: stop.departureOffsetMinutes,
      boardingAllowed: stop.boardingAllowed,
      droppingAllowed: stop.droppingAllowed,
      location: mapLocation(location),
    };
    return serialized;
  });
  const origin = locationsById.get(route.originLocationId.toHexString());
  const destination = locationsById.get(route.destinationLocationId.toHexString());
  if (!origin || !destination) throw new OperatorRouteLocationNotFoundError();

  const result: SerializedOperatorRoute = {
    id: route._id.toHexString(),
    operatorId: route.operatorId.toHexString(),
    name: route.name,
    originLocationId: route.originLocationId.toHexString(),
    destinationLocationId: route.destinationLocationId.toHexString(),
    origin: mapLocation(origin),
    destination: mapLocation(destination),
    stops,
    estimatedDurationMinutes: route.estimatedDurationMinutes,
    status: route.status,
    createdBy: route.createdBy,
    createdAt: route.createdAt.toISOString(),
    updatedAt: route.updatedAt.toISOString(),
  };
  if (route.distanceKm !== undefined) result.distanceKm = route.distanceKm;
  return result;
}

async function resolveLocations(locationIds: ObjectId[], requireActive: boolean): Promise<Map<string, LocationDocument>> {
  const uniqueIds = [...new Map(locationIds.map((id) => [id.toHexString(), id])).values()];
  const filter = requireActive
    ? { _id: { $in: uniqueIds }, status: "ACTIVE" as const }
    : { _id: { $in: uniqueIds } };
  const documents = await getDatabase().collection<LocationDocument>(LOCATIONS_COLLECTION).find(filter).toArray();
  const byId = new Map(documents.map((document) => [document._id.toHexString(), document]));
  if (byId.size !== uniqueIds.length) {
    if (requireActive) {
      const existing = await getDatabase().collection<LocationDocument>(LOCATIONS_COLLECTION)
        .find({ _id: { $in: uniqueIds } }, { projection: { status: 1 } }).toArray();
      if (existing.length === uniqueIds.length) throw new OperatorRouteLocationInactiveError();
    }
    throw new OperatorRouteLocationNotFoundError();
  }
  return byId;
}

function validateAndBuildStops(stops: CreateOperatorRouteInput["stops"]): RouteStop[] {
  return stops.map((stop) => ({
    locationId: new ObjectId(stop.locationId),
    sequence: stop.sequence,
    arrivalOffsetMinutes: stop.arrivalOffsetMinutes,
    departureOffsetMinutes: stop.departureOffsetMinutes,
    boardingAllowed: stop.boardingAllowed,
    droppingAllowed: stop.droppingAllowed,
  }));
}

function validateTiming(stops: RouteStop[], estimatedDurationMinutes: number): void {
  const lastStop = stops.at(-1);
  if (!lastStop || lastStop.arrivalOffsetMinutes > estimatedDurationMinutes) throw new OperatorRouteTimingError();
}

async function serializeWithLookups(route: RouteDocument): Promise<SerializedOperatorRoute> {
  const ids = route.stops.map((stop) => stop.locationId);
  const locations = await resolveLocations(ids, false);
  return serializeRoute(route, locations);
}

export async function createOperatorRoute(
  operatorId: string,
  actorUserId: string,
  input: CreateOperatorRouteInput,
): Promise<SerializedOperatorRoute> {
  const stops = validateAndBuildStops(input.stops);
  validateTiming(stops, input.estimatedDurationMinutes);
  const locations = await resolveLocations(stops.map((stop) => stop.locationId), true);
  const now = new Date();
  const document: RouteDocument = {
    _id: new ObjectId(),
    operatorId: new ObjectId(operatorId),
    name: input.name,
    originLocationId: stops[0]!.locationId,
    destinationLocationId: stops.at(-1)!.locationId,
    stops,
    estimatedDurationMinutes: input.estimatedDurationMinutes,
    status: "ACTIVE",
    tripAssignmentVersion: 0,
    createdBy: actorUserId,
    createdAt: now,
    updatedAt: now,
  };
  if (input.distanceKm !== undefined) document.distanceKm = input.distanceKm;
  await getDatabase().collection<RouteDocument>(ROUTES_COLLECTION).insertOne(document);
  return serializeRoute(document, locations);
}

export async function listOperatorRoutes(operatorId: string, params: ListOperatorRoutesQuery): Promise<OperatorRouteListResult> {
  const filter: Filter<RouteDocument> = { operatorId: new ObjectId(operatorId) };
  if (params.status) filter.status = params.status;
  if (params.originLocationId) filter.originLocationId = new ObjectId(params.originLocationId);
  if (params.destinationLocationId) filter.destinationLocationId = new ObjectId(params.destinationLocationId);
  if (params.q) filter.name = new RegExp(escapeSearchText(params.q), "i");

  const collection = getDatabase().collection<RouteDocument>(ROUTES_COLLECTION);
  const [documents, total] = await Promise.all([
    collection.find(filter).sort({ createdAt: -1, _id: -1 }).skip((params.page - 1) * params.limit).limit(params.limit).toArray(),
    collection.countDocuments(filter),
  ]);
  const allLocationIds = documents.flatMap((route) => route.stops.map((stop) => stop.locationId));
  const locations = allLocationIds.length > 0
    ? await resolveLocations(allLocationIds, false)
    : new Map<string, LocationDocument>();

  return {
    items: documents.map((document) => serializeRoute(document, locations)),
    pagination: { page: params.page, limit: params.limit, total, totalPages: Math.ceil(total / params.limit) },
  };
}

export async function getOperatorRoute(operatorId: string, routeId: string): Promise<SerializedOperatorRoute> {
  const document = await getDatabase().collection<RouteDocument>(ROUTES_COLLECTION).findOne({
    _id: new ObjectId(routeId), operatorId: new ObjectId(operatorId),
  });
  if (!document) throw new OperatorRouteNotFoundError();
  return serializeWithLookups(document);
}

export async function updateOperatorRoute(
  operatorId: string,
  routeId: string,
  input: UpdateOperatorRouteInput,
): Promise<SerializedOperatorRoute> {
  const collection = getDatabase().collection<RouteDocument>(ROUTES_COLLECTION);
  const filter = { _id: new ObjectId(routeId), operatorId: new ObjectId(operatorId) };
  const current = await collection.findOne(filter);
  if (!current) throw new OperatorRouteNotFoundError();
  if (current.status === "INACTIVE" && input.status !== "ACTIVE") {
    throw new OperatorRouteStatusConflictError("An inactive route must be reactivated before its details can be edited");
  }

  const stops = input.stops !== undefined ? validateAndBuildStops(input.stops) : current.stops;
  const duration = input.estimatedDurationMinutes ?? current.estimatedDurationMinutes;
  validateTiming(stops, duration);
  const locations = await resolveLocations(stops.map((stop) => stop.locationId), true);
  const now = new Date();
  const updates: Partial<RouteDocument> = { updatedAt: now };
  if (input.name !== undefined) updates.name = input.name;
  if (input.stops !== undefined) {
    updates.stops = stops;
    updates.originLocationId = stops[0]!.locationId;
    updates.destinationLocationId = stops.at(-1)!.locationId;
  }
  if (input.estimatedDurationMinutes !== undefined) updates.estimatedDurationMinutes = input.estimatedDurationMinutes;
  if (input.distanceKm !== undefined) updates.distanceKm = input.distanceKm;
  if (input.status !== undefined) updates.status = input.status;

  const result = await collection.updateOne(
    { ...filter, status: current.status, updatedAt: current.updatedAt },
    { $set: updates },
  );
  if (result.matchedCount !== 1) throw new OperatorRouteStatusConflictError("The route changed while this update was being processed; reload and retry");
  const updated = await collection.findOne(filter);
  if (!updated) throw new OperatorRouteNotFoundError();
  return serializeRoute(updated, locations);
}

export async function deactivateOperatorRoute(operatorId: string, routeId: string): Promise<SerializedOperatorRoute> {
  const collection = getDatabase().collection<RouteDocument>(ROUTES_COLLECTION);
  const filter = { _id: new ObjectId(routeId), operatorId: new ObjectId(operatorId) };
  const current = await collection.findOne(filter);
  if (!current) throw new OperatorRouteNotFoundError();
  if (current.status === "INACTIVE") throw new OperatorRouteStatusConflictError("This route is already inactive");
  const now = new Date();
  const result = await collection.updateOne(
    { ...filter, status: "ACTIVE", updatedAt: current.updatedAt },
    { $set: { status: "INACTIVE", updatedAt: now } },
  );
  if (result.matchedCount !== 1) throw new OperatorRouteStatusConflictError("The route changed while deactivation was being processed; reload and retry");
  return serializeWithLookups({ ...current, status: "INACTIVE", updatedAt: now });
}
