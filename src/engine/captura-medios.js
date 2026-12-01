// Adaptadores reales: yt-dlp, ffprobe, ffmpeg.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDeteccion, puntuar } from './captura-cortes.js';
import { conSesion } from '../sesion/cookies.js';

// Fallback flexible: evita 'Requested format is not available' en transmisiones /live/.
export const FORMATO_YTDLP = 'bv*[height<=720]+ba/b[height<=720]/best';

function run(cmd, args, { timeout = 15 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; return reject(err); }
      resolve({ stdout, stderr });
    });
  });
}

// Directorio de trabajo con fallback seguro (evita EACCES en rutas sin permiso).
export function dirTrabajo(env = process.env) {
  const candidatos = [env.DATA_DIR && path.join(env.DATA_DIR, 'captura'), path.join(os.tmpdir(), 'cliplab-captura')];
  for (const d of candidatos.filter(Boolean)) {
    try { fs.mkdirSync(d, { recursive: true }); return d; } catch (_) { /* siguiente */ }
  }
  throw new Error('sin directorio de trabajo escribible');
}

export async function duracionDe(archivo) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', archivo], { timeout: 60000 });
  return parseFloat(stdout.trim()) || 0;
}

export function crearMedios({ clipsDir, env = process.env }) {
  fs.mkdirSync(clipsDir, { recursive: true });
  const dir = dirTrabajo(env);
  const preset = env.FFMPEG_PRESET || 'veryfast';
  const hilos = String(Number(env.FFMPEG_THREADS) || 1);
  const ventanaVivoSeg = Number(env.CAPTURA_VIVO_SEG) || 300;
  const minPuntaje = Number(env.CAPTURA_MIN_PUNTAJE) || 0.6;
  const durMinClip = Number(env.CAPTURA_DUR_MIN) || 20;
  const tag = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const descargador = {
    async descargar({ url, vivo }) {
      const base = path.join(dir, `src-${tag()}`);
      const ytdlpBin = env.YTDLP_BIN || 'yt-dlp';
      const args = ['--no-playlist', '--no-warnings', '-f', FORMATO_YTDLP,
        '--merge-output-format', 'mp4', '-o', `${base}.%(ext)s`];
      if (vivo) args.push('--downloader', 'ffmpeg', '--downloader-args', `ffmpeg:-t ${ventanaVivoSeg}`);

      const hayCookies = await conSesion(async (ruta) => Boolean(ruta));
      const estrategias = [
        ...(hayCookies ? [
          { cli: null, cookies: true },
          { cli: 'default,web_safari,tv', cookies: true },
        ] : []),
        { cli: 'ios', cookies: false },
        { cli: 'mweb', cookies: false },
        { cli: 'tv,web_safari', cookies: false },
        { cli: 'android_vr', cookies: false },
        { cli: 'web_embedded', cookies: false },
        { cli: null, cookies: false },
      ];

      let ultimoErr = null;
      for (let i = 0; i < estrategias.length; i++) {
        const est = estrategias[i];
        try {
          await conSesion(async (rutaCookies) => {
            const intentoArgs = [...args];
            if (est.cli) intentoArgs.push('--extractor-args', `youtube:player_client=${est.cli}`);
            if (est.cookies && rutaCookies) intentoArgs.push('--cookies', rutaCookies);
            intentoArgs.push('--force-ipv4', '--no-check-certificates', '--', url);
            await run(ytdlpBin, intentoArgs, { timeout: 35000 });
          });
          ultimoErr = null;
          break;
        } catch (e) {
          ultimoErr = e;
          const stderr = String(e.stderr || e.message || '');
          if (/sign in to confirm|not a bot|429|too many requests/i.test(stderr) && i + 1 < estrategias.length) {
            await new Promise((r) => setTimeout(r, 1200));
          }
        }
      }
      if (ultimoErr) throw ultimoErr;

      const archivo = `${base}.mp4`;
      if (!fs.existsSync(archivo)) throw new Error('yt-dlp no produjo mp4');
      return { archivo, duracion: await duracionDe(archivo) };
    },
  };

  const cortador = {
    async cortar(src, { inicio, duracion, indice, fuenteId }) {
      const out = path.join(clipsDir, `cap-${String(fuenteId).replace(/[^\w-]/g, '')}-${indice}-${tag()}.mp4`);
      await run('ffmpeg', ['-y', '-ss', String(inicio), '-t', String(duracion), '-i', src,
        '-c:v', 'libx264', '-preset', preset, '-crf', '23', '-threads', hilos,
        '-c:a', 'aac', '-movflags', '+faststart', out]);
      return out;
    },
  };

  const evaluador = {
    async evaluar(ruta) {
      const st = fs.statSync(ruta);
      const dur = await duracionDe(ruta);
      if (st.size < 50 * 1024 || dur < durMinClip * 0.9) return { ok: false, puntaje: 0 };
      const { stderr } = await run('ffmpeg', ['-hide_banner', '-i', ruta, '-vf', 'blackdetect=d=0.5:pix_th=0.10',
        '-af', 'silencedetect=n=-45dB:d=1', '-f', 'null', '-'], { timeout: 5 * 60 * 1000 });
      const puntaje = puntuar(parseDeteccion(stderr, dur));
      return { ok: puntaje >= minPuntaje, puntaje };
    },
  };

  return { descargador, cortador, evaluador, dir, clipsDir };
}
