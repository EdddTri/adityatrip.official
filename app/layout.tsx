import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Saturday, Sorted — a day that feels like you",
  description: "Plan a thoughtful Saturday around your city, budget, mood, and interests. Real places, clear estimates, and room to slow down.",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
