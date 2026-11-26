import { documentList } from "@lomi/contracts";

export default async function DocumentsPage() {
  const response = await fetch("http://127.0.0.1:3000/api/documents", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load documents.");
  const { items } = documentList.parse(await response.json());

  return (
    <main>
      <h1>Documents</h1>
      {items.length === 0 ? (
        <p>No documents yet.</p>
      ) : (
        <ul>
          {items.map((doc) => <li key={doc.documentId}>{doc.title}</li>)}
        </ul>
      )}
    </main>
  );
}
