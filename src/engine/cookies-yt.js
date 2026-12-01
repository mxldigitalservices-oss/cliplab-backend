import fs from 'node:fs';

const RUTA_COOKIES = '/tmp/youtube_cookies.txt';

export function prepararCookiesYt() {
  const raw = process.env.YOUTUBE_COOKIES || process.env.YT_COOKIES_TXT || '';
  if (!raw.trim()) return null;
  try {
    let contenido = raw.trim();
    if (!contenido.startsWith('# Netscape') && !contenido.includes('\t')) {
      const dec = Buffer.from(contenido, 'base64').toString('utf8');
      if (dec.includes('\t') || dec.includes('youtube.com')) contenido = dec;
    }
    fs.writeFileSync(RUTA_COOKIES, contenido, { encoding: 'utf8', mode: 0o600 });
    return RUTA_COOKIES;
  } catch (err) {
    console.error('[cookies-yt] Error preparando cookies:', err.message);
    return null;
  }
}
