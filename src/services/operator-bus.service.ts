import { MongoServerError, ObjectId } from "mongodb";
import type { Filter } from "mongodb";

import { getDatabase } from "../config/db.js";
import {
  BUSES_COLLECTION,
  type BusDocument,
  type BusStatus,
  type SeatLayout,
} from "../types/bus.js";
import type {
  CreateOperatorBusInput,
  ListOperatorBusesQuery,
  UpdateOperatorBusInput,
} from "../validations/operator-bus.validation.js";

export class OperatorBusNotFoundError extends Error {
  constructor(message = "Bus not found") {
    super(message);
    this.name = "OperatorBusNotFoundError";
  }
}

export class OperatorBusRegistrationConflictError extends Error {
  constructor(message = "A bus with this registration number already exists in this operator") {
    super(message);
    this.name = "OperatorBusRegistrationConflictError";
  }
}

export class OperatorBusStatusConflictError extends Error {
  constructor(message = "The bus status does not allow this operation") {
    super(message);
    this.name = "OperatorBusStatusConflictError";
  }
}

export interface SerializedOperatorBus {
  id: string;
  operatorId: string;
  registrationNumber: string;
  displayName?: string;
  vehicleType: BusDocument["vehicleType"];
  serviceType: BusDocument["serviceType"];
  amenities: string[];
  seatLayout: SeatLayout;
  capacity: number;
  status: BusStatus;
  notes?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface OperatorBusListResult {
  items: SerializedOperatorBus[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

function serializeBus(document: BusDocument): SerializedOperatorBus {
  const result: SerializedOperatorBus = {
    id: document._id.toHexString(),
    operatorId: document.operatorId.toHexString(),
    registrationNumber: document.registrationNumber,
    vehicleType: document.vehicleType,
    serviceType: document.serviceType,
    amenities: document.amenities,
    seatLayout: document.seatLayout,
    capacity: document.seatLayout.seats.length,
    status: document.status,
    createdBy: document.createdBy,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };

  if (document.displayName !== undefined) result.displayName = document.displayName;
  if (document.notes !== undefined) result.notes = document.notes;
  return result;
}

function seatLayoutFromInput(input: CreateOperatorBusInput["seatLayout"], version: number): SeatLayout {
  return {
    version,
    canvasWidth: 1000,
    canvasHeight: 1000,
    seats: input.seats,
  };
}

function escapeSearchText(value: string): string {
  const specialCharacters = ".^$*+?()[]{}|\\";
  return [...value]
    .map((character) => specialCharacters.includes(character) ? "\\" + character : character)
    .join("");
}

function duplicateRegistration(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

export async function createOperatorBus(
  operatorId: string,
  actorUserId: string,
  input: CreateOperatorBusInput,
): Promise<SerializedOperatorBus> {
  const now = new Date();
  const document: BusDocument = {
    _id: new ObjectId(),
    operatorId: new ObjectId(operatorId),
    registrationNumber: input.registrationNumber,
    vehicleType: input.vehicleType,
    serviceType: input.serviceType,
    amenities: input.amenities,
    seatLayout: seatLayoutFromInput(input.seatLayout, 1),
    status: "ACTIVE",
    tripAssignmentVersion: 0,
    createdBy: actorUserId,
    createdAt: now,
    updatedAt: now,
  };

  if (input.displayName !== undefined) document.displayName = input.displayName;
  if (input.notes !== undefined) document.notes = input.notes;

  try {
    await getDatabase().collection<BusDocument>(BUSES_COLLECTION).insertOne(document);
  } catch (error) {
    if (duplicateRegistration(error)) throw new OperatorBusRegistrationConflictError();
    throw error;
  }

  return serializeBus(document);
}

export async function listOperatorBuses(
  operatorId: string,
  params: ListOperatorBusesQuery,
): Promise<OperatorBusListResult> {
  const filter: Filter<BusDocument> = { operatorId: new ObjectId(operatorId) };
  if (params.status) filter.status = params.status;
  if (params.vehicleType) filter.vehicleType = params.vehicleType;
  if (params.serviceType) filter.serviceType = params.serviceType;
  if (params.q) {
    const expression = new RegExp(escapeSearchText(params.q), "i");
    filter.$or = [
      { registrationNumber: expression },
      { displayName: expression },
    ];
  }

  const buses = getDatabase().collection<BusDocument>(BUSES_COLLECTION);
  const [documents, total] = await Promise.all([
    buses
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((params.page - 1) * params.limit)
      .limit(params.limit)
      .toArray(),
    buses.countDocuments(filter),
  ]);

  return {
    items: documents.map(serializeBus),
    pagination: {
      page: params.page,
      limit: params.limit,
      total,
      totalPages: Math.ceil(total / params.limit),
    },
  };
}

export async function getOperatorBus(
  operatorId: string,
  busId: string,
): Promise<SerializedOperatorBus> {
  const document = await getDatabase()
    .collection<BusDocument>(BUSES_COLLECTION)
    .findOne({ _id: new ObjectId(busId), operatorId: new ObjectId(operatorId) });

  if (!document) throw new OperatorBusNotFoundError();
  return serializeBus(document);
}

export async function updateOperatorBus(
  operatorId: string,
  busId: string,
  input: UpdateOperatorBusInput,
): Promise<SerializedOperatorBus> {
  const buses = getDatabase().collection<BusDocument>(BUSES_COLLECTION);
  const filter = { _id: new ObjectId(busId), operatorId: new ObjectId(operatorId) };
  const current = await buses.findOne(filter);
  if (!current) throw new OperatorBusNotFoundError();

  if (current.status === "INACTIVE" && input.status !== "ACTIVE") {
    throw new OperatorBusStatusConflictError("An inactive bus must be reactivated before it can be edited");
  }

  const updates: Partial<BusDocument> = { updatedAt: new Date() };
  if (input.registrationNumber !== undefined) updates.registrationNumber = input.registrationNumber;
  if (input.displayName !== undefined) updates.displayName = input.displayName;
  if (input.vehicleType !== undefined) updates.vehicleType = input.vehicleType;
  if (input.serviceType !== undefined) updates.serviceType = input.serviceType;
  if (input.amenities !== undefined) updates.amenities = input.amenities;
  if (input.status !== undefined) updates.status = input.status;
  if (input.notes !== undefined) updates.notes = input.notes;
  if (input.seatLayout !== undefined) {
    updates.seatLayout = seatLayoutFromInput(input.seatLayout, current.seatLayout.version + 1);
  }

  try {
    const updateResult = await buses.updateOne(
      { ...filter, status: current.status, updatedAt: current.updatedAt },
      { $set: updates },
    );
    if (updateResult.matchedCount !== 1) {
      throw new OperatorBusStatusConflictError("The bus changed while this update was being processed; reload and retry");
    }
  } catch (error) {
    if (error instanceof OperatorBusStatusConflictError) throw error;
    if (duplicateRegistration(error)) throw new OperatorBusRegistrationConflictError();
    throw error;
  }

  const updated = await buses.findOne(filter);
  if (!updated) throw new OperatorBusNotFoundError();
  return serializeBus(updated);
}

export async function deactivateOperatorBus(
  operatorId: string,
  busId: string,
): Promise<SerializedOperatorBus> {
  const buses = getDatabase().collection<BusDocument>(BUSES_COLLECTION);
  const result = await buses.findOneAndUpdate(
    {
      _id: new ObjectId(busId),
      operatorId: new ObjectId(operatorId),
      status: { $in: ["ACTIVE", "MAINTENANCE"] },
    },
    { $set: { status: "INACTIVE", updatedAt: new Date() } },
    { returnDocument: "after" },
  );

  if (!result) {
    const existing = await buses.findOne({ _id: new ObjectId(busId), operatorId: new ObjectId(operatorId) });
    if (!existing) throw new OperatorBusNotFoundError();
    throw new OperatorBusStatusConflictError("This bus is already inactive");
  }

  return serializeBus(result);
}
