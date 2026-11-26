import { asc, desc } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { databaseUrl } from "./config.js";
import { documents } from "./schema.js";

const db = drizzle(databaseUrl);

export function listDocuments() {
  return db.select({
    documentId: documents.id,
    type: documents.type,
    title: documents.title,
  }).from(documents).orderBy(desc(documents.createdAt), asc(documents.id));
}
