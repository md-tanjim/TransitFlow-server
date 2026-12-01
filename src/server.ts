import "dotenv/config";

import { createApp } from "./app.js";
import { createAuth } from "./config/auth.js";
import { connectToDatabase } from "./config/db.js";

const port = Number(process.env.PORT) || 5000;

async function startServer(): Promise<void> {
  try {
    // 1. Connect to MongoDB before anything that depends on it.
    const database = await connectToDatabase();
    console.log(`Connected to MongoDB database: ${database.databaseName}`);

    // 2. Initialize Better Auth using the already-connected database/client.
    const auth = createAuth();

    // 3. Build the Express app with that auth instance.
    const app = createApp(auth);

    // 4. Start listening.
    app.listen(port, () => {
      console.log(`TransitFlow API is listening on port ${port}`);
    });
  } catch (error) {
    console.error("Failed to start the TransitFlow API:", error);
    process.exit(1);
  }
}

void startServer();
