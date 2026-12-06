// ---------------------------------------------------------------------------
// Publicacion DIRECTA en la Pagina de Facebook con la Graph API oficial (sin Chromium ni cookies).
//
//  Variables de entorno (Railway). Nunca se escriben tokens en el codigo:
//    FB_PAGE_ID             id de la Pagina
//    FB_PAGE_ACCESS_TOKEN   token DE PAGINA (no de usuario) con pages_manage_posts y pages_read_engagement
//    META_APP_SECRET        (opcional) firma cada llamada con appsecret_proof
//    FB_GRAPH_VERSION       (opcional) por defecto IG_GRAPH_VERSION o v21.0; se rechaza cualquier version menor a v21
//    FB_PUBLISH_MODE        reels (por defecto) | videos
//    FB_PUBLICAR_DIRECTO    como sale Facebook cuando el reenvio desde Instagram (Accounts Center) esta activo:
//        respaldo (o fallback/backup)  Plan B en cascada: Instagram primero; el reenvio cubre Facebook; si Instagram FALLA se publica
//                                      directo en la Pagina con este token (y, con FB_VERIFICAR_REENVIO=on, tambien si el reenvio no llega)
//        (vacio / auto)                igual que respaldo cuando hay reenvio activo y credenciales de Pagina
//        on / directo                  publica SIEMPRE directo en la Pagina (con el reenvio activo el Reel sale dos veces)
//        off                           nunca usa el token de Pagina cuando hay reenvio (sin Plan B)
//    FB_RESPALDO_TRAS_INTENTOS (1)  intentos fallidos de Instagram antes de activar el Plan B (un error permanente lo activa de inmediato)
//    FB_VERIFICAR_REENVIO=on        tras publicar en Instagram, comprueba que el Reel aparezca en la Pagina; si no aparece, Plan B
//    FB_REENVIO_ESPERA_SEG (180) / FB_REENVIO_SONDEO_SEG (20)   cuanto espera el reenvio y cada cuanto lo busca
//    FB_PUBLISH_TIMEOUT_MIN (10) tiempo maximo esperando a que Facebook procese el video
//    PUBLIC_BASE_URL        Meta descarga el video desde una URL publica (/clips/<archivo>.mp4)
//    FB_SUBIR_ARCHIVO=on    (opcional, por defecto off) en modo "reels" sube el .mp4 local EN BINARIO a rupload.facebook.com en vez de pedirle
//                           a Facebook que lo descargue por URL. Para servidores locales detras de un tunel (trycloudflare.com), donde el
//                           descargador de Facebook recibe "403 Restricted by robots.txt". Sin rutaVideo o con off, todo sigue igual.
//
//  Modo "reels" (3 pasos, /{FB_PAGE_ID}/video_reels):
//    1) POST upload_phase=start                       -> video_id + upload_url
//    2) POST {upload_url}  (cabeceras Authorization: OAuth <token>, file_url: <URL publica>)   Facebook descarga el mp4
//    3) POST upload_phase=finish, video_state=PUBLISHED, description   -> publica el Reel
//    4) (informativo) GET /{video_id}?fields=status hasta "ready"
//  Modo "videos": POST /{FB_PAGE_ID}/videos con file_url + description (una sola llamada).
//
//  Regla anti-duplicados: una vez aceptado el paso 3 (o el POST de /videos) el video YA esta publicado en Facebook; si despues
//  falla o se agota la espera del estado, se devuelve ok con `confirmado:false` y NUNCA un error que provoque otro intento.
//  Todo es inyectable (fetch, env, sleep) para probarlo sin red.
// ---------------------------------------------------------------------------
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config as configApp } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { AppError, ocultarSecretos } from '../utils/errores.js';
import { VERSION_MINIMA, clasificarErrorGraph, prepararCaption, esObjetoInexistente } from './instagramPublisher.js';

export class ErrorFacebook extends AppError {}

const BASE_GRAPH = 'https://graph.facebook.com';
const verdadero = (v) => /^(1|true|si|sí|on|yes)$/i.test(String(v ?? '').trim());
const numero = (v, porDefecto) => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? n : porDefecto;
};
const dormirReal = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** off | directo | respaldo | auto (auto = respaldo si hay reenvio activo y credenciales de Pagina). */
export function facebookModo(env = process.env) {
  const v = String(env.FB_PUBLICAR_DIRECTO ?? '').trim().toLowerCase();
  if (/^(respaldo|fallback|backup|failover|plan-?b)$/.test(v)) return 'respaldo';
  if (/^(1|true|si|sí|on|yes|directo|siempre)$/.test(v)) return 'directo';
  if (/^(0|false|no|off|nunca)$/.test(v)) return 'off';
  return 'auto';
}

export function ajustesRespaldo(env = process.env) {
  return {
    verificar: verdadero(env.FB_VERIFICAR_REENVIO),
    esperaSeg: numero(env.FB_REENVIO_ESPERA_SEG, 180),
    sondeoSeg: numero(env.FB_REENVIO_SONDEO_SEG, 20),
    trasIntentos: Math.max(1, Math.floor(numero(env.FB_RESPALDO_TRAS_INTENTOS, 1))),
  };
}

const huella = (t) => String(t ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[^\p{L}\p{N} ]/gu, '').trim();

export function leerConfigFacebook(env = process.env) {
  const pedida = String(env.FB_GRAPH_VERSION || env.IG_GRAPH_VERSION || 'v21.0').trim();
  const m = /^v(\d+)\.(\d+)$/.exec(pedida);
  const versionValida = Boolean(m) && Number(m[1]) >= VERSION_MINIMA;
  const modo = String(env.FB_PUBLISH_MODE || 'reels').trim().toLowerCase();
  const cfg = {
    token: String(env.FB_PAGE_ACCESS_TOKEN || '').trim(),
    pageId: String(env.FB_PAGE_ID || '').trim(),
    appSecret: String(env.META_APP_SECRET || '').trim(),
    version: versionValida ? pedida : 'v21.0',
    versionSolicitada: pedida,
    versionValida,
    modo: modo === 'videos' ? 'videos' : 'reels',
    modoPublicacion: facebookModo(env),
    directoForzado: facebookModo(env) === 'directo',
    timeoutPublicacionMs: numero(env.FB_PUBLISH_TIMEOUT_MIN, 10) * 60 * 1000,
    sondeoMinMs: numero(env.FB_POLL_MIN_SEG, 3) * 1000,
    sondeoMaxMs: numero(env.FB_POLL_MAX_SEG, 10) * 1000,
    timeoutHttpMs: numero(env.FB_HTTP_TIMEOUT_SEG, 60) * 1000,
  };
  cfg.faltan = [['FB_PAGE_ACCESS_TOKEN', cfg.token], ['FB_PAGE_ID', cfg.pageId]].filter(([, v]) => !v).map(([k]) => k);
  return cfg;
}

export function crearClienteFacebook(deps = {}) {
  const env = deps.env || process.env;
  const llamar = deps.fetch || globalThis.fetch;
  const dormir = deps.sleep || dormirReal;
  const reloj = deps.reloj || (() => Date.now());
  const cfg = () => leerConfigFacebook(env);
  const firma = (token, secreto) => crypto.createHmac('sha256', secreto).update(token).digest('hex');
  const secretos = (c) => [c.token, c.appSecret, c.appSecret && c.token ? firma(c.token, c.appSecret) : ''];

  function exigirConfig(c) {
    if (c.faltan.length) throw new ErrorFacebook('Falta configurar en Railway: ' + c.faltan.join(', '), { status: 500, codigo: 'SIN_CONFIG', detalle: c.faltan.join(',') });
    if (!c.versionValida) throw new ErrorFacebook('FB_GRAPH_VERSION debe ser v' + VERSION_MINIMA + '.0 o superior (recibido: ' + c.versionSolicitada + ').', { status: 500, codigo: 'VERSION_GRAPH' });
  }

  async function graph(ruta, { metodo = 'GET', params = {}, c = cfg() } = {}) {
    if (typeof llamar !== 'function') throw new ErrorFacebook('Este entorno no tiene fetch.', { codigo: 'SIN_FETCH' });
    const todos = { ...params, access_token: c.token };
    if (c.appSecret) todos.appsecret_proof = firma(c.token, c.appSecret);
    const cuerpo = new URLSearchParams();
    for (const [k, v] of Object.entries(todos)) if (v !== undefined && v !== null && v !== '') cuerpo.set(k, String(v));
    const url = BASE_GRAPH + '/' + c.version + ruta;
    let respuesta;
    try {
      respuesta = metodo === 'GET'
        ? await llamar(url + '?' + cuerpo.toString(), { method: 'GET', signal: AbortSignal.timeout(c.timeoutHttpMs) })
        : await llamar(url, { method: metodo, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: cuerpo.toString(), signal: AbortSignal.timeout(c.timeoutHttpMs) });
    } catch (error) {
      const msg = ocultarSecretos(error && error.message, secretos(c));
      throw new ErrorFacebook('No se pudo contactar con Meta: ' + msg, { status: 502, codigo: 'RED', transitorio: true, detalle: msg });
    }
    let json = null;
    try { json = await respuesta.json(); } catch { json = null; }
    if (!respuesta.ok || (json && json.error)) {
      const e = (json && json.error) || {};
      const clase = clasificarErrorGraph(respuesta.status, e);
      const msg = ocultarSecretos(e.error_user_msg || e.message || ('HTTP ' + respuesta.status), secretos(c));
      throw new ErrorFacebook('Facebook: ' + msg + (clase.codigo === 'APPSECRET_REQUERIDO' ? ' -> Define META_APP_SECRET en Railway.' : ''), {
        ...clase,
        detalle: ocultarSecretos(JSON.stringify({ code: e.code, subcode: e.error_subcode, tipo: e.type, fbtrace_id: e.fbtrace_id, http: respuesta.status }), secretos(c)),
      });
    }
    return json || {};
  }

  /** Paso 2 del Reel: Facebook descarga el mp4 desde la URL publica (rupload.facebook.com). */
  async function subirDesdeUrl(uploadUrl, videoUrl, c) {
    if (!/^https:\/\/[^\s]+$/i.test(String(uploadUrl || ''))) throw new ErrorFacebook('Facebook no devolvio una upload_url valida.', { status: 502, codigo: 'SIN_UPLOAD_URL', transitorio: true });
    let respuesta;
    try {
      respuesta = await llamar(uploadUrl, { method: 'POST', headers: { Authorization: 'OAuth ' + c.token, file_url: videoUrl }, signal: AbortSignal.timeout(c.timeoutHttpMs * 2) });
    } catch (error) {
      const msg = ocultarSecretos(error && error.message, secretos(c));
      throw new ErrorFacebook('No se pudo subir el video a Facebook: ' + msg, { status: 502, codigo: 'RED', transitorio: true, detalle: msg });
    }
    let json = null;
    try { json = await respuesta.json(); } catch { json = null; }
    if (!respuesta.ok || (json && (json.error || json.success === false))) {
      const e = (json && json.error) || {};
      const clase = clasificarErrorGraph(respuesta.status, e);
      const msg = ocultarSecretos(e.message || (json && json.debug_info && json.debug_info.message) || ('HTTP ' + respuesta.status), secretos(c));
      throw new ErrorFacebook('Facebook no pudo descargar el video: ' + msg, { ...clase, detalle: msg });
    }
  }

  /** Paso 2 alternativo del Reel: sube el mp4 LOCAL en binario (offset/file_size) a rupload.facebook.com. No depende de ninguna URL publica. */
  async function subirDesdeArchivo(uploadUrl, rutaVideo, c) {
    if (!/^https:\/\/[^\s]+$/i.test(String(uploadUrl || ''))) throw new ErrorFacebook('Facebook no devolvio una upload_url valida.', { status: 502, codigo: 'SIN_UPLOAD_URL', transitorio: true });
    const base = path.resolve(deps.clipsDir || configApp.clipsDir);
    const absoluta = path.resolve(String(rutaVideo || ''));
    const dentro = path.relative(base, absoluta);
    if (!dentro || dentro.startsWith('..') || path.isAbsolute(dentro)) throw new ErrorFacebook('El video no esta en la carpeta de clips.', { status: 400, codigo: 'VIDEO_FUERA_DE_CLIPS' });
    let datos;
    try { datos = await fs.readFile(absoluta); } catch (error) {
      throw new ErrorFacebook('No se pudo leer el video local (' + (error && error.code ? error.code : 'error') + ').', { status: 500, codigo: 'ARCHIVO_ILEGIBLE' });
    }
    if (!datos.length) throw new ErrorFacebook('El video local esta vacio.', { status: 400, codigo: 'ARCHIVO_VACIO' });
    let respuesta;
    try {
      respuesta = await llamar(uploadUrl, {
        method: 'POST',
        headers: { Authorization: 'OAuth ' + c.token, offset: '0', file_size: String(datos.length), 'content-type': 'application/octet-stream' },
        body: datos,
        signal: AbortSignal.timeout(Math.max(c.timeoutHttpMs * 5, 300000)),
      });
    } catch (error) {
      const msg = ocultarSecretos(error && error.message, secretos(c));
      throw new ErrorFacebook('No se pudo subir el video a Facebook: ' + msg, { status: 502, codigo: 'RED', transitorio: true, detalle: msg });
    }
    let json = null;
    try { json = await respuesta.json(); } catch { json = null; }
    if (!respuesta.ok || (json && (json.error || json.success === false))) {
      const e = (json && json.error) || {};
      const clase = clasificarErrorGraph(respuesta.status, e);
      const msg = ocultarSecretos(e.message || (json && json.debug_info && json.debug_info.message) || ('HTTP ' + respuesta.status), secretos(c));
      throw new ErrorFacebook('Facebook no pudo recibir el archivo: ' + msg, { ...clase, detalle: msg });
    }
  }

  /** FB_SUBIR_ARCHIVO=on: en modo reels se sube el archivo local en binario (ver cabecera). */
  const subirArchivoActivo = () => /^(1|true|si|sí|on|yes|archivo|siempre)$/i.test(String(env.FB_SUBIR_ARCHIVO ?? '').trim());

  const facebookConfigurado = () => { const c = cfg(); return c.faltan.length === 0 && c.versionValida; };

  /** Valida el token de Pagina SIN publicar: GET /{FB_PAGE_ID}?fields=id,name,link. Nunca lanza. */
  async function verifyFacebookConnection() {
    const c = cfg();
    try {
      exigirConfig(c);
      const p = await graph('/' + c.pageId, { params: { fields: 'id,name,link' }, c });
      if (String(p.id) !== c.pageId) throw new ErrorFacebook('El token responde por otra pagina (' + p.id + ') distinta de FB_PAGE_ID.', { status: 409, codigo: 'CUENTA_DISTINTA' });
      return { connected: true, id: String(p.id), name: p.name || null, link: p.link || null, modo: c.modo, graph_version: c.version, verificadoEn: new Date(reloj()).toISOString() };
    } catch (error) {
      const e = error instanceof AppError ? error : new ErrorFacebook(ocultarSecretos(error.message, secretos(c)), { codigo: 'ERROR' });
      return { connected: false, id: c.pageId || null, name: null, modo: c.modo, graph_version: c.version, error: { codigo: e.codigo, mensaje: e.message, transitorio: e.transitorio }, verificadoEn: new Date(reloj()).toISOString() };
    }
  }

  /** Espera (informativa) a que Facebook marque el Reel como listo. Nunca convierte un video ya publicado en error. */
  async function confirmarEstado(videoId, c) {
    const inicio = reloj();
    let espera = c.sondeoMinMs;
    for (;;) {
      try {
        const r = await graph('/' + videoId, { params: { fields: 'status' }, c });
        const estado = String((r.status && r.status.video_status) || '').toLowerCase();
        if (estado === 'ready') return { confirmado: true, estado };
        if (estado === 'error' || estado === 'expired') {
          throw new ErrorFacebook('Facebook no pudo procesar el video (' + estado + ').', { status: 422, codigo: 'MEDIA_INVALIDA', transitorio: false });
        }
      } catch (error) {
        if (error instanceof ErrorFacebook && error.codigo === 'MEDIA_INVALIDA') throw error;
        return { confirmado: false, estado: 'sin_confirmar' };   // fallo al consultar: el video ya esta enviado, no se reintenta
      }
      if (reloj() - inicio + espera > c.timeoutPublicacionMs) return { confirmado: false, estado: 'procesando' };
      await dormir(espera);
      espera = Math.min(c.sondeoMaxMs, Math.round(espera * 1.5));
    }
  }

  /**
   * ¿Llego a la Pagina el Reel que Instagram reenvio? Mira los ultimos videos/reels de la Pagina creados desde `desde` (ms).
   * Devuelve { estado: 'encontrado' | 'no_encontrado' | 'inconcluso', videoId?, permalink?, motivo? }.
   * 'inconcluso' = no se pudo leer la Pagina (permiso pages_read_engagement o error de red): NO se debe publicar de nuevo por eso.
   */
  async function verificarReenvio({ desde, caption = '' } = {}) {
    const c = cfg();
    exigirConfig(c);
    const corte = Number(desde) - 120000;      // margen por diferencia de relojes
    const marca = huella(caption).slice(0, 20);
    let consultas = 0;
    for (const ruta of ['/video_reels', '/videos']) {
      try {
        const r = await graph('/' + c.pageId + ruta, { params: { fields: 'id,created_time,description,permalink_url', limit: '10' }, c });
        consultas += 1;
        for (const v of Array.isArray(r.data) ? r.data : []) {
          const t = Date.parse(v.created_time);
          if (!Number.isFinite(t) || t < corte) continue;
          const d = huella(v.description);
          if (!marca || !d || d.includes(marca)) return { estado: 'encontrado', videoId: String(v.id), permalink: v.permalink_url || null };
        }
      } catch (error) {
        logger.warn('Facebook: no se pudo leer ' + ruta + ' de la Pagina', { codigo: error.codigo, mensaje: error.message });
      }
    }
    if (consultas === 0) return { estado: 'inconcluso', motivo: 'No se pudo leer los videos de la Pagina (revisa el permiso pages_read_engagement del token).' };
    return { estado: 'no_encontrado' };
  }

  /** Ultimos videos/reels de la Pagina (id, fecha, inicio de la descripcion): sirve para comprobar si el reenvio se ve por API. */
  async function videosRecientes() {
    const c = cfg();
    exigirConfig(c);
    const salida = { video_reels: null, videos: null };
    for (const [clave, ruta] of [['video_reels', '/video_reels'], ['videos', '/videos']]) {
      try {
        const r = await graph('/' + c.pageId + ruta, { params: { fields: 'id,created_time,description', limit: '10' }, c });
        salida[clave] = (Array.isArray(r.data) ? r.data : []).map((v) => ({ id: String(v.id), creado: v.created_time || null, descripcion: String(v.description || '').slice(0, 60) }));
      } catch (error) {
        salida[clave] = { error: error.codigo || 'ERROR', mensaje: error.message };
      }
    }
    return salida;
  }

  /**
   * Publica un Reel/video en la Pagina.
   * @returns {Promise<{ok:true, videoId:string|null, permalink:string|null, modo:string, confirmado:boolean, estado:string, segundos:number}>}
   */
  async function publishFacebookReel({ videoUrl, rutaVideo, caption = '', titulo = '', onProgreso } = {}) {
    const c = cfg();
    exigirConfig(c);
    const porArchivo = Boolean(rutaVideo) && c.modo !== 'videos' && subirArchivoActivo();
    if (!porArchivo && !/^https:\/\/[^\s]+$/i.test(String(videoUrl || ''))) throw new ErrorFacebook('videoUrl debe ser una URL https publica del .mp4.', { status: 400, codigo: 'URL_INVALIDA' });
    const t0 = reloj();
    const descripcion = prepararCaption(caption, 5000);
    let videoId = null;

    if (c.modo === 'videos') {
      if (onProgreso) onProgreso({ fase: 'publicando' });
      const r = await graph('/' + c.pageId + '/videos', { metodo: 'POST', c, params: { file_url: videoUrl, description: descripcion, title: String(titulo || '').slice(0, 100), published: 'true' } });
      videoId = r.id ? String(r.id) : null;
      // Aceptado: ya esta en Facebook. Solo se confirma, sin lanzar errores que provoquen otro intento.
      const est = videoId ? await confirmarEstado(videoId, c).catch(() => ({ confirmado: false, estado: 'sin_confirmar' })) : { confirmado: false, estado: 'sin_confirmar' };
      return cerrar(videoId, c, est, t0);
    }

    // Paso 1: sesion de subida del Reel
    if (onProgreso) onProgreso({ fase: 'creando_sesion' });
    const inicio = await graph('/' + c.pageId + '/video_reels', { metodo: 'POST', c, params: { upload_phase: 'start' } });
    videoId = String(inicio.video_id || '');
    if (!videoId) throw new ErrorFacebook('Facebook no devolvio el video_id del Reel.', { status: 502, codigo: 'SIN_VIDEO_ID', transitorio: true });
    // Paso 2: Facebook descarga el mp4 por URL, o se sube el archivo local en binario (FB_SUBIR_ARCHIVO=on)
    if (onProgreso) onProgreso({ fase: 'subiendo' });
    if (porArchivo) await subirDesdeArchivo(inicio.upload_url, rutaVideo, c);
    else await subirDesdeUrl(inicio.upload_url, videoUrl, c);
    // Paso 3: publicar (desde aqui el Reel ya esta enviado)
    if (onProgreso) onProgreso({ fase: 'publicando' });
    await graph('/' + c.pageId + '/video_reels', { metodo: 'POST', c, params: { upload_phase: 'finish', video_id: videoId, video_state: 'PUBLISHED', description: descripcion } });
    if (onProgreso) onProgreso({ fase: 'procesando' });
    // Si Facebook responde MEDIA_INVALIDA tras el finish, el video fue rechazado (no se publico): es seguro reintentar con otro envio.
    const est = await confirmarEstado(videoId, c);
    return cerrar(videoId, c, est, t0);
  }

  async function cerrar(videoId, c, est, t0) {
    let permalink = null;
    if (videoId) {
      try { permalink = (await graph('/' + videoId, { params: { fields: 'permalink_url' }, c })).permalink_url || null; } catch { /* informativo */ }
      if (permalink && permalink.startsWith('/')) permalink = 'https://www.facebook.com' + permalink;
    }
    const segundos = Math.round((reloj() - t0) / 1000);
    logger.info('Facebook: video publicado en la Pagina', { videoId, modo: c.modo, confirmado: est.confirmado, segundos });
    return { ok: true, videoId, permalink, modo: c.modo, confirmado: est.confirmado, estado: est.estado, segundos };
  }

  /**
   * Solo lectura: ¿el video/Reel existe en la Pagina y en que estado esta? GET /{videoId}?fields=id,status,permalink_url,created_time.
   * Nunca lanza. { estado: 'encontrado' | 'no_encontrado' | 'inconcluso', videoStatus?: 'ready'|'processing'|'error'|..., permalink?, creadoEn?, motivo? }
   */
  async function verificarPublicacion({ videoId } = {}) {
    const id = String(videoId || '').trim();
    if (!/^\d{5,32}$/.test(id)) return { estado: 'inconcluso', motivo: 'Sin id de video que consultar.' };
    const c = cfg();
    try {
      exigirConfig(c);
      const r = await graph('/' + id, { params: { fields: 'id,status,permalink_url,created_time' }, c });
      if (!r.id) return { estado: 'no_encontrado', videoId: id, motivo: 'Facebook respondio sin el video.' };
      let permalink = r.permalink_url || null;
      if (permalink && permalink.startsWith('/')) permalink = 'https://www.facebook.com' + permalink;
      return { estado: 'encontrado', videoId: String(r.id), videoStatus: String((r.status && r.status.video_status) || '').toLowerCase() || null, permalink, creadoEn: r.created_time || null };
    } catch (error) {
      if (esObjetoInexistente(error)) return { estado: 'no_encontrado', videoId: id, motivo: String(error.message).slice(0, 200), codigo: error.codigo };
      return { estado: 'inconcluso', motivo: String(error.message || 'error').slice(0, 200), codigo: error.codigo || 'ERROR' };
    }
  }

  return { verifyFacebookConnection, publishFacebookReel, subirArchivoActivo, verificarReenvio, verificarPublicacion, videosRecientes, facebookConfigurado, graph };
}

const cliente = crearClienteFacebook();
export const verifyFacebookConnection = cliente.verifyFacebookConnection;
export const publishFacebookReel = cliente.publishFacebookReel;
export const verificarReenvio = cliente.verificarReenvio;
export const verificarPublicacionFacebook = cliente.verificarPublicacion;
export const videosRecientes = cliente.videosRecientes;
export const facebookConfigurado = cliente.facebookConfigurado;
/** FB_PUBLICAR_DIRECTO=on/directo: publicar SIEMPRE directo en la Pagina aunque Instagram ya la alimente por reenvio. */
export const facebookDirectoForzado = () => facebookModo() === 'directo';

export default cliente;
