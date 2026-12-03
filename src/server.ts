import "dotenv/config";

import { createApp } from "./app.js";
import { createAuth } from "./config/auth.js";
import { connectToDatabase } from "./config/db.js";
import { getEnv } from "./config/env.js";
import { initializeIndexes } from "./config/indexes.js";

async function startServer(): Promise<void> {
  try {
    // 1. Validate environment configuration before anything else. Fails fast
    //    with a safe, value-free diagnostic if configuration is invalid.
    const env = getEnv();

    // 2. Connect to MongoDB before anything that depends on it.
    const database = await connectToDatabase();
    console.log(`Connected to MongoDB database: ${database.databaseName}`);

    // 3. Ensure indexes exist before accepting traffic.
    await initializeIndexes();
    console.log("Database indexes initialized.");

    // 4. Initialize Better Auth using the already-connected database/client.
    const auth = createAuth();

    // 5. Build the Express app with that auth instance.
    const app = createApp(auth);

    // 6. Start listening.
    app.listen(env.PORT, () => {
      console.log(`TransitFlow API is listening on port ${env.PORT}`);
    });
  } catch (error) {
    // Log only the message: env/DB errors must not leak values or credentials.
    console.error(
      "Failed to start the TransitFlow API:",
      error instanceof Error ? error.message : "Unknown error",
    );
    process.exit(1);
  }
}

void startServer();
