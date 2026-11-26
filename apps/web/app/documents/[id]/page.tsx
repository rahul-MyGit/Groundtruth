import { documentDetail, versionQuery } from "@lomi/contracts";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { DocumentDetail } from "../../../components/document-detail";
import { ApiError, documentPath, readApi } from "../../../lib/api";

export default async function DetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
}) {
  await connection();
  const { id } = await params;
  const query = versionQuery.safeParse({ version: (await searchParams).version });
  if (!query.success) notFound();
  const { version } = query.data;
  const origin = process.env.API_URL ?? "http://127.0.0.1:3000";
  const path = documentPath(id, version);
  try {
    const initial = await readApi(new URL(`/api${path}`, origin), documentDetail);
    return <DocumentDetail key={path} initial={initial} requestedVersion={version} />;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) notFound();
    throw error;
  }
}
