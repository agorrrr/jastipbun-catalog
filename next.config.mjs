import path from 'node:path';

const isCfBuild =
  process.env.CF_BUILD === '1' || process.env.CLOUDFLARE_WORKERS === 'true';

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
      ...(isCfBuild ? [] : ['@resvg/resvg-js']),
      'satori',
    ],
  },
  webpack: (config, { isServer }) => {
    if (isCfBuild && isServer) {
      config.resolve.alias = {
        ...(config.resolve.alias || {}),
        '@resvg/resvg-js': path.resolve('./app/lib/resvg-stub.js'),
      };
    }
    return config;
  },
};

export default nextConfig;
