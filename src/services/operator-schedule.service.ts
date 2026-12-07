import { MongoServerError, ObjectId } from "mongodb";
import type { Filter } from "mongodb";

import { getDatabase } from "../config/db.js";
import {
  SCHEDULE_TEMPLATES_COLLECTION,
  type ScheduleTemplateDocument,
  type ScheduleTemplateStatus,
} from "../types/schedule-template.js";
import { TRIPS_COLLECTION, type TripDocument } from "../types/trip.js";
import type {
  CreateScheduleTemplateInput,
  GenerateTemplateTripsInput,
  ListScheduleTemplatesQuery,
  UpdateScheduleTemplateInput,
} from "../validations/operator-schedule.validation.js";
import {
  createTripWithConflictCheck,
  dhakaLocalDateTimeToInstant,
  loadTripSnapshotSource,
  TripAlreadyGeneratedError,
  TripBusScheduleConflictError,
  TripTemplateInactiveError,
} from "../utils/trip-snapshot.js";

export class ScheduleTemplateNotFoundError extends Error {
  constructor() { super("Schedule template not found"); this.name = "ScheduleTemplateNotFoundError"; }
}
export class ScheduleTemplateConflictError extends Error {
  constructor(message = "The schedule template status does not allow this operation") {
    super(message);
    this.name = "ScheduleTemplateConflictError";
  }
}
export class ScheduleTemplateReferenceError extends Error {
  constructor(message = "The selected active bus or route is unavailable in this operator") {
    super(message);
    this.name = "ScheduleTemplateReferenceError";
  }
}

export interface SerializedScheduleTemplate {
  id: string;
  operatorId: string;
  name: string;
  routeId: string;
  busId: string;
  weekdays: number[];
  departureTime: string;
  timezone: "Asia/Dhaka";
  effectiveFrom: string;
  effectiveUntil?: string;
  status: ScheduleTemplateStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleTemplateListResult {
  items: SerializedScheduleTemplate[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface GenerateTemplateTripsResult {
  templateId: string;
  startDate: string;
  endDate: string;
  created: Array<{ serviceDate: string; tripId: string }>;
  skipped: Array<{ serviceDate: string; reason: "WEEKDAY_NOT_SCHEDULED" | "OUTSIDE_EFFECTIVE_PERIOD" | "ALREADY_EXISTS" | "BUS_CONFLICT" }>;
  summary: { requestedDates: number; created: number; skipped: number };
}

function serializeTemplate(document: ScheduleTemplateDocument): SerializedScheduleTemplate {
  const result: SerializedScheduleTemplate = {
    id: document._id.toHexString(),
    operatorId: document.operatorId.toHexString(),
    name: document.name,
    routeId: document.routeId.toHexString(),
    busId: document.busId.toHexString(),
    weekdays: document.weekdays,
    departureTime: document.departureTime,
    timezone: document.timezone,
    effectiveFrom: document.effectiveFrom,
    status: document.status,
    createdBy: document.createdBy,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
  if (document.effectiveUntil !== undefined) result.effectiveUntil = document.effectiveUntil;
  return result;
}

function escapeSearchText(value: string): string {
  const specialCharacters = ".^$*+?()[]{}|\\";
  return [...value].map((character) => specialCharacters.includes(character) ? "\\" + character : character).join("");
}

async function assertActiveReferences(operatorId: string, routeId: string, busId: string): Promise<void> {
  try {
    await loadTripSnapshotSource(operatorId, routeId, busId);
  } catch (error) {
    if (error instanceof Error && error.name === "TripReferenceUnavailableError") {
      throw new ScheduleTemplateReferenceError(error.message);
    }
    throw error;
  }
}

export async function createScheduleTemplate(
  operatorId: string,
  actorUserId: string,
  input: CreateScheduleTemplateInput,
): Promise<SerializedScheduleTemplate> {
  await assertActiveReferences(operatorId, input.routeId, input.busId);
  const now = new Date();
  const document: ScheduleTemplateDocument = {
    _id: new ObjectId(),
    operatorId: new ObjectId(operatorId),
    name: input.name,
    routeId: new ObjectId(input.routeId),
    busId: new ObjectId(input.busId),
    weekdays: input.weekdays,
    departureTime: input.departureTime,
    timezone: "Asia/Dhaka",
    effectiveFrom: input.effectiveFrom,
    status: "ACTIVE",
    generationRevision: 0,
    createdBy: actorUserId,
    createdAt: now,
    updatedAt: now,
  };
  if (input.effectiveUntil !== undefined) document.effectiveUntil = input.effectiveUntil;

  await getDatabase().collection<ScheduleTemplateDocument>(SCHEDULE_TEMPLATES_COLLECTION).insertOne(document);
  return serializeTemplate(document);
}

export async function listScheduleTemplates(
  operatorId: string,
  params: ListScheduleTemplatesQuery,
): Promise<ScheduleTemplateListResult> {
  const filter: Filter<ScheduleTemplateDocument> = { operatorId: new ObjectId(operatorId) };
  if (params.status) filter.status = params.status;
  if (params.routeId) filter.routeId = new ObjectId(params.routeId);
  if (params.busId) filter.busId = new ObjectId(params.busId);
  if (params.q) filter.name = new RegExp(escapeSearchText(params.q), "i");

  const collection = getDatabase().collection<ScheduleTemplateDocument>(SCHEDULE_TEMPLATES_COLLECTION);
  const [documents, total] = await Promise.all([
    collection.find(filter).sort({ createdAt: -1, _id: -1 })
      .skip((params.page - 1) * params.limit).limit(params.limit).toArray(),
    collection.countDocuments(filter),
  ]);
  return {
    items: documents.map(serializeTemplate),
    pagination: { page: params.page, limit: params.limit, total, totalPages: Math.ceil(total / params.limit) },
  };
}

export async function getScheduleTemplate(
  operatorId: string,
  templateId: string,
): Promise<SerializedScheduleTemplate> {
  const document = await getDatabase().collection<ScheduleTemplateDocument>(SCHEDULE_TEMPLATES_COLLECTION)
    .findOne({ _id: new ObjectId(templateId), operatorId: new ObjectId(operatorId) });
  if (!document) throw new ScheduleTemplateNotFoundError();
  return serializeTemplate(document);
}

export async function updateScheduleTemplate(
  operatorId: string,
  templateId: string,
  input: UpdateScheduleTemplateInput,
): Promise<SerializedScheduleTemplate> {
  const collection = getDatabase().collection<ScheduleTemplateDocument>(SCHEDULE_TEMPLATES_COLLECTION);
  const filter = { _id: new ObjectId(templateId), operatorId: new ObjectId(operatorId) };
  const current = await collection.findOne(filter);
  if (!current) throw new ScheduleTemplateNotFoundError();
  if (current.status === "ARCHIVED") {
    throw new ScheduleTemplateConflictError("An archived schedule template cannot be changed or reactivated");
  }

  const routeId = input.routeId ?? current.routeId.toHexString();
  const busId = input.busId ?? current.busId.toHexString();
  const effectiveFrom = input.effectiveFrom ?? current.effectiveFrom;
  const effectiveUntil = input.effectiveUntil === null
    ? undefined
    : input.effectiveUntil ?? current.effectiveUntil;

  if (effectiveUntil !== undefined && effectiveUntil < effectiveFrom) {
    throw new ScheduleTemplateConflictError("Effective end date must not be earlier than the start date");
  }
  if (input.routeId !== undefined || input.busId !== undefined) {
    await assertActiveReferences(operatorId, routeId, busId);
  }

  const updates: Partial<ScheduleTemplateDocument> = { updatedAt: new Date() };
  if (input.name !== undefined) updates.name = input.name;
  if (input.routeId !== undefined) updates.routeId = new ObjectId(input.routeId);
  if (input.busId !== undefined) updates.busId = new ObjectId(input.busId);
  if (input.weekdays !== undefined) updates.weekdays = input.weekdays;
  if (input.departureTime !== undefined) updates.departureTime = input.departureTime;
  if (input.effectiveFrom !== undefined) updates.effectiveFrom = input.effectiveFrom;
  if (input.status !== undefined) updates.status = input.status;

  const update: {
    $set: Partial<ScheduleTemplateDocument>;
    $unset?: { effectiveUntil: "" };
  } = { $set: updates };
  if (input.effectiveUntil === null) {
    update.$unset = { effectiveUntil: "" };
  } else if (input.effectiveUntil !== undefined) {
    updates.effectiveUntil = input.effectiveUntil;
  }

  const result = await collection.updateOne(
    { ...filter, status: current.status, updatedAt: current.updatedAt },
    update,
  );
  if (result.matchedCount !== 1) {
    throw new ScheduleTemplateConflictError("The template changed during this update; reload and retry");
  }

  const updated = await collection.findOne(filter);
  if (!updated) throw new ScheduleTemplateNotFoundError();
  return serializeTemplate(updated);
}

export async function pauseScheduleTemplate(
  operatorId: string,
  templateId: string,
): Promise<SerializedScheduleTemplate> {
  const collection = getDatabase().collection<ScheduleTemplateDocument>(SCHEDULE_TEMPLATES_COLLECTION);
  const filter = { _id: new ObjectId(templateId), operatorId: new ObjectId(operatorId) };
  const current = await collection.findOne(filter);
  if (!current) throw new ScheduleTemplateNotFoundError();
  if (current.status !== "ACTIVE") {
    throw new ScheduleTemplateConflictError("Only an active schedule template can be paused");
  }

  const now = new Date();
  const result = await collection.updateOne(
    { ...filter, status: "ACTIVE", updatedAt: current.updatedAt },
    { $set: { status: "PAUSED", updatedAt: now } },
  );
  if (result.matchedCount !== 1) {
    throw new ScheduleTemplateConflictError("The template changed while it was being paused; reload and retry");
  }
  return serializeTemplate({ ...current, status: "PAUSED", updatedAt: now });
}

function nextDate(value: string): string {
  const date = new Date(value + "T00:00:00.000Z");
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function isoWeekday(value: string): number {
  const day = new Date(value + "T00:00:00.000Z").getUTCDay();
  return day === 0 ? 7 : day;
}

function isDuplicateKey(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

export async function generateTripsFromScheduleTemplate(
  operatorId: string,
  actorUserId: string,
  templateId: string,
  input: GenerateTemplateTripsInput,
): Promise<GenerateTemplateTripsResult> {
  const database = getDatabase();
  const template = await database.collection<ScheduleTemplateDocument>(SCHEDULE_TEMPLATES_COLLECTION)
    .findOne({ _id: new ObjectId(templateId), operatorId: new ObjectId(operatorId) });
  if (!template) throw new ScheduleTemplateNotFoundError();
  if (template.status !== "ACTIVE") {
    throw new ScheduleTemplateConflictError("Only an active schedule template can generate future trips");
  }

  const created: GenerateTemplateTripsResult["created"] = [];
  const skipped: GenerateTemplateTripsResult["skipped"] = [];
  const eligibleDates: string[] = [];

  for (let date = input.startDate; date <= input.endDate; date = nextDate(date)) {
    if (date < template.effectiveFrom || (template.effectiveUntil !== undefined && date > template.effectiveUntil)) {
      skipped.push({ serviceDate: date, reason: "OUTSIDE_EFFECTIVE_PERIOD" });
    } else if (!template.weekdays.includes(isoWeekday(date) as (typeof template.weekdays)[number])) {
      skipped.push({ serviceDate: date, reason: "WEEKDAY_NOT_SCHEDULED" });
    } else {
      eligibleDates.push(date);
    }
  }

  if (eligibleDates.length > 0) {
    for (const serviceDate of eligibleDates) {
      const departureAt = dhakaLocalDateTimeToInstant(serviceDate, template.departureTime);
      try {
        const document = await createTripWithConflictCheck({
          operatorId,
          actorUserId,
          routeId: template.routeId.toHexString(),
          busId: template.busId.toHexString(),
          serviceDate,
          departureAt,
          scheduleTemplateId: template._id,
          scheduleTemplateUpdatedAt: template.updatedAt,
        });
        created.push({ serviceDate, tripId: document._id.toHexString() });
      } catch (error) {
        if (error instanceof TripAlreadyGeneratedError) {
          skipped.push({ serviceDate, reason: "ALREADY_EXISTS" });
          continue;
        }
        if (error instanceof TripBusScheduleConflictError) {
          skipped.push({ serviceDate, reason: "BUS_CONFLICT" });
          continue;
        }
        if (error instanceof TripTemplateInactiveError) {
          throw new ScheduleTemplateConflictError(error.message);
        }
        if (!isDuplicateKey(error)) throw error;
        const existing = await database.collection<TripDocument>(TRIPS_COLLECTION)
          .findOne({ scheduleTemplateId: template._id, serviceDate });
        if (!existing) throw error;
        skipped.push({ serviceDate, reason: "ALREADY_EXISTS" });
      }
    }
  }

  skipped.sort((a, b) => a.serviceDate.localeCompare(b.serviceDate));
  const requestedDates = Math.floor(
    (new Date(input.endDate + "T00:00:00.000Z").getTime() -
      new Date(input.startDate + "T00:00:00.000Z").getTime()) / 86_400_000,
  ) + 1;

  return {
    templateId,
    startDate: input.startDate,
    endDate: input.endDate,
    created,
    skipped,
    summary: { requestedDates, created: created.length, skipped: skipped.length },
  };
}
