import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const execFileAsync = promisify(execFile);

/**
 * Extrae un fragmento (por defecto 60s sin editar) desde un enlace de YouTube.
 */
export async function extraerAnuncioSinEditar({
  url,
  salidaMp4,
  inicioSeg = 0,
  duracionSeg = 60,
}) {
  if (!url || !salidaMp4) {
    throw new Error('Se requiere url y salidaMp4 para extraer el anuncio.');
  }
  fs.mkdirSync(path.dirname(salidaMp4), { recursive: true });
  const tempDescarga = salidaMp4.replace(/\.mp4$/i, '.raw.mp4');

  // Descargar fuente de YouTube con yt-dlp
  await execFileAsync('yt-dlp', [
    '--no-playlist',
    '-f', 'bv*+ba/b',
    '--merge-output-format', 'mp4',
    '-o', tempDescarga,
    url,
  ]);

  try {
    // Intento de recorte directo sin re-editar (-c copy)
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss', String(Math.max(0, Number(inicioSeg) || 0)),
      '-i', tempDescarga,
      '-t', String(Math.max(1, Number(duracionSeg) || 60)),
      '-c', 'copy',
      salidaMp4,
    ]);
  } catch {
    // Respaldo limpio si el stream requiere re-mux/re-encode
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss', String(Math.max(0, Number(inicioSeg) || 0)),
      '-i', tempDescarga,
      '-t', String(Math.max(1, Number(duracionSeg) || 60)),
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-c:a', 'aac',
      salidaMp4,
    ]);
  } finally {
    if (fs.existsSync(tempDescarga)) {
      fs.unlinkSync(tempDescarga);
    }
  }

  return { ok: true, archivo: salidaMp4, duracionSeg };
}

/**
 * Coloca un banner o logo (imagen) sobre un video según la posición solicitada.
 */
export async function aplicarBannerOLogo({
  videoEntrada,
  imagenOverlay,
  videoSalida,
  posicion = 'top-right',
  anchoOverlay = 180,
}) {
  if (!videoEntrada || !imagenOverlay || !videoSalida) {
    throw new Error('Faltan videoEntrada, imagenOverlay o videoSalida.');
  }
  if (!fs.existsSync(imagenOverlay)) {
    throw new Error(`No existe la imagen de logo/banner: ${imagenOverlay}`);
  }

  fs.mkdirSync(path.dirname(videoSalida), { recursive: true });

  const posMap = {
    'top-left': '16:16',
    'top-right': 'W-w-16:16',
    'bottom-left': '16:H-h-16',
    'bottom-right': 'W-w-16:H-h-16',
    'top-banner': '(W-w)/2:12',
    'bottom-banner': '(W-w)/2:H-h-12',
  };

  const coord = posMap[posicion] || posMap['top-right'];
  const filterComplex = `[1:v]scale=${Number(anchoOverlay) || 180}:-1[ov];[0:v][ov]overlay=${coord}`;

  await execFileAsync('ffmpeg', [
    '-y',
    '-i', videoEntrada,
    '-i', imagenOverlay,
    '-filter_complex', filterComplex,
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-c:a', 'copy',
    videoSalida,
  ]);

  return { ok: true, archivo: videoSalida, posicion };
}

/**
 * Extrae 60s sin editar desde un enlace de YouTube y, si se indica banner/logo,
 * lo monta encima usando el archivo solicitado o los assets del proyecto.
 */
export async function prepararAnuncioConOverlay({
  url,
  salidaMp4,
  inicioSeg = 0,
  duracionSeg = 60,
  overlayPath = null,
  posicionOverlay = 'bottom-banner',
  anchoOverlay = 220,
}) {
  const sinBannerTmp = overlayPath
    ? salidaMp4.replace(/\.mp4$/i, '.sin-banner.mp4')
    : salidaMp4;

  await extraerAnuncioSinEditar({
    url,
    salidaMp4: sinBannerTmp,
    inicioSeg,
    duracionSeg,
  });

  if (!overlayPath) {
    return { ok: true, archivo: salidaMp4, duracionSeg, overlay: null };
  }

  await aplicarBannerOLogo({
    videoEntrada: sinBannerTmp,
    imagenOverlay: overlayPath,
    videoSalida: salidaMp4,
    posicion: posicionOverlay,
    anchoOverlay,
  });

  if (sinBannerTmp !== salidaMp4 && fs.existsSync(sinBannerTmp)) {
    fs.unlinkSync(sinBannerTmp);
  }

  return { ok: true, archivo: salidaMp4, duracionSeg, overlay: overlayPath };
}

export const CONFIG_COLA_CLIPLAB = {
  colaActivaMin: 30,
  colaActivaMax: 45,
  topeMaximoCola: 150,
  loteLocalMin: 20,
  loteLocalMax: 30,
};

export function evaluarEstadoColaCliplab(totalEnCola = 0) {
  const actual = Number(totalEnCola) || 0;
  return {
    actual,
    alcanzoTopeMaximo: actual >= CONFIG_COLA_CLIPLAB.topeMaximoCola,
    debePausarCaptura: actual >= CONFIG_COLA_CLIPLAB.colaActivaMax,
    rangoIdeal:
      actual >= CONFIG_COLA_CLIPLAB.colaActivaMin &&
      actual <= CONFIG_COLA_CLIPLAB.colaActivaMax,
    config: CONFIG_COLA_CLIPLAB,
  };
}
