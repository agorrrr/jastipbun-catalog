export class Resvg {
  constructor() {
    throw new Error(
      'Render nota PNG (@resvg/resvg-js) tidak didukung di Cloudflare Workers. Gunakan WA Gateway eksternal (wa-server.mjs) atau cetak via browser.'
    );
  }
}
