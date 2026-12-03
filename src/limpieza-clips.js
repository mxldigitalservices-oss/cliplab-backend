// ---------------------------------------------------------------------------
// Clips rotos, caducados y huerfanos.
//  Tras un reinicio o una caida en Railway el registro de clips (store) sobrevive pero los mp4 (disco efimero, tmp/clips) pueden
//  haberse perdido: el panel listaba clips que ya no se pueden ver ni publicar. Aqui se centraliza:
//   - estadoArchivo():   ok | sin_url | no_existe | vacio (0 bytes)
//   - listarPublicables(): SOLO clips con archivo real (>0 bytes) y no caducados: lo que usa el selector del publicador
//   - filtrarSnapshot():  quita de /api/panel/estado los clips listo/publicado cuyo archivo ya no existe
//   - purgarClips():      borra registro + archivos de rotos, caducados y huerfanos (con simulacion previa)
//   - iniciarPurgaClips(): purga al arrancar y cada hora
//  Nunca se toca: un clip en proceso, un clip con una publicacion pendiente (programador o cola de series), ni un archivo
//  de menos de 30 min sin registro (puede estar renderizandose).
//  Variables: CLIPS_TTL_H=72 (listos/error; 0 = sin caducidad), PUBLICADOS_TTL_H=168, DESCARTADOS_TTL_H=24,
//             PURGA_CLIPS_AUTO=off (apaga la purga automatica), PURGA_CLIPS_MIN=60.
// ---------------------------------------------------------------------------
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config/index.js';
import { logger } from './utils/logger.js';
import { store as almacenDefecto } from './storage/store.js';
import { borrarSeguro } from './utils/tmpCleaner.js';

const HORA = 3600 * 1000;
export const MODOS_PURGA = Object.freeze(['todo', 'rotos', 'caducados']);
const GRACIA_HUERFANOS_MS = 30 * 60 * 1000;

export class ErrorPurga extends Error {
  constructor(mensaje, status = 400) {
    super(mensaje);
    this.name = 'ErrorPurga';
    this.status = status;
  }
}

const horas = (nombre, defecto, env = process.env) => {
  const n = Number(env[nombre]);
  return env[nombre] !== undefined && env[nombre] !== '' && Number.isFinite(n) && n >= 0 ? n : defecto;
};

/** TTL (ms) por estado de clip; 0 = no caduca. */
export function ttlsDeEnv(env = process.env) {
  return {
    listo: horas('CLIPS_TTL_H', 72, env) * HORA,
    error: horas('CLIPS_TTL_H', 72, env) * HORA,
    publicado: horas('PUBLICADOS_TTL_H', 168, env) * HORA,
    descartado: horas('DESCARTADOS_TTL_H', 24, env) * HORA,
  };
}

/** ok | sin_url | no_existe | vacio — comprueba el archivo REAL del clip en disco. */
export async function estadoArchivo(clip, { clipsDir = config.clipsDir } = {}) {
  if (!clip || !clip.url) return { estado: 'sin_url', bytes: 0, ruta: null };
  const ruta = path.join(clipsDir, path.basename(String(clip.url)));
  try {
    const info = await fs.stat(ruta);
    if (!info.isFile()) return { estado: 'no_existe', bytes: 0, ruta };
    if (info.size === 0) return { estado: 'vacio', bytes: 0, ruta };
    return { estado: 'ok', bytes: info.size, ruta, mtimeMs: info.mtimeMs };
  } catch {
    return { estado: 'no_existe', bytes: 0, ruta };
  }
}

const marcaDe = (clip) => Date.parse((clip.estado === 'publicado' && clip.publicadoEn) || clip.actualizadoEn || clip.creadoEn);

/** ¿Paso el TTL de su estado? (sin fecha valida: no caduca por edad). */
export function esCaducado(clip, ahora = Date.now(), ttls = ttlsDeEnv()) {
  const ttl = ttls[clip.estado];
  if (!ttl) return false;
  const marca = marcaDe(clip);
  return Number.isFinite(marca) && ahora - marca > ttl;
}

/** Clips que NO se pueden purgar: tienen una publicacion pendiente en el programador o en la cola de series. */
export async function reunirProtegidos({ programador, colaSeries } = {}) {
  const ids = new Set();
  const archivos = new Set();
  let completo = true;
  try {
    await programador.cargar();
    for (const j of programador.listar()) {
      if (j.status === 'queued' || j.status === 'running') {
        if (j.clipId) ids.add(j.clipId);
        if (j.rutaVideo) archivos.add(path.basename(j.rutaVideo));
      }
    }
  } catch { completo = false; }
  try {
    await colaSeries.cargar();
    for (const id of colaSeries.clipIdsPendientes()) ids.add(id);
    for (const nombre of colaSeries.rutasPendientes()) archivos.add(nombre);
  } catch { completo = false; }
  return { ids, archivos, completo };
}

/**
 * Clips que el SELECTOR del publicador puede ofrecer: con archivo real (>0 bytes), no caducados ni archivados.
 * Comprueba el disco en el momento de la llamada (sin cache): lo que se lista existe.
 */
export async function listarPublicables({ almacen = almacenDefecto, clipsDir = config.clipsDir, ahora = Date.now, ttls = ttlsDeEnv() } = {}) {
  const candidatos = almacen.clipsDonde((c) => (c.estado === 'listo' || c.estado === 'publicado') && c.url && !c.archivadoEn);
  const filas = await Promise.all(candidatos.map(async (c) => ({ c, a: await estadoArchivo(c, { clipsDir }) })));
  const salida = [];
  let sinArchivo = 0;
  let caducados = 0;
  for (const { c, a } of filas) {
    if (a.estado !== 'ok') { sinArchivo += 1; continue; }
    if (esCaducado(c, ahora(), ttls)) { caducados += 1; continue; }
    const f = c.ficha || {};
    const m = c.marketing || {};
    salida.push({
      id: c.id,
      titulo: String(f.titulo || m.titulo || c.titulo || c.id).slice(0, 120),
      estado: c.estado,
      duracion: c.duracion ?? null,
      bytes: a.bytes,
      creadoEn: c.creadoEn || null,
      publicadoEn: c.publicadoEn || null,
      serie: c.serie ? { parte: c.serie.part_number, total: c.serie.total_parts } : null,
      enRedes: { instagram: Boolean(c.instagram && c.instagram.mediaId), facebook: Boolean(c.facebook && c.facebook.videoId) },
    });
  }
  salida.sort((x, y) => Date.parse(y.creadoEn || 0) - Date.parse(x.creadoEn || 0));
  return { clips: salida, ocultos: { sinArchivo, caducados } };
}

// Cache corta para el sondeo del panel (cada pocos segundos): evita un stat por clip y por peticion.
const cacheArchivos = new Map();
const CACHE_MS = 5000;

/** Quita de /api/panel/estado los clips listo/publicado cuyo archivo ya no existe (o esta vacio) y recalcula los KPIs afectados. */
export async function filtrarSnapshot(snapshot, { clipsDir = config.clipsDir, ahora = Date.now } = {}) {
  const clips = Array.isArray(snapshot && snapshot.clips) ? snapshot.clips : [];
  const ms = ahora();
  const ocultos = new Set();
  await Promise.all(clips.map(async (c) => {
    if (!(c.estado === 'listo' || c.estado === 'publicado') || !c.url) return;
    const clave = clipsDir + '|' + c.url;
    let hit = cacheArchivos.get(clave);
    if (!hit || ms - hit.en > CACHE_MS) {
      hit = { en: ms, estado: (await estadoArchivo(c, { clipsDir })).estado };
      cacheArchivos.set(clave, hit);
      if (cacheArchivos.size > 500) cacheArchivos.delete(cacheArchivos.keys().next().value);
    }
    if (hit.estado === 'no_existe' || hit.estado === 'vacio') ocultos.add(c.id);
  }));
  if (ocultos.size === 0) return snapshot;
  const visibles = clips.filter((c) => !ocultos.has(c.id));
  const hoy = new Date(ms).toISOString().slice(0, 10);
  return {
    ...snapshot,
    clips: visibles,
    resumen: {
      ...snapshot.resumen,
      kpis: {
        ...snapshot.resumen.kpis,
        clipsListos: visibles.filter((c) => c.estado === 'listo').length,
        publicadosHoy: visibles.filter((c) => c.estado === 'publicado' && c.publicadoEn && String(c.publicadoEn).startsWith(hoy)).length,
      },
      clipsSinArchivo: ocultos.size,
    },
  };
}

/** Clasifica sin tocar nada: rotos, caducados y limpiezas de enlace. `protegidos` = { ids:Set, completo:boolean }. */
export async function clasificarClips({ almacen = almacenDefecto, clipsDir = config.clipsDir, protegidos, ahora = Date.now, ttls = ttlsDeEnv() } = {}) {
  const todos = almacen.clipsDonde((c) => c.estado !== 'procesando');
  const rotos = [];
  const caducados = [];
  const limpiarEnlace = [];
  let protegidosN = 0;
  for (const c of todos) {
    if (protegidos.ids.has(c.id)) { protegidosN += 1; continue; }
    const a = await estadoArchivo(c, { clipsDir });
    const titulo = String((c.ficha && c.ficha.titulo) || c.titulo || c.id).slice(0, 80);
    const faltaArchivo = a.estado === 'no_existe' || a.estado === 'vacio';
    const fila = { id: c.id, titulo, estado: c.estado, archivo: a.estado, bytes: a.bytes, ruta: a.ruta };
    if (c.estado === 'listo' && (faltaArchivo || a.estado === 'sin_url')) { rotos.push({ ...fila, motivo: a.estado === 'sin_url' ? 'sin video (ya se retiro)' : a.estado === 'vacio' ? 'archivo de 0 bytes' : 'archivo ya no existe en disco' }); continue; }
    if (esCaducado(c, ahora(), ttls)) { caducados.push({ ...fila, motivo: 'caducado (' + c.estado + ')' }); continue; }
    if (c.estado === 'publicado' && faltaArchivo) limpiarEnlace.push(fila);
  }
  return { rotos, caducados, limpiarEnlace, protegidos: protegidosN };
}

async function listarHuerfanos({ almacen, clipsDir, protegidos, ahora }) {
  let nombres;
  try { nombres = await fs.readdir(clipsDir); } catch { return []; }
  const referenciados = new Set(almacen.clipsDonde(() => true).filter((c) => c.url).map((c) => path.basename(String(c.url))));
  const salida = [];
  for (const nombre of nombres) {
    if (!/\.(mp4|tmp|part)$/i.test(nombre) || referenciados.has(nombre) || protegidos.archivos.has(nombre)) continue;
    const ruta = path.join(clipsDir, nombre);
    const info = await fs.stat(ruta).catch(() => null);
    if (info && info.isFile() && ahora() - info.mtimeMs > GRACIA_HUERFANOS_MS) salida.push({ nombre, ruta, bytes: info.size });
  }
  return salida;
}

let purgaEnCurso = false;

/**
 * Purga. modo: todo (rotos + caducados + huerfanos) | rotos | caducados. `simular: true` solo cuenta, no borra.
 * Devuelve { simulado, rotos, caducados, huerfanos, registrosEliminados, archivosBorrados, bytesLiberados, protegidos, muestra }.
 */
export async function purgarClips({
  modo = 'todo', simular = false, almacen = almacenDefecto, programador, colaSeries, clipsDir = config.clipsDir, ahora = Date.now, ttls = ttlsDeEnv(),
} = {}) {
  if (!MODOS_PURGA.includes(modo)) throw new ErrorPurga('El modo debe ser uno de: ' + MODOS_PURGA.join(', '));
  if (purgaEnCurso) throw new ErrorPurga('Ya hay una purga en curso', 409);
  purgaEnCurso = true;
  try {
    const protegidos = await reunirProtegidos({ programador, colaSeries });
    const clas = await clasificarClips({ almacen, clipsDir, protegidos, ahora, ttls });
    // Sin poder consultar la cola de publicaciones no se borra nada que tenga archivo (un caducado podria estar pendiente).
    const caducados = protegidos.completo ? clas.caducados : [];
    const rotos = modo === 'caducados' ? [] : clas.rotos;
    const aBorrar = [...rotos, ...(modo === 'rotos' ? [] : caducados)];
    const huerfanos = modo === 'todo' && protegidos.completo ? await listarHuerfanos({ almacen, clipsDir, protegidos, ahora }) : [];

    const resumen = {
      simulado: Boolean(simular), modo,
      rotos: rotos.length, caducados: modo === 'rotos' ? 0 : caducados.length, huerfanos: huerfanos.length,
      protegidos: clas.protegidos,
      aviso: protegidos.completo ? null : 'No se pudo consultar la cola de publicaciones: solo se purgaron clips sin archivo.',
      registrosEliminados: 0, archivosBorrados: 0, bytesLiberados: 0,
      muestra: [...aBorrar.slice(0, 15).map((x) => ({ id: x.id, titulo: x.titulo, motivo: x.motivo })), ...huerfanos.slice(0, 5).map((h) => ({ id: null, titulo: h.nombre, motivo: 'archivo sin registro' }))],
    };
    if (simular) {
      resumen.bytesLiberados = aBorrar.reduce((t, x) => t + (x.bytes || 0), 0) + huerfanos.reduce((t, h) => t + h.bytes, 0);
      return resumen;
    }

    for (const x of aBorrar) {
      // Solo se cuenta lo que de verdad existia en disco (un archivo que ya no esta no libera nada).
      if (x.ruta && (x.archivo === 'ok' || x.archivo === 'vacio') && (await borrarSeguro(x.ruta, [clipsDir]))) { resumen.archivosBorrados += 1; resumen.bytesLiberados += x.bytes || 0; }
    }
    resumen.registrosEliminados = almacen.eliminarClips(aBorrar.map((x) => x.id));
    for (const h of huerfanos) {
      if (await borrarSeguro(h.ruta, [clipsDir])) { resumen.archivosBorrados += 1; resumen.bytesLiberados += h.bytes; }
    }
    if (modo !== 'caducados') {
      for (const x of clas.limpiarEnlace) almacen.retirarVideo('/clips/' + path.basename(x.ruta || ''), 'Archivo ya no existe en disco');
    }
    cacheArchivos.clear();
    if (resumen.registrosEliminados || resumen.archivosBorrados) logger.info('Purga de clips', { ...resumen, muestra: undefined });
    return resumen;
  } finally {
    purgaEnCurso = false;
  }
}

/** Limpieza de arranque (los mp4/sesiones en vivo de un proceso anterior ya no sirven) y purga periodica. Devuelve la funcion para detenerla. */
export function iniciarPurgaClips({ programador, colaSeries, cadaMin = horas('PURGA_CLIPS_MIN', 60), primeraEnSeg = 15, env = process.env } = {}) {
  const modoAuto = String(env.PURGA_CLIPS_AUTO ?? 'off').trim(); if (/^(0|off|false|no)$/i.test(modoAuto)) return () => {};
  const ciclo = () => purgarClips({ modo: 'todo', programador, colaSeries }).catch((error) => {
    if (!(error instanceof ErrorPurga)) logger.warn('Purga automatica de clips fallida', { mensaje: error.message });
  });
  const primero = setTimeout(ciclo, Math.max(1, primeraEnSeg) * 1000);
  const t = setInterval(ciclo, Math.max(5, cadaMin) * 60 * 1000);
  primero.unref?.();
  t.unref?.();
  return () => { clearTimeout(primero); clearInterval(t); };
}

const INTERVALO_PURGA_MS = Number(process.env.INTERVALO_PURGA_MS) || 60 * 60 * 1000;

if (!globalThis.__cliplabPurgaIntervalo) {
  globalThis.__cliplabPurgaIntervalo = setInterval(() => {
    if (purgaEnCurso) return;
    purgarClips({ modo: "todo" }).catch((err) => {
      if (typeof logger !== "undefined" && logger?.warn) {
        logger.warn("Purga global fallida", { mensaje: err?.message });
      }
    });
  }, INTERVALO_PURGA_MS);
  if (typeof globalThis.__cliplabPurgaIntervalo.unref === 'function') {
    globalThis.__cliplabPurgaIntervalo.unref();
  }
}
