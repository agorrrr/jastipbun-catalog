import fs from 'node:fs';
import path from 'node:path';
import satori from 'satori';
import type { OrderRecord, OrderSettings } from './types';
import { computeOrderTotals, formatRupiah } from './orders-parser';
import { isCloudflareRuntime } from './runtime';

let cachedLogoDataUrl: string | null | undefined;
let cachedFontData: Buffer | undefined;

function getFontData(): Buffer {
  if (!cachedFontData) {
    cachedFontData = fs.readFileSync(
      path.join(process.cwd(), 'public', 'noto-sans.ttf')
    );
  }
  return cachedFontData;
}

function getLogoDataUrl(): string | null {
  if (cachedLogoDataUrl !== undefined) return cachedLogoDataUrl;
  try {
    const logoPath = path.join(process.cwd(), 'public', 'logo.jpg');
    if (fs.existsSync(logoPath)) {
      const b64 = fs.readFileSync(logoPath).toString('base64');
      cachedLogoDataUrl = `data:image/jpeg;base64,${b64}`;
      return cachedLogoDataUrl;
    }
  } catch {
    // fallback without logo
  }
  cachedLogoDataUrl = null;
  return null;
}

export async function renderNotaPngBuffer(
  order: OrderRecord,
  settings: OrderSettings
): Promise<Buffer> {
  const totals = computeOrderTotals(order);
  const logoUrl = getLogoDataUrl();
  const bankLines = (settings.bankInfo || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const activeQty = order.items
    .filter((i) => i.status !== 'kosong')
    .reduce((s, i) => s + (Number(i.qty) || 1), 0);

  const height = Math.max(
    560,
    430 +
      order.items.length * 64 +
      bankLines.length * 22 +
      (order.notes.trim() ? 48 : 0)
  );

  const sisaLabel =
    totals.shippingFee > 0 ? 'SISA BAYAR' : 'SISA BAYAR (Diluar Ongkir)';

  let sisaValueText = formatRupiah(totals.sisaTagihan);
  let sisaTitle = sisaLabel;
  if (totals.activeCount === 0 && totals.dpAmount > 0) {
    sisaTitle = 'REFUND DP (Barang Kosong)';
    sisaValueText = formatRupiah(totals.dpAmount);
  } else if (totals.sisaTagihan === 0) {
    sisaTitle = 'STATUS PEMBAYARAN';
    sisaValueText = 'LUNAS';
  } else if (totals.sisaTagihan < 0) {
    sisaTitle = 'LEBIH BAYAR';
    sisaValueText = formatRupiah(Math.abs(totals.sisaTagihan));
  }

  const fontData = getFontData();
  const svg = await satori(
    (
      <div
        style={{
          width: 720,
          height,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: '#F6F3EF',
          padding: '24px',
          color: '#2A201E',
          fontFamily: 'NotoSans',
        }}
      >
        {/* Outer Invoice Card */}
        <div
          style={{
            width: 672,
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: '#FFFFFF',
            borderRadius: '18px',
            border: '2px solid #E2DBD2',
            padding: '24px',
            flex: 1,
          }}
        >
          {/* Header */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              borderBottom: '2px solid #EEE9E2',
              paddingBottom: '16px',
              marginBottom: '16px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center' }}>
              {logoUrl && (
                <img
                  src={logoUrl}
                  width={54}
                  height={54}
                  style={{
                    borderRadius: '27px',
                    objectFit: 'cover',
                    border: '2px solid #B8727E',
                    marginRight: '14px',
                  }}
                />
              )}
              <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span style={{ fontSize: '24px', fontWeight: 800, color: '#2A201E' }}>
                  JASTIPBUNN
                </span>
                <span style={{ fontSize: '13px', color: '#A4606C', fontWeight: 600 }}>
                  @jastipbunn_ | Nota Tagihan Jastip
                </span>
              </div>
            </div>

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-end',
                backgroundColor: '#F9F1F3',
                borderRadius: '10px',
                padding: '8px 14px',
              }}
            >
              <span style={{ fontSize: '11px', color: '#8E4E59', fontWeight: 700 }}>
                NOTA TAGIHAN
              </span>
              <span style={{ fontSize: '12px', color: '#534542' }}>
                {order.timestamp || '-'}
              </span>
            </div>
          </div>

          {/* Customer Info */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              backgroundColor: '#FBF9F7',
              border: '1px solid #EEE9E2',
              borderRadius: '10px',
              padding: '12px 16px',
              marginBottom: '16px',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              <span style={{ fontSize: '11px', color: '#534542', fontWeight: 700 }}>
                PELANGGAN
              </span>
              <span style={{ fontSize: '17px', fontWeight: 800, color: '#2A201E' }}>
                {order.customerName}
              </span>
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-end',
              }}
            >
              <span style={{ fontSize: '11px', color: '#534542', fontWeight: 700 }}>
                NO. WHATSAPP
              </span>
              <span style={{ fontSize: '15px', fontWeight: 700, color: '#2A201E' }}>
                {order.phoneNormalized || order.phoneRaw || '-'}
              </span>
            </div>
          </div>

          {/* Table Header */}
          <div
            style={{
              display: 'flex',
              backgroundColor: '#3A2E2C',
              color: '#FBF9F7',
              borderRadius: '8px',
              padding: '9px 12px',
              fontSize: '12px',
              fontWeight: 700,
              marginBottom: '6px',
            }}
          >
            <div style={{ display: 'flex', width: '46%' }}>Nama Barang</div>
            <div style={{ display: 'flex', width: '18%', justifyContent: 'flex-end' }}>
              Harga
            </div>
            <div style={{ display: 'flex', width: '16%', justifyContent: 'flex-end' }}>
              Fee
            </div>
            <div style={{ display: 'flex', width: '20%', justifyContent: 'flex-end' }}>
              Subtotal
            </div>
          </div>

          {/* Item Rows */}
          <div style={{ display: 'flex', flexDirection: 'column', marginBottom: '14px' }}>
            {order.items.map((item, idx) => {
              const qty = Number(item.qty) || 1;
              const isKosong = item.status === 'kosong';
              const barang = isKosong ? 0 : (Number(item.unitPrice) || 0) * qty;
              const fee = isKosong ? 0 : (Number(item.fee) || 0) * qty;
              const sub = barang + fee;

              return (
                <div
                  key={item.id || idx}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    borderBottom: '1px solid #EEE9E2',
                    padding: '10px 12px',
                    fontSize: '13px',
                    backgroundColor: isKosong ? '#FBF9F7' : '#FFFFFF',
                    color: isKosong ? '#8E827F' : '#2A201E',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      width: '46%',
                      paddingRight: '8px',
                      boxSizing: 'border-box',
                      wordBreak: 'break-word',
                    }}
                  >
                    {idx + 1}. {item.name} ({qty}x){isKosong ? ' [KOSONG]' : ''}
                  </div>
                  <div style={{ display: 'flex', width: '18%', justifyContent: 'flex-end' }}>
                    {isKosong ? 'Rp 0' : formatRupiah(barang)}
                  </div>
                  <div style={{ display: 'flex', width: '16%', justifyContent: 'flex-end' }}>
                    {isKosong ? 'Rp 0' : formatRupiah(fee)}
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      width: '20%',
                      justifyContent: 'flex-end',
                      fontWeight: 700,
                    }}
                  >
                    {formatRupiah(sub)}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Summary Rows */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              borderTop: '2px dashed #E2DBD2',
              paddingTop: '12px',
              marginBottom: '12px',
              fontSize: '13px',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginBottom: '5px',
              }}
            >
              <span>Total Harga Barang</span>
              <span style={{ fontWeight: 700 }}>{formatRupiah(totals.subtotalBarang)}</span>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginBottom: '5px',
              }}
            >
              <span>Total Fee Jastip ({activeQty} barang)</span>
              <span style={{ fontWeight: 700 }}>{formatRupiah(totals.totalFee)}</span>
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginBottom: '5px',
              }}
            >
              <span>Total Harga + Fee</span>
              <span style={{ fontWeight: 800 }}>
                {formatRupiah(totals.subtotalBarangDanFee)}
              </span>
            </div>
            {totals.shippingFee > 0 && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginBottom: '5px',
                }}
              >
                <span>Ongkir</span>
                <span style={{ fontWeight: 700 }}>{formatRupiah(totals.shippingFee)}</span>
              </div>
            )}
            {totals.dpAmount > 0 && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  color: '#A4606C',
                  marginBottom: '6px',
                }}
              >
                <span>Sudah DP</span>
                <span style={{ fontWeight: 700 }}>-{formatRupiah(totals.dpAmount)}</span>
              </div>
            )}

            {/* Highlight Remaining Balance */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                backgroundColor: '#B8727E',
                color: '#FFFFFF',
                borderRadius: '10px',
                padding: '12px 16px',
                marginTop: '6px',
              }}
            >
              <span style={{ fontSize: '15px', fontWeight: 800 }}>{sisaTitle}</span>
              <span style={{ fontSize: '20px', fontWeight: 900 }}>{sisaValueText}</span>
            </div>
          </div>

          {order.notes.trim() && (
            <div
              style={{
                display: 'flex',
                fontSize: '12px',
                color: '#534542',
                backgroundColor: '#FBF9F7',
                borderRadius: '8px',
                padding: '8px 12px',
                marginBottom: '10px',
              }}
            >
              Catatan: {order.notes.trim()}
            </div>
          )}

          {/* Bank Info & Footer */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              fontSize: '12px',
              color: '#534542',
              borderTop: '1px solid #EEE9E2',
              paddingTop: '10px',
            }}
          >
            {bankLines.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', marginBottom: '6px' }}>
                <span style={{ fontWeight: 800, color: '#2A201E', marginBottom: '2px' }}>
                  Pembayaran ke:
                </span>
                {bankLines.map((line, i) => (
                  <span key={i}>{line}</span>
                ))}
              </div>
            )}
            {settings.footerNote && (
              <span style={{ fontSize: '11px', color: '#8E4E59', fontWeight: 600 }}>
                {settings.footerNote}
              </span>
            )}
          </div>
        </div>
      </div>
    ),
    {
      width: 720,
      height,
      fonts: [
        { name: 'NotoSans', data: fontData, weight: 400, style: 'normal' },
        { name: 'NotoSans', data: fontData, weight: 700, style: 'normal' },
      ],
    }
  );

  if (isCloudflareRuntime()) {
    throw new Error(
      'Render nota PNG (@resvg/resvg-js) tidak didukung di Cloudflare Workers. Gunakan WA Gateway eksternal (wa-server.mjs) atau tombol cetak browser.'
    );
  }
  const { Resvg } = await import('@resvg/resvg-js');
  return Buffer.from(new Resvg(svg).render().asPng());
}
