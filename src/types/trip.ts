import type { ObjectId } from "mongodb";

import type { SeatLayout } from "./bus.js";

export const TRIP_STATUSES = ["SCHEDULED", "CANCELLED", "COMPLETED"] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

/** Snapshot of a route stop with concrete local departure/arrival instants. */
export interface TripStopSnapshot {
  locationId: ObjectId;
  locationName: string;
  city: string;
  sequence: number;
  arrivalAt: Date;
  departureAt: Date;
  boardingAllowed: boolean;
  droppingAllowed: boolean;
}

/** A dated departure. Route, stop names and seat layout are snapshotted at creation. */
export interface TripDocument {
  _id: ObjectId;
  operatorId: ObjectId;
  routeId: ObjectId;
  busId: ObjectId;
  scheduleTemplateId?: ObjectId;
  serviceDate: string;
  departureAt: Date;
  arrivalAt: Date;
  originLocationId: ObjectId;
  destinationLocationId: ObjectId;
  routeNameSnapshot: string;
  busRegistrationSnapshot: string;
  stops: TripStopSnapshot[];
  seatLayoutSnapshot: SeatLayout;
  status: TripStatus;
  cancellationReason?: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export const TRIPS_COLLECTION = "trips";
