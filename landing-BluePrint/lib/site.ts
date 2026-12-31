// Copy and origin shared by the page heading, metadata, and JSON-LD.
export const H1 = "Приёмка, хранение, отбор и отгрузка по адресу ячейки";
export const PAGE_TITLE = `${H1} | Инвентум`;
export const PAGE_DESCRIPTION =
  "Инвентум записывает приёмку, хранение, отбор и отгрузку по адресу ячейки. В строке движения есть номенклатура, количество и место.";

export const CONTACT_EMAIL = "kap.moral22@gmail.com";
export const CONTACT_PHONE = "+7 920 832-52-54";
export const CONTACT_PHONE_TEL = "+79208325254";

// Missing or non-http(s) NEXT_PUBLIC_SITE_URL falls back to this origin.
const FALLBACK_SITE_URL = "http://localhost:3000";

export function siteOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (!raw) return FALLBACK_SITE_URL;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return FALLBACK_SITE_URL;
    return url.origin;
  } catch {
    return FALLBACK_SITE_URL;
  }
}
