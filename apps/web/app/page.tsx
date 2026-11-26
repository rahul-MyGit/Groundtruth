import { documentList } from "@lomi/contracts";
import { connection } from "next/server";
import { DocumentList } from "../components/document-list";
import { readApi } from "../lib/api";

export default async function DocumentsPage() {
  await connection();
  const origin = process.env.API_ORIGIN ?? "http://127.0.0.1:3001";
  const initial = await readApi(new URL("/documents", origin), documentList);
  return <DocumentList initial={initial} />;
}
