/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  experimental: {
    serverComponentsExternalPackages: [
      '@whiskeysockets/baileys',
      'pino',
      'ws',
      '@hapi/boom',
      'qrcode',
      '@resvg/resvg-js',
      'satori',
    ],
  },
};

export default nextConfig;
