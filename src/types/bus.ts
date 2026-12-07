import type { ObjectId } from "mongodb";

export const BUS_STATUSES = ["ACTIVE", "MAINTENANCE", "INACTIVE"] as const;
export type BusStatus = (typeof BUS_STATUSES)[number];

export const BUS_VEHICLE_TYPES = ["COACH", "MINIBUS", "DOUBLE_DECKER"] as const;
export type BusVehicleType = (typeof BUS_VEHICLE_TYPES)[number];

export const BUS_SERVICE_TYPES = ["AC", "NON_AC", "MIXED"] as const;
export type BusServiceType = (typeof BUS_SERVICE_TYPES)[number];

export const SEAT_CATEGORIES = ["STANDARD", "PREMIUM", "SLEEPER"] as const;
export type SeatCategory = (typeof SEAT_CATEGORIES)[number];

/** Position units use a 0–1000 canvas, so layouts scale to any screen size. */
export interface SeatPosition {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number | undefined;
  level?: 1 | 2 | undefined;
}

/** The id is stable within a bus layout and will identify a seat in Phase 6. */
export interface SeatDefinition {
  id: string;
  label: string;
  category: SeatCategory;
  position: SeatPosition;
}

export interface SeatLayout {
  version: number;
  canvasWidth: 1000;
  canvasHeight: 1000;
  seats: SeatDefinition[];
}

export interface BusDocument {
  _id: ObjectId;
  operatorId: ObjectId;
  registrationNumber: string;
  displayName?: string;
  vehicleType: BusVehicleType;
  serviceType: BusServiceType;
  amenities: string[];
  seatLayout: SeatLayout;
  status: BusStatus;
  /** Internal write-guard revision used to serialize trip assignments. */
  tripAssignmentVersion?: number;
  notes?: string;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Passenger capacity is derived from seatLayout.seats.length, not duplicated. */
export const BUSES_COLLECTION = "buses";
