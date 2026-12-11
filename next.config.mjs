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
    ],
  },
};

export default nextConfig;
