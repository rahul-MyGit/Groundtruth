import type { ReactNode } from "react";
import Link from "next/link";
import "./globals.css";

export const metadata = { title: "Documents · Lomi" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="app-bar">
          <Link href="/" className="app-brand">
            Lomi
          </Link>
          <span className="muted">PDF review</span>
        </header>
        {children}
      </body>
    </html>
  );
}
