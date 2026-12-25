/**
 * A GS1 code (AI 01) carries a GTIN-14: an EAN-13 is written there with a leading zero. Both forms are the
 * same number, so a card saved with either is found by either. The scanned form comes first.
 */
export function barcodeForms(code: string): string[] {
  if (/^0\d{13}$/.test(code)) return [code, code.slice(1)];
  if (/^\d{13}$/.test(code)) return [code, `0${code}`];
  return [code];
}
