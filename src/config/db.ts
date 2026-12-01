import { MongoClient, type Db } from "mongodb";

let client: MongoClient | null = null;
let database: Db | null = null;

export async function connectToDatabase(): Promise<Db> {
  if (client && database) {
    return database;
  }

  const uri = process.env.MONGODB_URI;
  const dbName = process.env.DB_NAME;

  if (!uri) {
    throw new Error("MONGODB_URI is not defined in the environment variables.");
  }

  if (!dbName) {
    throw new Error("DB_NAME is not defined in the environment variables.");
  }

  const newClient = new MongoClient(uri);

  try {
    await newClient.connect();
    const newDatabase = newClient.db(dbName);
    await newDatabase.command({ ping: 1 });

    client = newClient;
    database = newDatabase;

    return newDatabase;
  } catch (error) {
    await newClient.close();
    throw error;
  }
}

export function getClient(): MongoClient {
  if (!client) {
    throw new Error("MongoDB client is not connected. Call connectToDatabase() first.");
  }

  return client;
}

export function getDatabase(): Db {
  if (!database) {
    throw new Error("MongoDB database is not connected. Call connectToDatabase() first.");
  }

  return database;
}

export async function disconnectFromDatabase(): Promise<void> {
  if (client) {
    await client.close();
    client = null;
    database = null;
  }
}
