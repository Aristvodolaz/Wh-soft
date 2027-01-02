interface Line {
  product?: { sku: string; barcode?: string | null } | null
  requestedQuantity: number
  pickedQuantity?: number
}

/** The order line of a scanned code. A product on two lines goes to the one still open. */
export function lineByCode<T extends Line>(lines: T[], code: string): T | undefined {
  // A GS1 code carries an EAN-13 with a leading zero.
  const ean = /^0\d{13}$/.test(code) ? code.slice(1) : code
  const exact = lines.filter(({ product }) => product && [product.sku, product.barcode].some((v) => v === code || v === ean))
  // Old versions saved articles with spaces around them; the server checks that only one product has this article.
  const matching = exact.length ? exact : lines.filter((line) => line.product?.sku.trim() === code)
  return matching.find((line) => (line.pickedQuantity ?? 0) < line.requestedQuantity) ?? matching[0]
}
