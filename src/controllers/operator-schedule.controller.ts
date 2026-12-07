import type { NextFunction, Request, Response } from "express";

import {
  createScheduleTemplate as createScheduleTemplateService,
  generateTripsFromScheduleTemplate as generateTripsService,
  getScheduleTemplate as getScheduleTemplateService,
  listScheduleTemplates as listScheduleTemplatesService,
  pauseScheduleTemplate as pauseScheduleTemplateService,
  ScheduleTemplateConflictError,
  ScheduleTemplateNotFoundError,
  ScheduleTemplateReferenceError,
  updateScheduleTemplate as updateScheduleTemplateService,
} from "../services/operator-schedule.service.js";
import { getOperatorContext } from "../utils/operator-context.js";
import type {
  CreateScheduleTemplateInput,
  GenerateTemplateTripsInput,
  ListScheduleTemplatesQuery,
  UpdateScheduleTemplateInput,
} from "../validations/operator-schedule.validation.js";

function handleScheduleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ScheduleTemplateNotFoundError) {
    res.status(404).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof ScheduleTemplateConflictError) {
    res.status(409).json({ success: false, message: error.message });
    return;
  }
  if (error instanceof ScheduleTemplateReferenceError) {
    res.status(422).json({ success: false, message: error.message });
    return;
  }
  next(error);
}

export async function listScheduleTemplates(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const query = req.validatedQuery as ListScheduleTemplatesQuery;
    const result = await listScheduleTemplatesService(context.operatorId, query);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleScheduleError(error, res, next);
  }
}

export async function createScheduleTemplate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const result = await createScheduleTemplateService(
      context.operatorId,
      context.userId,
      req.body as CreateScheduleTemplateInput,
    );
    res.status(201).json({ success: true, message: "Schedule template created", data: result });
  } catch (error) {
    handleScheduleError(error, res, next);
  }
}

export async function getScheduleTemplate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { templateId } = req.validatedParams as { operatorId: string; templateId: string };
    const result = await getScheduleTemplateService(context.operatorId, templateId);
    res.status(200).json({ success: true, data: result });
  } catch (error) {
    handleScheduleError(error, res, next);
  }
}

export async function updateScheduleTemplate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { templateId } = req.validatedParams as { operatorId: string; templateId: string };
    const result = await updateScheduleTemplateService(
      context.operatorId,
      templateId,
      req.body as UpdateScheduleTemplateInput,
    );
    res.status(200).json({ success: true, message: "Schedule template updated", data: result });
  } catch (error) {
    handleScheduleError(error, res, next);
  }
}

export async function pauseScheduleTemplate(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { templateId } = req.validatedParams as { operatorId: string; templateId: string };
    const result = await pauseScheduleTemplateService(context.operatorId, templateId);
    res.status(200).json({ success: true, message: "Schedule template paused", data: result });
  } catch (error) {
    handleScheduleError(error, res, next);
  }
}

export async function generateScheduleTemplateTrips(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const context = getOperatorContext(req, res);
    if (!context) return;
    const { templateId } = req.validatedParams as { operatorId: string; templateId: string };
    const result = await generateTripsService(
      context.operatorId,
      context.userId,
      templateId,
      req.body as GenerateTemplateTripsInput,
    );
    res.status(200).json({ success: true, message: "Schedule template generation completed", data: result });
  } catch (error) {
    handleScheduleError(error, res, next);
  }
}
