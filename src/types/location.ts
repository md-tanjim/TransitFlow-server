import type { ObjectId } from "mongodb";

export const LOCATION_TYPES = ["BUS_TERMINAL", "BUS_STOP"] as const;
export type LocationType = (typeof LOCATION_TYPES)[number];

export const LOCATION_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type LocationStatus = (typeof LOCATION_STATUSES)[number];

/** GeoJSON point: coordinates are [longitude, latitude]. */
export interface LocationPoint {
  type: "Point";
  coordinates: [number, number];
}

/** Shared platform catalogue entry referenced by routes across operators. */
export interface LocationDocument {
  _id: ObjectId;
  slug: string;
  name: string;
  nameBangla?: string;
  normalizedName: string;
  aliases: string[];
  type: LocationType;
  city: string;
  district: string;
  division: string;
  address?: string;
  coordinates?: LocationPoint;
  status: LocationStatus;
  /** Internal write-guard revision used while creating trips from routes. */
  tripAssignmentVersion?: number;
  createdAt: Date;
  updatedAt: Date;
}

export const LOCATIONS_COLLECTION = "locations";
