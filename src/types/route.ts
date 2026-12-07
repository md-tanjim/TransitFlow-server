import type { ObjectId } from "mongodb";

export const ROUTE_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type RouteStatus = (typeof ROUTE_STATUSES)[number];

/** Ordered route stop; times are minute offsets from the route departure. */
export interface RouteStop {
  locationId: ObjectId;
  sequence: number;
  arrivalOffsetMinutes: number;
  departureOffsetMinutes: number;
  boardingAllowed: boolean;
  droppingAllowed: boolean;
}

export interface RouteDocument {
  _id: ObjectId;
  operatorId: ObjectId;
  name: string;
  originLocationId: ObjectId;
  destinationLocationId: ObjectId;
  stops: RouteStop[];
  distanceKm?: number;
  estimatedDurationMinutes: number;
  status: RouteStatus;
  /** Internal write-guard revision used to serialize trip assignments. */
  tripAssignmentVersion?: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export const ROUTES_COLLECTION = "routes";
