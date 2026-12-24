export interface MidtransSnapResult {
  token: string;
  redirectUrl: string;
  orderId: string;
  clientKey: string;
  snapJsUrl: string;
  isProduction: boolean;
}

export function loadMidtransSnapScript(
  snapJsUrl: string,
  clientKey: string
): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') {
      resolve(false);
      return;
    }
    if (window.snap?.pay) {
      resolve(true);
      return;
    }
    const existing = document.getElementById(
      'midtrans-snap-script'
    ) as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.snap?.pay)));
      existing.addEventListener('error', () => resolve(false));
      setTimeout(() => resolve(Boolean(window.snap?.pay)), 1500);
      return;
    }
    const script = document.createElement('script');
    script.id = 'midtrans-snap-script';
    script.src = snapJsUrl;
    script.setAttribute('data-client-key', clientKey);
    script.async = true;
    script.onload = () => resolve(Boolean(window.snap?.pay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}
