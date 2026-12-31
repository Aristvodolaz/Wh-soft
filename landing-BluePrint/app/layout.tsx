import type { Metadata, Viewport } from "next";
import "@fontsource/exo-2/cyrillic-600.css";
import "@fontsource/exo-2/cyrillic-700.css";
import "@fontsource/exo-2/latin-600.css";
import "@fontsource/exo-2/latin-700.css";
import "@fontsource/manrope/cyrillic-400.css";
import "@fontsource/manrope/cyrillic-600.css";
import "@fontsource/manrope/latin-400.css";
import "@fontsource/manrope/latin-600.css";
import "./globals.css";
import { CONTACT_EMAIL, CONTACT_PHONE, PAGE_DESCRIPTION, PAGE_TITLE, siteOrigin } from "../lib/site";
const origin = siteOrigin();

export const metadata: Metadata = {
  metadataBase: new URL(origin),
  title: PAGE_TITLE,
  description: PAGE_DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    url: "/",
    siteName: "Инвентум",
    locale: "ru_RU",
    type: "website",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "Инвентум: учёт склада по адресу ячейки" }],
  },
  twitter: {
    card: "summary_large_image",
    title: PAGE_TITLE,
    description: PAGE_DESCRIPTION,
    images: ["/og.png"],
  },
  icons: { icon: "/mark.svg" },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
};

export const viewport: Viewport = {
  themeColor: "#f4efe6",
};

// Prices, reviews, and ratings are omitted: the page does not publish them.
function structuredData(site: string) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": `${site}/#organization`,
        name: "Инвентум",
        url: site,
        email: CONTACT_EMAIL,
        telephone: CONTACT_PHONE,
        description: PAGE_DESCRIPTION,
        logo: `${site}/mark.svg`,
      },
      {
        "@type": "WebSite",
        "@id": `${site}/#website`,
        url: site,
        name: "Инвентум",
        inLanguage: "ru",
        publisher: { "@id": `${site}/#organization` },
      },
      {
        "@type": "WebPage",
        "@id": `${site}/#webpage`,
        url: site,
        name: PAGE_TITLE,
        description: PAGE_DESCRIPTION,
        inLanguage: "ru",
        isPartOf: { "@id": `${site}/#website` },
        about: { "@id": `${site}/#organization` },
      },
      {
        "@type": "SoftwareApplication",
        name: "Инвентум",
        url: site,
        description: PAGE_DESCRIPTION,
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web",
        inLanguage: "ru",
        publisher: { "@id": `${site}/#organization` },
      },
    ],
  };
}

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const jsonLd = JSON.stringify(structuredData(origin)).replace(/</g, "\\u003c");
  return (
    <html lang="ru">
      <body>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
        {children}
      </body>
    </html>
  );
}
