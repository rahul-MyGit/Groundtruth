import { documentDetail } from "@lomi/contracts";
import { formatMoney } from "@lomi/core";
import { notFound } from "next/navigation";
import { connection } from "next/server";

export default async function DetailPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const { id } = await params;
  const origin = process.env.API_URL ?? "http://127.0.0.1:3000";
  const response = await fetch(new URL(`/api/documents/${encodeURIComponent(id)}`, origin), { cache: "no-store" });
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error("Could not load document.");
  const doc = documentDetail.parse(await response.json());
  return (
    <main>
      <h1>{doc.title}</h1>
      <p>Version {doc.currentVersion} · {doc.status} {doc.error?.message}</p>
      {doc.values.map(f => <section key={f.field}>
        <h2>{f.field.replaceAll("_", " ")}</h2>
        <p>{f.type === "money" && f.value ? formatMoney(f.value) : (f.value ?? f.gap?.reason)}</p>
        {f.quote && <blockquote>{f.quote}</blockquote>}
      </section>)}
      {doc.calls.map(call => <details key={call.runId + call.attempt}>
        <summary>Extraction call · attempt {call.attempt} · {call.outcome}</summary>
        <pre>{JSON.stringify(call, null, 2)}</pre>
      </details>)}
    </main>
  );
}
