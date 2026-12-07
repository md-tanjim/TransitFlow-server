import { ObjectId } from "mongodb";
import type { Filter } from "mongodb";

import { getDatabase } from "../config/db.js";
import { TRIPS_COLLECTION, type TripDocument } from "../types/trip.js";
import type {
  CancelOperatorTripInput,
  CreateOperatorTripInput,
  ListOperatorTripsQuery,
  UpdateOperatorTripInput,
} from "../validations/operator-trip.validation.js";
import {
  buildTripDocument,
  loadTripSnapshotSource,
  serializeTrip,
  TripReferenceUnavailableError,
  TripServiceDateMismatchError,
  type SerializedOperatorTrip,
} from "../utils/trip-snapshot.js";

export class OperatorTripNotFoundError extends Error {
  constructor() { super("Trip not found"); this.name = "OperatorTripNotFoundError"; }
}
export class OperatorTripStatusConflictError extends Error {
  constructor(message = "The trip status does not allow this operation") {
    super(message);
    this.name = "OperatorTripStatusConflictError";
  }
}

export interface OperatorTripListResult {
  items: SerializedOperatorTrip[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export async function createOperatorTrip(
  operatorId: string,
  actorUserId: string,
  input: CreateOperatorTripInput,
): Promise<SerializedOperatorTrip> {
  const source = await loadTripSnapshotSource(operatorId, input.routeId, input.busId);
  const document = buildTripDocument(source, {
    operatorId,
    actorUserId,
    serviceDate: input.serviceDate,
    departureAt: new Date(input.departureAt),
  });
  await getDatabase().collection<TripDocument>(TRIPS_COLLECTION).insertOne(document);
  return serializeTrip(document);
}

export async function listOperatorTrips(
  operatorId: string,
  params: ListOperatorTripsQuery,
): Promise<OperatorTripListResult> {
  const filter: Filter<TripDocument> = { operatorId: new ObjectId(operatorId) };
  if (params.status) filter.status = params.status;
  if (params.routeId) filter.routeId = new ObjectId(params.routeId);
  if (params.busId) filter.busId = new ObjectId(params.busId);
  if (params.originLocationId) filter.originLocationId = new ObjectId(params.originLocationId);
  if (params.destinationLocationId) filter.destinationLocationId = new ObjectId(params.destinationLocationId);
  if (params.fromDate || params.toDate) {
    const range: { $gte?: string; $lte?: string } = {};
    if (params.fromDate) range.$gte = params.fromDate;
    if (params.toDate) range.$lte = params.toDate;
    filter.serviceDate = range;
  }

  const collection = getDatabase().collection<TripDocument>(TRIPS_COLLECTION);
  const [documents, total] = await Promise.all([
    collection.find(filter).sort({ departureAt: 1, _id: 1 })
      .skip((params.page - 1) * params.limit).limit(params.limit).toArray(),
    collection.countDocuments(filter),
  ]);
  return {
    items: documents.map(serializeTrip),
    pagination: { page: params.page, limit: params.limit, total, totalPages: Math.ceil(total / params.limit) },
  };
}

export async function getOperatorTrip(operatorId: string, tripId: string): Promise<SerializedOperatorTrip> {
  const document = await getDatabase().collection<TripDocument>(TRIPS_COLLECTION).findOne({
    _id: new ObjectId(tripId),
    operatorId: new ObjectId(operatorId),
  });
  if (!document) throw new OperatorTripNotFoundError();
  return serializeTrip(document);
}

export async function updateOperatorTrip(
  operatorId: string,
  tripId: string,
  input: UpdateOperatorTripInput,
): Promise<SerializedOperatorTrip> {
  const collection = getDatabase().collection<TripDocument>(TRIPS_COLLECTION);
  const filter = { _id: new ObjectId(tripId), operatorId: new ObjectId(operatorId) };
  const current = await collection.findOne(filter);
  if (!current) throw new OperatorTripNotFoundError();
  if (current.status !== "SCHEDULED") {
    throw new OperatorTripStatusConflictError("Only a scheduled trip can be marked as completed");
  }

  const now = new Date();
  const result = await collection.updateOne(
    { ...filter, status: "SCHEDULED", updatedAt: current.updatedAt },
    { $set: { status: input.status, updatedAt: now } },
  );
  if (result.matchedCount !== 1) {
    throw new OperatorTripStatusConflictError("The trip changed during this update; reload and retry");
  }
  return serializeTrip({ ...current, status: input.status, updatedAt: now });
}

export async function cancelOperatorTrip(
  operatorId: string,
  tripId: string,
  input: CancelOperatorTripInput,
): Promise<SerializedOperatorTrip> {
  const collection = getDatabase().collection<TripDocument>(TRIPS_COLLECTION);
  const filter = { _id: new ObjectId(tripId), operatorId: new ObjectId(operatorId) };
  const current = await collection.findOne(filter);
  if (!current) throw new OperatorTripNotFoundError();
  if (current.status !== "SCHEDULED") {
    throw new OperatorTripStatusConflictError("Only a scheduled trip can be cancelled");
  }

  const now = new Date();
  const result = await collection.updateOne(
    { ...filter, status: "SCHEDULED", updatedAt: current.updatedAt },
    { $set: { status: "CANCELLED", cancellationReason: input.reason, updatedAt: now } },
  );
  if (result.matchedCount !== 1) {
    throw new OperatorTripStatusConflictError("The trip changed while cancellation was being processed; reload and retry");
  }
  return serializeTrip({ ...current, status: "CANCELLED", cancellationReason: input.reason, updatedAt: now });
}

export { TripReferenceUnavailableError, TripServiceDateMismatchError };
