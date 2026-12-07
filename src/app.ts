import cors from "cors";
import express from "express";
import { toNodeHandler } from "better-auth/node";

import type { Auth } from "./config/auth.js";
import { getEnv } from "./config/env.js";
import { errorHandler } from "./middlewares/error.middleware.js";
import { createAdminOperatorRouter } from "./routes/admin.operator.routes.js";
import { createInvitationRouter } from "./routes/invitation.routes.js";
import { createOperatorInvitationRouter } from "./routes/operator-invitation.routes.js";
import { createOperatorRouter } from "./routes/operator.routes.js";
import { createOperatorBusRouter } from "./routes/operator-bus.routes.js";
import { createOperatorStaffRouter } from "./routes/operator-staff.routes.js";
import { createLocationRouter } from "./routes/location.routes.js";
import { createOperatorRouteRouter } from "./routes/operator-route.routes.js";
import { createOperatorScheduleRouter } from "./routes/operator-schedule.routes.js";
import { createOperatorTripRouter } from "./routes/operator-trip.routes.js";

export function createApp(auth: Auth) {
  const app = express();

  const frontendUrl = getEnv().FRONTEND_URL;

  // 1. CORS first so the auth handler's responses also carry the headers.
  //    Credentialed requests require an exact origin (never "*").
  app.use(
    cors({
      origin: frontendUrl,
      credentials: true,
    }),
  );

  // 2. Mount Better Auth BEFORE express.json(). Better Auth reads the raw
  //    request body itself; a JSON pre-parser would consume the stream.
  //    Express 5 requires a named wildcard ("*splat").
  app.all("/api/auth/*splat", toNodeHandler(auth));

  // 3. JSON parsing for the remaining application routes.
  app.use(express.json());

  // 4. Health check + business API routers.
  app.get("/api/health", (_req, res) => {
    res.status(200).json({
      success: true,
      message: "TransitFlow API is running.",
      timestamp: new Date().toISOString(),
    });
  });

  app.use("/api/operators", createOperatorRouter(auth));

  app.use("/api/admin/operators", createAdminOperatorRouter(auth));

  app.use("/api/operators/:operatorId/invitations", createOperatorInvitationRouter(auth));

  app.use("/api/operators/:operatorId/staff", createOperatorStaffRouter(auth));

  app.use("/api/operators/:operatorId/buses", createOperatorBusRouter(auth));

  app.use("/api/operators/:operatorId/routes", createOperatorRouteRouter(auth));

  app.use("/api/operators/:operatorId/schedule-templates", createOperatorScheduleRouter(auth));

  app.use("/api/operators/:operatorId/trips", createOperatorTripRouter(auth));

  app.use("/api", createLocationRouter(auth));

  app.use("/api/invitations", createInvitationRouter(auth));

  // 5. Centralized error handler (must be last).
  app.use(errorHandler);

  return app;
}
