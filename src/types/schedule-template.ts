import type { ObjectId } from "mongodb";

/** ISO weekday numbering: Monday = 1, ..., Sunday = 7. */
export const ISO_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
export type IsoWeekday = (typeof ISO_WEEKDAYS)[number];

export const SCHEDULE_TEMPLATE_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED"] as const;
export type ScheduleTemplateStatus = (typeof SCHEDULE_TEMPLATE_STATUSES)[number];

/** One recurring departure rule. It is not itself a passenger-bookable trip. */
export interface ScheduleTemplateDocument {
  _id: ObjectId;
  operatorId: ObjectId;
  name: string;
  routeId: ObjectId;
  busId: ObjectId;
  weekdays: IsoWeekday[];
  departureTime: string;
  timezone: "Asia/Dhaka";
  effectiveFrom: string;
  effectiveUntil?: string;
  status: ScheduleTemplateStatus;
  /** Internal write-guard revision used to serialize generation against pause/archive. */
  generationRevision?: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

export const SCHEDULE_TEMPLATES_COLLECTION = "schedule_templates";
