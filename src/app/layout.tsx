import type { Metadata, Viewport } from "next";
import { Barlow, Barlow_Condensed, Geist_Mono } from "next/font/google";
import { ThemeProvider } from "next-themes";
import { Suspense } from "react";
import { ClerkAppProvider } from "@/components/providers/clerk-app-provider";
import { IdentifyUser } from "@/components/providers/identify-user";
import { MotionProvider } from "@/components/providers/motion-provider";
import { PwaServiceWorker } from "@/components/providers/pwa-service-worker";
import { SessionTaskGuard } from "@/components/providers/session-task-guard";
import { ToastProvider } from "@/components/providers/toast-provider";
import "./globals.css";

// `preload` applies to a whole next/font call, so each family is split: only the
// weights that every first screen shows compete with the CSS on a slow link.
// The calls of one family share its name, so the browser sees a single family.
const barlow = Barlow({
  variable: "--font-barlow",
  subsets: ["latin"],
  weight: ["400"],
});

const barlowEmphasis = Barlow({
  variable: "--font-barlow-emphasis",
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  preload: false,
});

const barlowCondensed = Barlow_Condensed({
  variable: "--font-barlow-condensed",
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  preload: false,
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  preload: false,
});

// Viewport configuration for mobile optimization
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f5eb" },
    { media: "(prefers-color-scheme: dark)", color: "#151512" },
  ],
};

export const metadata: Metadata = {
  applicationName: "Anthon",
  title: "Anthon - AI Mental Coach",
  description: "Il tuo mental coach personale basato sull'IA.",
  icons: {
    apple: "/apple-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Anthon",
  },
  formatDetection: {
    telephone: false,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="it"
      className={`${barlow.variable} ${barlowEmphasis.variable} ${barlowCondensed.variable} ${geistMono.variable}`}
      suppressHydrationWarning
    >
      <body className={`${barlow.className} antialiased`}>
        <PwaServiceWorker />
        <ClerkAppProvider>
          <ThemeProvider
            attribute="class"
            defaultTheme="dark"
            enableSystem
            disableTransitionOnChange
          >
            <IdentifyUser />
            <Suspense fallback={null}>
              <SessionTaskGuard />
            </Suspense>
            <MotionProvider>{children}</MotionProvider>
            <ToastProvider />
          </ThemeProvider>
        </ClerkAppProvider>
      </body>
    </html>
  );
}
