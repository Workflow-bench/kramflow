import type { Metadata, Viewport } from "next";
import { SITE_ORIGIN } from "@/lib/site-origin";
import { Inter, IBM_Plex_Mono, Archivo, Noto_Sans_Gujarati } from "next/font/google";
import { ToastProvider } from "@/components/ui/toast";
import { MotionPreferences } from "@/components/motion-preferences";
import { HistoryGate } from "@/components/history-gate";
import { DiscardNotice } from "@/components/auth/discard-notice";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

// Scoped to measurement — start times, durations, countdowns, sort indices.
// See the .tnum rule in globals.css for why titles stay on Inter. IBM Plex
// Mono over the more common JetBrains Mono — a face with more mechanical,
// less "developer-tool" character (Phase 3 design system).
const plexMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

// The Brand/Marketing display voice. DESIGN.md v4 recorded this as an open
// decision ("the component markup carries comments referencing Geist, but
// no Geist font is loaded anywhere — wiring an actual display face for the
// brand system is an open decision, not yet made") and the landing page
// had been setting 56px headlines in Inter, the product's UI face, ever
// since. Archivo closes it: a grotesque drawn for high-performance
// editorial display use, which is the actual register here (live
// production + editorial), where Inter is a UI face doing an impression of
// one and Geist would read as borrowed from another company's identity.
// Scoped to `.font-display` — the Operational Product and the Stage
// surfaces are untouched and still set in Inter.
const archivo = Archivo({
  variable: "--font-archivo",
  subsets: ["latin"],
  weight: ["500", "600", "700"],
});

// The wordmark's Gujarati half (components/site/wordmark.tsx). Only loaded
// for the handful of glyphs the mark actually sets - weight 700 to match
// Archivo's heaviest loaded cut, not the full UI-text weight range.
const notoSansGujarati = Noto_Sans_Gujarati({
  variable: "--font-gujarati",
  subsets: ["gujarati"],
  weight: ["700"],
});

const TITLE = "KramFlow";
const DESCRIPTION =
  "KramFlow is a live-event operating system for coordinating stage managers, AV operators, and performers across TV displays and mobile control.";

// metadataBase/canonical: www.kramflow.me is live. og:image and
// twitter:image come from app/opengraph-image.tsx (1200x630, typographic,
// set in the product's own graphite and live green); the favicon set is
// app/icon.svg, app/favicon.ico and app/apple-icon.png.
export const viewport: Viewport = {
  themeColor: "#0c0b09",
  colorScheme: "dark",
};

export const metadata: Metadata = {
  metadataBase: new URL(SITE_ORIGIN),
  title: {
    default: TITLE,
    template: "%s · KramFlow",
  },
  description: DESCRIPTION,
  applicationName: TITLE,
  keywords: ["run of show", "cue sheet", "stage manager", "live event", "confidence monitor", "event production"],
  // No root canonical: a root canonical would be inherited by every private route.
  // The homepage sets its own canonical in app/page.tsx (B006-F2 policy).
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    siteName: TITLE,
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${plexMono.variable} ${archivo.variable} ${notoSansGujarati.variable} dark h-full antialiased`}
      // The homepage's inline boot script (components/site/arrival-boot-script.tsx)
      // adds `arrival-boot` to this element before React hydrates, on purpose — it
      // has to run before first paint to cover the hero before the browser ever
      // paints it (see that file's comment). React's hydration diff then sees a
      // className that doesn't match what it rendered server-side on this one
      // element and warns; the mismatch is expected and harmless (a decorative class,
      // not content), so it's suppressed here rather than fixed by not doing the
      // thing the script exists to do. Scoped to this element only — it does not
      // suppress mismatches anywhere else in the tree.
      suppressHydrationWarning
    >
      {/* overflow-x-hidden: tooltips (components/ui/tooltip.tsx) stay mounted
          at opacity-0 rather than unmounted, centered on their trigger via
          left-1/2 -translate-x-1/2 with whitespace-nowrap — one anchored
          near a viewport edge inflates document scrollWidth even while
          fully invisible. This only clips the outer page; elements with
          their own overflow-x-auto (e.g. the session switcher) still scroll. */}
      {/* `overflow-x-clip`, not `-hidden`. Same reasoning app/globals.css
          already applies to <html> and states at length there: `hidden`
          makes this element a scroll container, which silently disables
          `position: sticky` for every descendant, while `clip` contains
          the same overflow without establishing one. <html> was fixed for
          this; <body> kept `hidden` and so kept the bug — caught when the
          landing page's pinned surface index refused to stick and measured
          as sitting at its containing block's top rather than clamping to
          the scrollport. */}
      <body className="min-h-full flex flex-col overflow-x-clip bg-background text-primary">
        <HistoryGate />
        <MotionPreferences>
          <ToastProvider><DiscardNotice />{children}</ToastProvider>
        </MotionPreferences>
      </body>
    </html>
  );
}
