"use client";

export default function Error({ error, reset }: { error: Error; reset: () => void }) {
  return (
    <main>
      <h1>Could not load this page</h1>
      <p role="alert">{error.message || "The document service is unavailable."}</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </main>
  );
}
