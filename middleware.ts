/**
 * Vercel Edge Middleware — Global IP Kara Listesi + Pentest/Scanner WAF (Vercel Hobby Uyumlu)
 * Engelli IP adreslerinin ve bilinen zafiyet tarama/pentest isteklerinin
 * ana sayfa, /panel ve /api/* uçlarının tamamına erişimini Edge seviyesinde HTTP 403 ile keser.
 *
 * Yeni IP eklemek için Vercel Dashboard -> Settings -> Environment Variables -> BLOCKED_IPS
 * (virgülle ayrılmış: "95.133.161.141,1.2.3.4" veya prefix: "95.133.161.") tanımlayabilirsiniz.
 */

const HARDCODED_BLOCKED_IPS: string[] = [
  '95.133.161.141'
];

const SUSPICIOUS_PATH_PATTERNS: RegExp[] = [
  /\/\.env/i,
  /\/\.git/i,
  /\/wp-admin/i,
  /\/wp-login/i,
  /\/wp-content/i,
  /\/xmlrpc\.php/i,
  /\/phpinfo/i,
  /\/phpmyadmin/i,
  /\/etc\/passwd/i,
  /\/cgi-bin\//i,
  /\/actuator\/env/i,
  /\/\.aws\//i
];

const SUSPICIOUS_UA_PATTERNS: RegExp[] = [
  /sqlmap/i,
  /nikto/i,
  /nuclei/i,
  /acunetix/i,
  /nessus/i,
  /masscan/i,
  /zgrab/i,
  /dirbuster/i,
  /gobuster/i,
  /wpscan/i
];

export const config = {
  matcher: '/:path*'
};

// Geçici Tam Bakım Kilidi: Kaldırmak için MAINTENANCE_MODE=false ayarlayın veya false yapın
const SITE_MAINTENANCE_LOCK =
  (typeof process !== 'undefined' && process.env && process.env.MAINTENANCE_MODE === 'false')
    ? false
    : true;

const MAINTENANCE_HTML = `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>İSG Pro — Bakım Modu</title>
  <style>
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f172a;color:#f8fafc;font-family:system-ui,-apple-system,sans-serif;padding:24px;}
    .card{max-width:460px;width:100%;background:#1e293b;border:1px solid #334155;border-radius:20px;padding:32px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,.45);}
    h1{margin:0 0 12px;font-size:22px;color:#38bdf8;}
    p{margin:0;font-size:14px;line-height:1.6;color:#cbd5e1;}
  </style>
</head>
<body>
  <div class="card">
    <h1>Sistem Geçici Olarak Bakımdadır</h1>
    <p>Güvenlik ve sistem bakım çalışmaları nedeniyle erişim geçici olarak durdurulmuştur. Lütfen daha sonra tekrar deneyiniz.</p>
  </div>
</body>
</html>`;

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
  if (SITE_MAINTENANCE_LOCK) {
    let reqPath = '';
    try {
      reqPath = new URL(request.url).pathname;
    } catch {
      reqPath = '';
    }
    if (reqPath.startsWith('/api/')) {
      return new Response(
        JSON.stringify({
          success: false,
          error: 'Sistem geçici olarak bakım modundadır.',
          code: 'MAINTENANCE_MODE'
        }),
        {
          status: 503,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store'
          }
        }
      );
    }
    return new Response(MAINTENANCE_HTML, {
      status: 503,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }
    });
  }

  const xff = request.headers.get('x-forwarded-for') || '';
  const realIp = request.headers.get('x-real-ip') || '';
  const ua = request.headers.get('user-agent') || '';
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

  let pathname = '';
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    pathname = '';
  }

  const isScannerPath = SUSPICIOUS_PATH_PATTERNS.some((rx) => rx.test(pathname));
  const isScannerUa = SUSPICIOUS_UA_PATTERNS.some((rx) => rx.test(ua));

  if (isScannerPath || isScannerUa) {
    return new Response(
      JSON.stringify({
        error: 'Forbidden',
        code: 'WAF_SCANNER_BLOCKED'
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
