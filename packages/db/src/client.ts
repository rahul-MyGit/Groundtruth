import { drizzle } from "drizzle-orm/node-postgres";
import { databaseUrl } from "./config.js";

export const db = drizzle(databaseUrl);

export type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
