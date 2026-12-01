import type { Metadata } from "next";
import { Reddit_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";
import { ClerkProvider } from "@clerk/nextjs";
import { ThemeProvider } from "@/components/ThemeProvider";

const reddit = Reddit_Sans({
  variable: "--font-reddit",
  subsets: ["latin"],
});

const jetbrains = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "CodeBeacon | Pull request reviews for GitHub",
  description:
    "A GitHub App that reviews each changed file and posts the finding on that line. It posts a comment, never an approval.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <ClerkProvider>
      <html
        lang="en"
        className={`${reddit.variable} ${jetbrains.variable} h-full antialiased`}
        suppressHydrationWarning
      >
        <body className="min-h-full font-sans">
          <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} disableTransitionOnChange>
            {children}
          </ThemeProvider>
        </body>
      </html>
    </ClerkProvider>
  );
}
