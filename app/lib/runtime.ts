export function isCloudflareRuntime(): boolean {
  if (process.env.CLOUDFLARE_WORKERS === 'true' || process.env.CF_PAGES === '1') {
    return true;
  }
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.userAgent === 'string' &&
    navigator.userAgent === 'Cloudflare-Workers'
  );
}

export function isServerlessRuntime(): boolean {
  return Boolean(process.env.VERCEL) || isCloudflareRuntime();
}
