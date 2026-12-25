import "dotenv/config";

import { drizzle } from "drizzle-orm/postgres";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL environment variable is not set");
}

const sslSetting = process.env.DATABASE_SSL?.trim().toLowerCase();

function createDb() {
  return drizzle({
    connection: {
      url: connectionString,
      // Local Docker Postgres does not use TLS. Set DATABASE_SSL=true when
      // connecting to a remote database that requires it (or include
      // ?sslmode=require in DATABASE_URL).
      ...(sslSetting === "true" || sslSetting === "require"
        ? { ssl: "require" as const }
        : {}),
      ...(sslSetting === "false" || sslSetting === "disable"
        ? { ssl: "disable" as const }
        : {}),
    },
  });
}

type Database = ReturnType<typeof createDb>;

const globalForDb = globalThis as unknown as {
  traceLensDb?: Database;
};

export const db: Database = globalForDb.traceLensDb ?? createDb();

if (process.env.NODE_ENV !== "production") {
  globalForDb.traceLensDb = db;
}

export type DbClient = Database;
export default db;
