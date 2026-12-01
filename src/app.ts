import cors from "cors";
import express from "express";
import { toNodeHandler } from "better-auth/node";

import type { Auth } from "./config/auth.js";

export function createApp(auth: Auth) {
  const app = express();

  const frontendUrl = process.env.FRONTEND_URL;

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

  // 4. Existing health check.
  app.get("/api/health", (_req, res) => {
    res.status(200).json({
      success: true,
      message: "TransitFlow API is running.",
      timestamp: new Date().toISOString(),
    });
  });

  return app;
}
