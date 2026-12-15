/**
 * Vercel Edge Middleware — Global IP Kara Listesi (Vercel Hobby Uyumlu)
 * Engelli IP adreslerinin ana sayfa, /panel ve /api/* uçlarının tamamına erişimini
 * Edge seviyesinde HTTP 403 ile anında keser.
 *
 * Yeni IP eklemek için Vercel Dashboard -> Settings -> Environment Variables -> BLOCKED_IPS
 * (virgülle ayrılmış: "95.133.161.141,1.2.3.4" veya prefix: "95.133.161.") tanımlayabilirsiniz.
 */

const HARDCODED_BLOCKED_IPS: string[] = [
  '95.133.161.141'
];

export const config = {
  matcher: '/:path*'
};

function getBlockedList(): string[] {
  const envRaw = (typeof process !== 'undefined' && process.env && process.env.BLOCKED_IPS) || '';
  const envList = envRaw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return Array.from(new Set([...HARDCODED_BLOCKED_IPS, ...envList]));
}

function isIpBlocked(clientIp: string, blockedList: string[]): boolean {
  if (!clientIp) return false;
  const normalized = clientIp.trim().toLowerCase();
  for (const rule of blockedList) {
    const r = rule.trim().toLowerCase();
    if (!r) continue;
    if (r.endsWith('.')) {
      if (normalized.startsWith(r)) return true;
    } else if (normalized === r) {
      return true;
    }
  }
  return false;
}

export default function middleware(request: Request) {
  const xff = request.headers.get('x-forwarded-for') || '';
  const realIp = request.headers.get('x-real-ip') || '';
  const candidates = [
    ...xff.split(',').map((s) => s.trim()).filter(Boolean),
    realIp.trim()
  ].filter(Boolean);

  const blockedList = getBlockedList();
  const matchedIp = candidates.find((ip) => isIpBlocked(ip, blockedList));

  if (matchedIp) {
    return new Response(
      JSON.stringify({
        error: 'Access Denied',
        code: 'IP_BLOCKED'
      }),
      {
        status: 403,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store'
        }
      }
    );
  }

  return undefined;
}
