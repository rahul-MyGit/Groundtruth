import { documentList } from "@lomi/contracts";
import { connection } from "next/server";
import { DocumentList } from "../components/document-list";
import { readApi } from "../lib/api";

export default async function DocumentsPage() {
  await connection();
  const origin = process.env.API_URL ?? "http://127.0.0.1:3000";
  const initial = await readApi(new URL("/api/documents", origin), documentList);
  return <DocumentList initial={initial} />;
}
