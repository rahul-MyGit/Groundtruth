import Link from "next/link";

export default function NotFound() {
  return (
    <main>
      <h1>Not found</h1>
      <p>That document or version does not exist.</p>
      <p>
        <Link href="/">Back to documents</Link>
      </p>
    </main>
  );
}
