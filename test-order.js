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

console.log('ALL ORDERS PARSER & CALCULATION CHECKS PASSED');
