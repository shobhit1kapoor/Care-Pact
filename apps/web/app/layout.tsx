import type { Metadata, Viewport } from "next";
import { Instrument_Serif, Inter, Lora } from "next/font/google";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-sans" });
const lora = Lora({ subsets: ["latin"], variable: "--font-serif" });
const instrumentSerif = Instrument_Serif({ subsets: ["latin"], variable: "--font-landing-serif", weight: "400", style: ["normal", "italic"] });
export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: { default: "CarePilot", template: "%s · CarePilot" },
  description: "A calm, patient-scoped care workspace for families and professional caregivers.",
  applicationName: "CarePilot",
  manifest: "/manifest.webmanifest",
  openGraph: { title: "CarePilot", description: "Care is a lot to hold. Let's hold it together.", type: "website", images: [{ url: "/og-blue-red.png", width: 1734, height: 907, alt: "CarePilot — calm coordination for everyday care" }] },
  twitter: { card: "summary_large_image", title: "CarePilot", description: "Care is a lot to hold. Let's hold it together.", images: ["/og-blue-red.png"] }
};
export const viewport: Viewport = { themeColor: "#174e7a", colorScheme: "light" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body className={`${inter.variable} ${lora.variable} ${instrumentSerif.variable}`}>{children}</body></html>;
}
