import { cfg } from "../config.js";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const runCmd = promisify(execFile);

import { conSesion, agenteOcupado } from "./browser.js";
import { armarCaption, normalizarHandle, resolverModoEtiquetado } from "./texto.js";
import * as tiktok from "./tiktok.js";
import * as instagram from "./instagram.js";
import * as facebook from "./facebook.js";

const MODULOS = { tiktok, instagram, facebook };
export { agenteOcupado };


async function prepararClipConBannerCta(archivoOriginal) {
  if (!archivoOriginal || process.env.CTA_BANNER_PREPUBLICAR === "0") {
    return { ruta: archivoOriginal, temporal: "" };
  }
  const bannerPath = path.resolve("assets/cta-banner.png");
  if (!fs.existsSync(bannerPath) || !fs.existsSync(archivoOriginal)) {
    return { ruta: archivoOriginal, temporal: "" };
  }
  const tmpRuta = archivoOriginal + ".precta.mp4";
  const ffmpegBin = process.env.FFMPEG_PATH || "ffmpeg";
  const margenSup = Number(process.env.CTA_BANNER_MARGEN || 36);
  const args = [
    "-hide_banner",
    "-loglevel", "error",
    "-y",
    "-i", archivoOriginal,
    "-loop", "1",
    "-i", bannerPath,
    "-filter_complex",
    `[1:v]scale=iw*0.86:-2,format=rgba[bnr];[0:v][bnr]overlay=(W-w)/2:${margenSup}:shortest=1,format=yuv420p[vout]`,
    "-map", "[vout]",
    "-map", "0:a?",
    "-c:v", "libx264",
    "-preset", "veryfast",
    "-crf", "23",
    "-c:a", "copy",
    "-movflags", "+faststart",
    tmpRuta
  ];
  try {
    await runCmd(ffmpegBin, args, { timeoutMs: 120000 });
    if (fs.existsSync(tmpRuta) && fs.statSync(tmpRuta).size > 0) {
      return { ruta: tmpRuta, temporal: tmpRuta };
    }
  } catch {
    try { fs.rmSync(tmpRuta, { force: true }); } catch {}
  }
  return { ruta: archivoOriginal, temporal: "" };
}

export async function publicarEn(plataforma, clip) {

  // DIVISION_EXCLUSIVA_REDES: lo de Instagram no sube a Facebook y viceversa
  if (process.env.DIVISION_EXCLUSIVA_REDES !== "0") {
    const pubIg = Boolean(clip.publicadoEn?.instagram || clip.instagramId || clip.igPostId);
    const pubFb = Boolean(clip.publicadoEn?.facebook || clip.facebookId || clip.fbPostId);
    if (plataforma === "facebook" && pubIg) {
      return { ok: true, omitido: "exclusivo_instagram" };
    }
    if (plataforma === "instagram" && pubFb) {
      return { ok: true, omitido: "exclusivo_facebook" };
    }
    const textoClip = `${clip.titulo || ""} ${clip.tema || ""} ${clip.descripcion || ""}`.toLowerCase();
    const esNichoAdultoFb = /debate|denuncia|opinion|opinión|familia|pareja|historia|testimonio|noticia|politica|política|economia|economía/.test(textoClip);
    if (plataforma === "instagram" && esNichoAdultoFb) {
      return { ok: true, omitido: "nicho_adulto_solo_facebook" };
    }
  }

  const caption = armarCaption(clip);
  const colaborador = normalizarHandle(clip.colaborador || clip.usuario || clip.etiqueta || clip.mencion || "");
  const modoEtiquetado = resolverModoEtiquetado(clip);
  return conSesion(plataforma, `clip${clip.id}`, (page, ev, ctl) =>
    MODULOS[plataforma].publicar(page, { archivo: clip.archivo, caption, colaborador, modoEtiquetado, real: cfg.publicarReal, ev, ctl }));
}

export const probarSesion = plataforma =>
  conSesion(plataforma, "prueba", page => MODULOS[plataforma].probar(page), { guardar: false });
