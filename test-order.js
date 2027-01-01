const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const vm = require('vm');

function loadTsModule(relPath) {
  const fullPath = path.join(__dirname, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require: (id) => {
      if (id.startsWith('.')) {
        const resolved = path.join(path.dirname(relPath), `${id}.ts`);
        if (fs.existsSync(path.join(__dirname, resolved))) {
          return loadTsModule(resolved);
        }
      }
      return require(id);
    },
    __dirname: path.dirname(fullPath),
    __filename: fullPath,
    process,
    console,
    Buffer,
    URL,
    URLSearchParams,
  };
  vm.runInNewContext(transpiled, sandbox, { filename: fullPath });
  return mod.exports;
}

const parser = loadTsModule('app/lib/orders-parser.ts');

// 1. Spreadsheet URL -> CSV Export URL
const csvUrl = parser.sheetUrlToCsvUrl(parser.DEFAULT_SHEET_URL);
assert.strictEqual(
  csvUrl,
  'https://docs.google.com/spreadsheets/d/1K3njknnM2DsbkVMz3Ca-sXeBiJP6AvUbAmEwg2Gjs7Q/export?format=csv&gid=937269781'
);

// 2. Phone normalization (handles unicode hyphen & directional formatting chars)
assert.strictEqual(parser.normalizePhone('085285845071'), '6285285845071');
assert.strictEqual(parser.normalizePhone('0823\u20111235\u20115684\u202C'), '6282312355684');
assert.strictEqual(parser.normalizePhone('+62 812-2589-3368'), '6281225893368');
assert.strictEqual(parser.normalizePhone('8123456789'), '628123456789');

// 3. Multi-item splitting cases from actual sheet (default flat fee 15000)
const itemsDefaultFee = parser.splitOrderItems(
  '1. miley heels 39\n2. \u2060sasha heels 37\n3. \u2060kiza mules black 38'
);
assert.strictEqual(itemsDefaultFee.length, 3);
assert.strictEqual(itemsDefaultFee[0].fee, 15000);
assert.strictEqual(itemsDefaultFee[2].fee, 15000);

const itemsMultiLine = parser.splitOrderItems(
  '1. miley heels 39\n2. \u2060sasha heels 37\n3. \u2060kiza mules black 38',
  15000
);
assert.strictEqual(itemsMultiLine.length, 3);
assert.strictEqual(itemsMultiLine[1].name, 'sasha heels 37');
assert.strictEqual(itemsMultiLine[1].fee, 15000);

const itemsInlineNum = parser.splitOrderItems(
  '1. Kiva mules - black - 40, 2. Sasha heels - black - 40, 3. Latvia mules - black - 40'
);
assert.strictEqual(itemsInlineNum.length, 3);
assert.strictEqual(itemsInlineNum[0].name, 'Kiva mules - black - 40');

const itemsCommaMulti = parser.splitOrderItems(
  'Haura sandals- 38, Haura Sandals-38, Delia Sandals-37, Delia Sandals-36'
);
assert.strictEqual(itemsCommaMulti.length, 4);

const itemsCommaSingle = parser.splitOrderItems('Zalina sandal, hitam/cream, 41/42');
assert.strictEqual(itemsCommaSingle.length, 1);

const itemsDan = parser.splitOrderItems('avia flatshoes - balck- 38 dan Haura sandal- 39');
assert.strictEqual(itemsDan.length, 2);

const itemsAtau = parser.splitOrderItems(
  'Kenzie mules - Cream/camel - 37\nAtau\nFlorance sandals - cream - 37'
);
assert.strictEqual(itemsAtau.length, 2);
assert.ok(itemsAtau[1].name.startsWith('(Atau)'));

// 4. CSV parser with embedded newlines in quotes
const sampleCsv =
  'Cap waktu,Nama Lengkap,No Telpon,"List Orderan\nCth : Avril",BUKTI DP\n' +
  '11/12/2026 12:59:04,Fema,085285845071,"1. miley heels 39\n2. sasha heels 37",https://drive.google.com/open?id=abc\n';
const rows = parser.parseCsv(sampleCsv);
assert.strictEqual(rows.length, 2);
assert.strictEqual(rows[1][1], 'Fema');
assert.ok(rows[1][3].includes('2. sasha heels 37'));

const cols = parser.detectSheetColumns(rows[0]);
assert.strictEqual(cols.timestamp, 0);
assert.strictEqual(cols.name, 1);
assert.strictEqual(cols.phone, 2);
assert.strictEqual(cols.order, 3);
assert.strictEqual(cols.dpProof, 4);

// 5. Totals & WA message formatting (including kosong item + DP)
const mockOrder = {
  id: 'ord-1',
  sourceKey: 'key-1',
  timestamp: '11/12/2026 12:59:04',
  customerName: 'Fema',
  phoneRaw: '085285845071',
  phoneNormalized: '6285285845071',
  rawOrderText: '1. miley heels 39\n2. sasha heels 37',
  items: [
    { id: '1', rawText: 'miley heels 39', name: 'miley heels 39', qty: 1, unitPrice: 150000, fee: 15000, status: 'dapat' },
    { id: '2', rawText: 'sasha heels 37', name: 'sasha heels 37', qty: 1, unitPrice: 120000, fee: 15000, status: 'dapat' },
    { id: '3', rawText: 'kiza black 38', name: 'kiza black 38', qty: 1, unitPrice: 100000, fee: 15000, status: 'kosong' },
  ],
  dpProofUrl: 'https://drive.google.com/open?id=abc',
  dpAmount: 15000,
  shippingFee: 0,
  notes: '',
  waStatus: 'belum',
  syncedAt: new Date().toISOString(),
};

const totals = parser.computeOrderTotals(mockOrder);
assert.strictEqual(totals.subtotalBarang, 270000);
assert.strictEqual(totals.totalFee, 30000); // 2 items found * 15000
assert.strictEqual(totals.subtotalBarangDanFee, 300000);
assert.strictEqual(totals.sisaTagihan, 285000);

const waMsg = parser.formatWaInvoiceMessage(mockOrder, parser.DEFAULT_ORDER_SETTINGS);
assert.ok(waMsg.includes('Halo Kak *Fema*'));
assert.ok(waMsg.includes('KOSONG / HABIS'));
assert.ok(waMsg.includes('Rp 165.000'));
assert.ok(waMsg.includes('SISA BAYAR (Diluar Ongkir) : Rp 285.000'));

const refMsgSimple = parser.formatRefundMessage('Ezakasep', 0);
assert.ok(refMsgSimple.includes('Halo Kak *Ezakasep*'));
assert.ok(refMsgSimple.includes('sudah kami transfer kembali'));
assert.ok(!refMsgSimple.includes('Nominal Refund'));

const refMsgAmt = parser.formatRefundMessage('Ezakasep', 15000);
assert.ok(refMsgAmt.includes('Nominal Refund : *Rp 15.000*'));

// 6. Format Rupiah edge cases
assert.strictEqual(parser.formatRupiah(0), 'Rp 0');
assert.strictEqual(parser.formatRupiah(15000), 'Rp 15.000');
assert.strictEqual(parser.formatRupiah(-15000), '-Rp 15.000');

// 7. Marketplace helpers (cart summary + flat fee, discount %, slugify)
const market = loadTsModule('app/lib/market-types.ts');
const cartSummary = market.calcCartSummary(
  [
    { id: 1, customer_id: 'c1', product_id: 1, variant: 'Black', size: '38', note: '', qty: 2, product: { sale_price: 52000 } },
    { id: 2, customer_id: 'c1', product_id: 2, variant: 'Ivory', size: 'All Size', note: '', qty: 1, product: { sale_price: 89000 } },
  ],
  15000
);
assert.strictEqual(cartSummary.totalQty, 3);
assert.strictEqual(cartSummary.subtotalGoods, 193000);
assert.strictEqual(cartSummary.totalFee, 45000);
assert.strictEqual(cartSummary.estimatedTotal, 238000);

assert.strictEqual(market.discountPercent(200000, 50000), 75);
assert.strictEqual(market.discountPercent(50000, 50000), 0);
assert.strictEqual(market.discountPercent(0, 50000), 0);
assert.strictEqual(market.slugifyText('  Avril Heels (Cream/Black)! '), 'avril-heels-cream-black');
assert.strictEqual(market.CHECKOUT_ENABLED, false);
assert.strictEqual(market.ORDER_FORM_URL, 'https://forms.gle/qQg6a5qecYZC5myE9');

const cartListText = market.buildCartListText([
  {
    id: 1,
    customer_id: 'c1',
    product_id: 1,
    variant: 'Camel',
    size: '42',
    note: '',
    qty: 1,
    product: { name: 'Avril', sale_price: 22000 },
  },
  {
    id: 2,
    customer_id: 'c1',
    product_id: 2,
    variant: 'Cream',
    size: '36',
    note: 'Cadangan Hitam',
    qty: 2,
    product: { name: 'Adiva Sandal', sale_price: 52000 },
  },
]);
assert.strictEqual(
  cartListText,
  'Avril - Camel - 42\nAdiva Sandal - Cream - 36\nAdiva Sandal - Cream - 36'
);

// 7b. Excel color->size stock map parser & booking WA message formatter
const stockMap = market.parseStockReadyMap(
  'Stok ready: Cream (36, 41, 42) | Hitam (42). Melstore Shoes Series.'
);
assert.deepStrictEqual(Array.from(stockMap.get('cream') || []), ['36', '41', '42']);
assert.deepStrictEqual(Array.from(stockMap.get('hitam') || []), ['42']);

const mixedWa = market.buildBookingWaMessage({
  bookingCode: 'JBN-TEST-01',
  customerName: 'Nadia',
  shippingFee: 10000,
  adminNote: 'Bisa kirim hari ini',
  items: [
    {
      product_name: 'Adiva Sandal',
      variant: 'Cream',
      size: '36',
      qty_requested: 1,
      qty_confirmed: 1,
      unit_price: 52000,
      fee_per_item: 15000,
      availability: 'available',
    },
    {
      product_name: 'Avril Heels',
      variant: 'Camel',
      size: '42',
      qty_requested: 1,
      qty_confirmed: 0,
      unit_price: 22000,
      fee_per_item: 15000,
      availability: 'empty',
    },
  ],
});
assert.ok(mixedWa.includes('BARANG YANG ADA (TERSEDIA)'));
assert.ok(mixedWa.includes('Adiva Sandal (Cream / Size 36)'));
assert.ok(mixedWa.includes('BARANG YANG KOSONG / TIDAK ADA'));
assert.ok(mixedWa.includes('Avril Heels (Camel / Size 42)'));
assert.ok(mixedWa.includes('Rp 77.000')); // 52000 + 15000 + 10000

// 8. Melstore 67-product seed integrity & local asset files
const seed = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'app/lib/melstore-seed.json'), 'utf8')
);
assert.strictEqual(seed.length, 67);
assert.strictEqual(seed.filter((p) => p.category === 'Shoes Series').length, 51);
assert.strictEqual(seed.filter((p) => p.category === 'Bag Series').length, 16);
const seenSlugs = new Set();
for (const item of seed) {
  assert.ok(item.slug && !seenSlugs.has(item.slug), `Duplicate/empty slug: ${item.slug}`);
  seenSlugs.add(item.slug);
  assert.ok(item.salePrice > 0, `Invalid salePrice for ${item.slug}`);
  assert.ok(item.originalPrice >= item.salePrice, `Original < sale for ${item.slug}`);
  assert.ok(Array.isArray(item.variants) && item.variants.length > 0);
  assert.ok(Array.isArray(item.sizes) && item.sizes.length > 0);
  const imgDiskPath = path.join(__dirname, 'public', item.imageUrl.replace(/^\//, ''));
  assert.ok(fs.existsSync(imgDiskPath), `Missing image asset: ${imgDiskPath}`);
}

// 9. Ongkir Excel/CSV batch parser & WA invoice formatter
const ongkir = loadTsModule('app/lib/ongkir-parser.ts');
assert.strictEqual(ongkir.parseRupiahAmount(15000), 15000);
assert.strictEqual(ongkir.parseRupiahAmount('Rp 24.500'), 24500);
assert.strictEqual(ongkir.parseRupiahAmount('Rp18.000,00'), 18000);
assert.strictEqual(ongkir.parseRupiahAmount('32,000'), 32000);
assert.strictEqual(ongkir.parseRupiahAmount(''), 0);

const colsOngkir = ongkir.detectOngkirColumns([
  'No WA',
  'Nama Pelanggan',
  'Total Tagihan Ongkir',
  'Ekspedisi',
]);
assert.strictEqual(colsOngkir.phone, 0);
assert.strictEqual(colsOngkir.name, 1);
assert.strictEqual(colsOngkir.amount, 2);
assert.strictEqual(colsOngkir.note, 3);

const parsedExcelRows = ongkir.parseOngkirTableRows([
  ['Nama', 'No WA', 'Total Tagihan Ongkir', 'Catatan'],
  ['Sari', '081234567890', 'Rp 15.000', 'JNE Reg 1kg'],
  ['Rina', 85678901234, 24000, 'J&T 2kg'],
  ['', '', ''],
]);
assert.strictEqual(parsedExcelRows.length, 2);
assert.strictEqual(parsedExcelRows[0].customerName, 'Sari');
assert.strictEqual(parsedExcelRows[0].phoneNormalized, '6281234567890');
assert.strictEqual(parsedExcelRows[0].amount, 15000);
assert.strictEqual(parsedExcelRows[0].note, 'JNE Reg 1kg');
assert.strictEqual(parsedExcelRows[1].phoneNormalized, '6285678901234');
assert.strictEqual(parsedExcelRows[1].amount, 24000);

const pastedRows = ongkir.parseOngkirPastedOrCsv(
  'Nama\tNo WA\tOngkir\nBudi\t081999888777\t19000\nAni\t+62 813-1111-2222\t27.000'
);
assert.strictEqual(pastedRows.length, 2);
assert.strictEqual(pastedRows[0].amount, 19000);
assert.strictEqual(pastedRows[1].phoneNormalized, '6281311112222');
assert.strictEqual(pastedRows[1].amount, 27000);

const ongkirMsg = ongkir.formatOngkirWaMessage({
  customerName: 'Sari',
  amount: 15000,
  note: 'JNE Reg 1kg',
  paymentInstructions: 'Scan QRIS lalu kirim bukti transfer.',
  bankAccounts: [{ bank: 'BCA', number: '1234567890', holder: 'Jastipbunn' }],
  hasQris: true,
});
assert.ok(ongkirMsg.includes('Halo Kak *Sari*'));
assert.ok(ongkirMsg.includes('ONGKIR'));
assert.ok(ongkirMsg.includes('Jastipbunn'));
assert.ok(ongkirMsg.includes('Rp 15.000'));
assert.ok(ongkirMsg.includes('QRIS Jastipbunn'));
assert.ok(ongkirMsg.includes('BCA • 1234567890 • a.n. Jastipbunn'));
assert.ok(ongkirMsg.includes('Petunjuk Pembayaran'));

// 10. Refund Google Sheet parser (exact headers + mixed phone + Rp. + Status Refund)
const refundSheet = loadTsModule('app/lib/refund-sheet.ts');
const sampleRefundCsv =
  'Cap waktu,Nama Lengkap,No Telpon Terdaftar,Bukti Transfer,Total Refund,"Refund ke ?\nisi format\n1. Bank - Norek - Atas nama",Status Refund\n' +
  '28/12/2026 17:37:38,Nadiah,088224894531 / DANA INI : 0895327942900,https://drive.google.com/open?id=abc,Rp. 15.000,,\n' +
  '29/12/2026 22:01:50,Farrasputri,085814263818,https://drive.google.com/open?id=xyz,Rp. 15.000,1. BCA - 6760709415 - ZHAFIRA FARRAS PUTRI,Sudah\n' +
  '29/12/2026 22:10:00,Siti,081111111111,https://drive.google.com/open?id=def,Rp. 15.000,BCA - 123,Belum\n';
const refRows = refundSheet.parseRefundSheetCsv(sampleRefundCsv);
assert.strictEqual(refRows.length, 3);
assert.strictEqual(refRows[0].customerName, 'Siti'); // newest first
assert.strictEqual(refRows[0].sheetStatusRaw, 'Belum');
assert.strictEqual(refRows[0].sheetStatusRefunded, false);
assert.strictEqual(refRows[1].customerName, 'Farrasputri');
assert.strictEqual(refRows[1].phoneNormalized, '6285814263818');
assert.strictEqual(refRows[1].refundAmount, 15000);
assert.strictEqual(refRows[1].refundTarget, '1. BCA - 6760709415 - ZHAFIRA FARRAS PUTRI');
assert.strictEqual(refRows[1].sheetStatusRaw, 'Sudah');
assert.strictEqual(refRows[1].sheetStatusRefunded, true);
assert.strictEqual(refRows[2].phoneNormalized, '6288224894531'); // extracts first valid WA
assert.strictEqual(refRows[2].refundAmount, 15000);
assert.strictEqual(refRows[2].refundTarget, '');
assert.strictEqual(refRows[2].sheetStatusRaw, '');
assert.strictEqual(refRows[2].sheetStatusRefunded, false);
assert.strictEqual(refundSheet.isSheetStatusRefunded('Sudah Refund'), true);
assert.strictEqual(refundSheet.isSheetStatusRefunded('Done'), true);
assert.strictEqual(refundSheet.isSheetStatusRefunded('Pending'), false);
assert.strictEqual(refundSheet.isSheetStatusRefunded('Proses'), false);
assert.strictEqual(refundSheet.isSheetStatusRefunded(''), false);
assert.ok(refRows[1].rowKey && refRows[1].rowKey.includes('6285814263818'));
assert.ok(refRows[1].rowKey.includes('farrasputri'));
assert.strictEqual(
  refRows[1].rowKey,
  refundSheet.makeRefundRowKey({
    timestamp: '29/12/2026 22:01:50',
    phoneNormalized: '6285814263818',
    customerName: 'Farrasputri',
  })
);
assert.notStrictEqual(refRows[1].rowKey, refRows[2].rowKey);

const refMsgTarget = refundSheet.formatRefundMessageWithTarget({
  customerName: 'Farrasputri',
  amount: 15000,
  refundTarget: '1. BCA - 6760709415 - ZHAFIRA FARRAS PUTRI',
});
assert.ok(refMsgTarget.includes('Halo Kak *Farrasputri*'));
assert.ok(refMsgTarget.includes('Nominal Refund : *Rp 15.000*'));
assert.ok(refMsgTarget.includes('Refund ke : *1. BCA - 6760709415 - ZHAFIRA FARRAS PUTRI*'));

// 11. Ongkir Google Sheet parser & neat WA message (all 7 columns + reminder)
const ongkirSheet = loadTsModule('app/lib/ongkir-sheet.ts');
const sampleOngkirCsv =
  'Tanggal,Pengirim,Kontak,Penerima,Layanan,Kode Resi,Transaksi\n' +
  '2/12/2026,Jastipbun,87739903209,Novianti RD,LP - Jago / Big,11LP1796216943185,Rp16.000\n' +
  '30/12/2026,Jastipbun,85771530652,Wafa,LP - Reg,11LP1798640815024,Rp9.000\n' +
  '30/12/2026,Jastipbun,85771530652,Wafa,LP - Reg,11LP1798640815024,Rp9.000\n';
const ongRows = ongkirSheet.parseOngkirSheetCsv(sampleOngkirCsv);
assert.strictEqual(ongRows.length, 2); // deduped by Kode Resi
assert.strictEqual(ongRows[0].penerima, 'Wafa'); // newest first
assert.strictEqual(ongRows[0].phoneNormalized, '6285771530652');
assert.strictEqual(ongRows[0].kontakDisplay, '085771530652');
assert.strictEqual(ongRows[0].transaksi, 9000);
assert.strictEqual(ongRows[1].phoneNormalized, '6287739903209');
assert.strictEqual(ongRows[1].kodeResi, '11LP1796216943185');

const ongSheetMsg = ongkirSheet.formatOngkirSheetWaMessage({
  row: ongRows[0],
  bankAccounts: [{ bank: 'Mandiri', number: '1210007259298', holder: 'Nopiyani Rahayu' }],
  hasQris: true,
});
assert.ok(ongSheetMsg.includes('30/12/2026'));
assert.ok(ongSheetMsg.includes('Jastipbun'));
assert.ok(ongSheetMsg.includes('Wafa'));
assert.ok(ongSheetMsg.includes('085771530652'));
assert.ok(ongSheetMsg.includes('LP - Reg'));
assert.ok(ongSheetMsg.includes('11LP1798640815024'));
assert.ok(ongSheetMsg.includes('Rp 9.000'));
assert.ok(ongSheetMsg.includes('jangan lupa kirim bukti transfer ke nomor ini'));

console.log('ALL ORDERS & MARKETPLACE CHECKS PASSED');
