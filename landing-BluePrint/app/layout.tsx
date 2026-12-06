import type { Metadata } from "next";
import "@fontsource/exo-2/cyrillic-400.css";
import "@fontsource/exo-2/cyrillic-600.css";
import "@fontsource/exo-2/cyrillic-700.css";
import "@fontsource/exo-2/cyrillic-800.css";
import "@fontsource/exo-2/latin-400.css";
import "@fontsource/exo-2/latin-600.css";
import "@fontsource/exo-2/latin-700.css";
import "@fontsource/exo-2/latin-800.css";
import "@fontsource/manrope/cyrillic-400.css";
import "@fontsource/manrope/cyrillic-500.css";
import "@fontsource/manrope/cyrillic-600.css";
import "@fontsource/manrope/cyrillic-700.css";
import "@fontsource/manrope/latin-400.css";
import "@fontsource/manrope/latin-500.css";
import "@fontsource/manrope/latin-600.css";
import "@fontsource/manrope/latin-700.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Склад-Софт — Облачная система управления складом",
  description:
    "Запустите склад за 1 день. Облачная система Склад-Софт для e-commerce, маркетплейсов и 3PL компаний. Управление запасами, сборка заказов, мобильное сканирование, аналитика в реальном времени.",
  keywords:
    "Склад-Софт, система управления складом, складской учёт, управление запасами, 3PL логистика, e-commerce склад, маркетплейс WMS, облачная WMS, Wildberries, Ozon",
  openGraph: {
    title: "Склад-Софт — Облачная система управления складом",
    description:
      "Запустите склад за 1 день. Облачная система Склад-Софт для e-commerce и маркетплейс-селлеров. Бесплатно 14 дней.",
    type: "website",
    locale: "ru_RU",
  },
  icons: {
    icon: "/boxes.svg",
    shortcut: "/boxes.svg",
    apple: "/boxes.svg",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ru" className="scroll-smooth">
      <body className="font-body bg-[#060b18] text-white antialiased">
        {children}
      </body>
    </html>
  );
}
