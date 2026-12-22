export function parseImageDataUrl(dataUrl: string): {
  mime: string;
  ext: string;
  buffer: Buffer;
} {
  const match = dataUrl.match(
    /^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i
  );
  if (!match) {
    throw new Error('Format gambar harus JPG, PNG, atau WebP.');
  }
  const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 5 * 1024 * 1024) {
    throw new Error('Ukuran gambar melebihi batas maksimal 5MB.');
  }
  return { mime, ext, buffer };
}
