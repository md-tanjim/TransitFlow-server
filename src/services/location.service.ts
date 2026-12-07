import { MongoServerError, ObjectId } from "mongodb";
import type { Filter } from "mongodb";

import { getDatabase } from "../config/db.js";
import { LOCATIONS_COLLECTION, type LocationDocument, type LocationPoint } from "../types/location.js";
import { ROUTES_COLLECTION, type RouteDocument } from "../types/route.js";
import type { CreateLocationInput, ListLocationsQuery, UpdateLocationInput } from "../validations/location.validation.js";

export class LocationNotFoundError extends Error {
  constructor(message = "Location not found") { super(message); this.name = "LocationNotFoundError"; }
}
export class LocationSlugConflictError extends Error {
  constructor(message = "A location with this slug already exists") { super(message); this.name = "LocationSlugConflictError"; }
}
export class LocationInUseError extends Error {
  constructor(message = "This location is referenced by an active route and cannot be deactivated") { super(message); this.name = "LocationInUseError"; }
}
export class LocationStatusConflictError extends Error {
  constructor(message = "This location is already inactive") { super(message); this.name = "LocationStatusConflictError"; }
}

export interface SerializedLocation {
  id: string;
  slug: string;
  name: string;
  nameBangla?: string;
  normalizedName: string;
  aliases: string[];
  type: LocationDocument["type"];
  city: string;
  district: string;
  division: string;
  address?: string;
  coordinates?: { longitude: number; latitude: number };
  status: LocationDocument["status"];
  createdAt: string;
  updatedAt: string;
}

export interface LocationListResult {
  items: SerializedLocation[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

function normalizedName(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("en-US").trim().replace(/\s+/g, " ");
}

function escapeSearchText(value: string): string {
  const specialCharacters = ".^$*+?()[]{}|\\";
  return [...value].map((character) => specialCharacters.includes(character) ? "\\" + character : character).join("");
}

function serializeLocation(document: LocationDocument): SerializedLocation {
  const result: SerializedLocation = {
    id: document._id.toHexString(),
    slug: document.slug,
    name: document.name,
    normalizedName: document.normalizedName,
    aliases: document.aliases,
    type: document.type,
    city: document.city,
    district: document.district,
    division: document.division,
    status: document.status,
    createdAt: document.createdAt.toISOString(),
    updatedAt: document.updatedAt.toISOString(),
  };
  if (document.nameBangla !== undefined) result.nameBangla = document.nameBangla;
  if (document.address !== undefined) result.address = document.address;
  if (document.coordinates !== undefined) {
    result.coordinates = {
      longitude: document.coordinates.coordinates[0],
      latitude: document.coordinates.coordinates[1],
    };
  }
  return result;
}

function duplicateSlug(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

function applyLocationFields(
  document: LocationDocument,
  input: CreateLocationInput | UpdateLocationInput,
): void {
  if (input.slug !== undefined) document.slug = input.slug;
  if (input.name !== undefined) {
    document.name = input.name;
    document.normalizedName = normalizedName(input.name);
  }
  if (input.nameBangla !== undefined) document.nameBangla = input.nameBangla;
  if (input.aliases !== undefined) document.aliases = input.aliases;
  if (input.type !== undefined) document.type = input.type;
  if (input.city !== undefined) document.city = input.city;
  if (input.district !== undefined) document.district = input.district;
  if (input.division !== undefined) document.division = input.division;
  if (input.address !== undefined) document.address = input.address;
  if (input.coordinates !== undefined) {
    const point: LocationPoint = { type: "Point", coordinates: [input.coordinates.longitude, input.coordinates.latitude] };
    document.coordinates = point;
  }
}

export async function createLocation(input: CreateLocationInput): Promise<SerializedLocation> {
  const now = new Date();
  const document: LocationDocument = {
    _id: new ObjectId(),
    slug: input.slug,
    name: input.name,
    normalizedName: normalizedName(input.name),
    aliases: input.aliases,
    type: input.type,
    city: input.city,
    district: input.district,
    division: input.division,
    status: "ACTIVE",
    tripAssignmentVersion: 0,
    createdAt: now,
    updatedAt: now,
  };
  applyLocationFields(document, input);

  try {
    await getDatabase().collection<LocationDocument>(LOCATIONS_COLLECTION).insertOne(document);
  } catch (error) {
    if (duplicateSlug(error)) throw new LocationSlugConflictError();
    throw error;
  }
  return serializeLocation(document);
}

export async function listLocations(params: ListLocationsQuery): Promise<LocationListResult> {
  const filter: Filter<LocationDocument> = { status: "ACTIVE" };
  if (params.type) filter.type = params.type;
  if (params.city) filter.city = new RegExp(escapeSearchText(params.city), "i");
  if (params.district) filter.district = new RegExp(escapeSearchText(params.district), "i");
  if (params.division) filter.division = new RegExp(escapeSearchText(params.division), "i");
  if (params.q) {
    const expression = new RegExp(escapeSearchText(params.q), "i");
    filter.$or = [
      { name: expression },
      { normalizedName: expression },
      { nameBangla: expression },
      { aliases: expression },
      { city: expression },
      { district: expression },
      { slug: expression },
    ];
  }

  const collection = getDatabase().collection<LocationDocument>(LOCATIONS_COLLECTION);
  const [documents, total] = await Promise.all([
    collection.find(filter).sort({ normalizedName: 1, _id: 1 }).skip((params.page - 1) * params.limit).limit(params.limit).toArray(),
    collection.countDocuments(filter),
  ]);
  return {
    items: documents.map(serializeLocation),
    pagination: { page: params.page, limit: params.limit, total, totalPages: Math.ceil(total / params.limit) },
  };
}

export async function updateLocation(locationId: string, input: UpdateLocationInput): Promise<SerializedLocation> {
  const collection = getDatabase().collection<LocationDocument>(LOCATIONS_COLLECTION);
  const id = new ObjectId(locationId);
  const current = await collection.findOne({ _id: id });
  if (!current) throw new LocationNotFoundError();

  const nextDocument: LocationDocument = { ...current };
  applyLocationFields(nextDocument, input);
  if (input.status !== undefined) nextDocument.status = input.status;
  nextDocument.updatedAt = new Date();

  if (current.status === "INACTIVE" && input.status !== "ACTIVE") {
    throw new LocationStatusConflictError("An inactive location must be reactivated before its details can be edited");
  }

  const updateFields = Object.fromEntries(
    Object.entries(nextDocument).filter(([key]) => key !== "_id" && key !== "createdAt" && key !== "tripAssignmentVersion"),
  );
  try {
    const result = await collection.updateOne(
      { _id: id, status: current.status, updatedAt: current.updatedAt },
      { $set: updateFields },
    );
    if (result.matchedCount !== 1) throw new LocationStatusConflictError("The location changed while this update was being processed; reload and retry");
  } catch (error) {
    if (error instanceof LocationStatusConflictError) throw error;
    if (duplicateSlug(error)) throw new LocationSlugConflictError();
    throw error;
  }
  return serializeLocation(nextDocument);
}

export async function deactivateLocation(locationId: string): Promise<SerializedLocation> {
  const collection = getDatabase().collection<LocationDocument>(LOCATIONS_COLLECTION);
  const id = new ObjectId(locationId);
  const current = await collection.findOne({ _id: id });
  if (!current) throw new LocationNotFoundError();
  if (current.status === "INACTIVE") throw new LocationStatusConflictError();

  const activeRoute = await getDatabase().collection<RouteDocument>(ROUTES_COLLECTION).findOne({
    status: "ACTIVE",
    "stops.locationId": id,
  });
  if (activeRoute) throw new LocationInUseError();

  const now = new Date();
  const result = await collection.updateOne(
    { _id: id, status: "ACTIVE", updatedAt: current.updatedAt },
    { $set: { status: "INACTIVE", updatedAt: now } },
  );
  if (result.matchedCount !== 1) throw new LocationStatusConflictError("The location changed while deactivation was being processed; reload and retry");
  return serializeLocation({ ...current, status: "INACTIVE", updatedAt: now });
}
