import { defineConfig } from "drizzle-kit";
import { databaseUrl } from "./src/config.js";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
  dbCredentials: { url: databaseUrl },
});
