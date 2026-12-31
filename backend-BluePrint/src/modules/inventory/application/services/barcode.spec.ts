import { barcodeForms } from './barcode';

describe('barcodeForms', () => {
  it('treats a GTIN-14 with a leading zero and its EAN-13 as one code, and nothing else', () => {
    expect(barcodeForms('04601234567890')).toEqual(['04601234567890', '4601234567890']);
    expect(barcodeForms('4601234567890')).toEqual(['4601234567890', '04601234567890']);
    expect(barcodeForms('14601234567897')).toEqual(['14601234567897']); // a case of goods, another GTIN
    expect(barcodeForms('SKU-1')).toEqual(['SKU-1']);
  });
});
