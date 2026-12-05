import fs from 'node:fs/promises';
import { existsSync as existeArchivoSync } from "node:fs";
import path from 'node:path';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';
import { run, stderrCompleto } from '../utils/run.js';
import { analizarCortes, filtroSplit, xRostro } from './sujeto.js';
import { contextoTrabajo } from '../contexto-trabajo.js';
import { sanearAjustes, filtroImagen, filtroVelocidadVideo, filtroAudio } from '../ajustes.js';
import { rutaLogo } from '../logos.js';

const MODOS = new Set(['recorte', 'blur']);
const RUTA_SEGURA = /^[A-Za-z0-9_\/.\-]+$/;
const ANCHO = 1080;
const ALTO = 1920;

// Solo presets ligeros de x264: la instancia de Railway no tiene GPU y comparte CPU con whisper y el seguimiento de rostros.
const PRESETS_LIGEROS = ['ultrafast', 'superfast', 'veryfast', 'faster'];
let avisoPreset = false;

/** Devuelve el preset pedido si es ligero; cualquier otro (medium, slow...) se baja a veryfast. */
export function presetLigero(valor) {
  const preset = String(valor || '').trim().toLowerCase();
  if (PRESETS_LIGEROS.includes(preset)) return preset;
  if (!avisoPreset) {
    avisoPreset = true;
    logger.warn('VIDEO_PRESET demasiado pesado para CPU compartida: se usa veryfast', { pedido: valor });
  }
  return 'veryfast';
}

let avisoLogoEmitido = false;

// Caracteres que puede llevar una ruta (Windows incluido: letras con tilde, espacios, parentesis) SIN poder alterar el filtro.
const RUTA_SEGURA_AMPLIA = /^[\p{L}\p{N}_ \/.\-()~]*$/u;

/**
 * Ruta lista para `ass=filename=...` / `fontsdir=...` dentro del filtergraph.
 *  - Rutas simples (Linux/Railway): se devuelven tal cual (comportamiento de siempre).
 *  - Rutas de Windows (`C:\Users\Juan Perez\...`) o con espacios: barras normales, `C:` escapado como `C\:` y todo entre comillas simples.
 *  - Cualquier otro caracter (comillas, comas, `;`, corchetes, `=`...) se rechaza: la ruta nunca puede inyectar filtros.
 */
export function rutaParaFiltro(ruta) {
  const texto = String(ruta);
  if (RUTA_SEGURA.test(texto)) return texto;
  const normal = texto.replace(/\\/g, '/');
  const sinUnidad = normal.replace(/^[A-Za-z]:/, '');
  if (!RUTA_SEGURA_AMPLIA.test(sinUnidad)) {
    throw new Error('Ruta no permitida en el filtro de subtitulos: ' + texto);
  }
  return "'" + normal.replace(/^([A-Za-z]):/, '$1\\:') + "'";
}

async function existe(ruta) {
  try {
    await fs.access(ruta);
    return true;
  } catch {
    return false;
  }
}

/** Devuelve la ruta del logo a estampar, o null si no hay logo (desactivado o archivo ausente). */
async function resolverLogo(opcion, opts = {}) {
  if (opts && (opts.sinMarcaClipLab || opts.promoDirecta || opts.tieneLogoPropio)) return null;
  if (opcion === false) return null;
  if (opcion === undefined && !config.logoEnabled) return null;

  const ruta = typeof opcion === 'string' ? opcion : config.logoPath;
  if (await existe(ruta)) return ruta;

  if (!avisoLogoEmitido) {
    avisoLogoEmitido = true;
    logger.warn('Logo no encontrado: los clips se generan sin marca de agua', { ruta });
  }
  return null;
}

function posicionLogo(posicion, margen) {
  const m = String(margen);
  const x = posicion.endsWith('left') ? m : 'W-w-' + m;
  const y = posicion.startsWith('top') ? m : 'H-h-' + m;
  return x + ':' + y;
}

// Cadena de etapas: base (9:16) -> espejo/color -> logo -> logo propio -> subtitulos -> velocidad. La ultima se llama [v].
// Espejo y color van ANTES del logo y los subtitulos (el texto nunca sale al reves); la velocidad va al final
// (subtitulos y logos ya estan pintados en los cuadros, asi que siguen sincronizados).
function construirFiltro({ modo, subtitulos, fontsDir, logo, cortes, imagen = '', logoPropio = null, velocidad = '', audio = '' }) {
  const salidas = ['base'];
  if (imagen) salidas.push('ajuste');
  if (logo) salidas.push('marca');
  if (logoPropio) salidas.push('propio');
  if (subtitulos) salidas.push('subs');
  if (velocidad) salidas.push('vel');
  salidas[salidas.length - 1] = 'v';

  let n = 0;
  const salida = () => '[' + salidas[n] + ']';
  const entrada = () => '[' + salidas[n - 1] + ']';
  const partes = [];

  if (cortes && cortes.length > 0) {
    // Edicion con ritmo: cada tramo se recorta, se encuadra (medio o cerrado) y todo se concatena.
    const etiquetas = [];
    cortes.forEach((c, i) => {
      const t = 'start=' + c.desde.toFixed(3) + ':end=' + c.hasta.toFixed(3);
      const zoom = modo === 'recorte' && c.plano === 'cerrado' ? config.punchZoom : 1;
      const w = Math.round((ANCHO * zoom) / 2) * 2;
      const h = Math.round((ALTO * zoom) / 2) * 2;
      let video = '[0:v]trim=' + t + ',setpts=PTS-STARTPTS,';
      if (false && c.sujeto && c.sujeto.split) {
        video += filtroSplit(i, c.sujeto, ANCHO, ALTO);
      } else if (modo === 'blur') {
        video += 'split=2[a' + i + '][b' + i + '];' +
          '[a' + i + ']scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=6:2,scale=' + ANCHO + ':' + ALTO + '[f' + i + '];' +
          '[b' + i + ']scale=w=' + ANCHO + ':h=' + ALTO + ':force_original_aspect_ratio=decrease:force_divisible_by=2[g' + i + '];' +
          '[f' + i + '][g' + i + ']overlay=(W-w)/2:(H-h)/2,setsar=1[v' + i + ']';
      } else {
        video += 'scale=' + w + ':' + h + ':force_original_aspect_ratio=increase,' +
          'crop=' + ANCHO + ':' + ALTO + ':' + xRostro(c.sujeto) + ':(in_h-out_h)/2,setsar=1[v' + i + ']';
      }
      partes.push(video);
      partes.push('[0:a]atrim=' + t + ',asetpts=PTS-STARTPTS,afade=t=in:d=0.02,afade=t=out:st=' + Math.max(0, c.hasta - c.desde - 0.02).toFixed(3) + ':d=0.02[a' + i + 'x]');
      etiquetas.push('[v' + i + '][a' + i + 'x]');
    });
    partes.push(etiquetas.join('') + 'concat=n=' + cortes.length + ':v=1:a=1' + salida() + '[audio]');
    if (audio) partes.push('[audio]' + audio + '[audiof]');
  } else if (modo === 'blur') {
    partes.push('[0:v]split=2[a][b]');
    partes.push('[a]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=6:2,scale=' + ANCHO + ':' + ALTO + '[fondo]');
    partes.push('[b]scale=w=' + ANCHO + ':h=' + ALTO + ':force_original_aspect_ratio=decrease:force_divisible_by=2[frente]');
    partes.push('[fondo][frente]overlay=(W-w)/2:(H-h)/2,setsar=1' + salida());
  } else {
    // Filtro 9:16 centrado EXACTO del plan maestro (escala hasta cubrir el lienzo y recorta al centro).
    partes.push(
      '[0:v]scale=' + ANCHO + ':' + ALTO + ':force_original_aspect_ratio=increase,' +
      'crop=' + ANCHO + ':' + ALTO + ':(in_w-out_w)/2:(in_h-out_h)/2,setsar=1' + salida()
    );
  }

  if (imagen) {
    n++;
    partes.push(entrada() + imagen + salida());
  }

  if (logo) {
    n++;
    // BLINDAJE_MARCA_AGUA: evitar opacidad demasiado baja o bordes extremos fáciles de recortar
  const safeOpacity = typeof config.logoOpacity === 'number' && Number.isFinite(config.logoOpacity)
    ? Math.max(0.75, Math.min(1, config.logoOpacity))
    : 0.85;
  const safeMargin = typeof config.logoMargin === 'number' && Number.isFinite(config.logoMargin)
    ? Math.max(18, config.logoMargin)
    : 24;
  let marca = '[1:v]scale=' + config.logoWidth + ':-2,format=rgba';
    if (safeOpacity < 1) marca += ',colorchannelmixer=aa=' + safeOpacity;
    partes.push(marca + '[logo]');
    partes.push(entrada() + '[logo]overlay=' + posicionLogo(config.logoPosition, safeMargin) + ':format=auto' + salida());
  }

  if (logoPropio) {
    n++;
    const ancho = Math.round((ANCHO * logoPropio.escala) / 2) * 2;
    partes.push('[' + logoPropio.indice + ':v]scale=' + ancho + ':-2,format=rgba[propio]');
    // Centro (x, y) en fraccion del cuadro, sin salirse de el: las comas van dentro de comillas simples del filtro.
    const px = 'min(max(0,' + logoPropio.x + '*W-w/2),W-w)';
    const py = 'min(max(0,' + logoPropio.y + '*H-h/2),H-h)';
    if (logoPropio && logoPropio.movimiento) {
    const mov = logoPropio.movimiento;
    const xExpr = mov.offsetX ? ("(" + px + ")+(" + mov.offsetX + ")") : px;
    const yExpr = mov.offsetY ? ("(" + py + ")+(" + mov.offsetY + ")") : py;
    const tagLogo = mov.filtroPreOverlay ? "[propio_mov]" : "[propio]";
    if (mov.filtroPreOverlay) {
      partes.push("[propio]" + mov.filtroPreOverlay + tagLogo);
    }
    partes.push(entrada() + tagLogo + "overlay=x='" + xExpr + "':y='" + yExpr + "':format=auto" + salida());
  } else {
    partes.push(entrada() + "[propio]overlay=x='" + px + "':y='" + py + "':format=auto" + salida());
  }
  }

  if (subtitulos) {
    n++;
    let filtro = entrada() + 'ass=filename=' + rutaParaFiltro(subtitulos);
    if (fontsDir) filtro += ':fontsdir=' + rutaParaFiltro(fontsDir);
    partes.push(filtro + salida());
  }

  if (velocidad) {
    n++;
    partes.push(entrada() + velocidad + salida());
  }

  return partes.join(';');
}

/** Mide el archivo ya renderizado para devolver metadatos reales (no los pedidos). */
async function medirSalida(ruta) {
  try {
    const { stdout } = await run(config.ffprobePath, [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height', '-show_entries', 'format=duration',
      '-of', 'json', ruta,
    ], { timeoutMs: 30 * 1000 });
    const datos = JSON.parse(stdout);
    const video = (datos.streams && datos.streams[0]) || {};
    const duracion = Number(datos.format && datos.format.duration);
    return {
      ancho: Number(video.width) || null,
      alto: Number(video.height) || null,
      duracion: Number.isFinite(duracion) && duracion > 0 ? Math.round(duracion * 100) / 100 : null,
    };
  } catch (error) {
    logger.warn('No se pudo medir el clip con ffprobe', { mensaje: error.message });
    return {};
  }
}

export async function renderizarClip(opciones) {
  const { entrada, salida, inicio = 0, duracion, subtitulos = null, modo = 'recorte', onProgreso, signal, logo: opcionLogo, cortes = null, ajustes: opcionAjustes, duracionExacta = null, audioNarracionSerie = null } = opciones;

  const desde = Number(inicio);
  const largo = Math.min(Number(duracion), config.maxClipSeconds);
  // Ajustes del clip (velocidad, tono, color, encuadre, espejo, logo propio): los del llamador o, si no hay, los del trabajo en curso.
  const ajustes = sanearAjustes(opcionAjustes !== undefined ? opcionAjustes : (contextoTrabajo.getStore() || {}).ajustes);
  const velocidadAj = ajustes ? ajustes.velocidad : 1;
  const largoSalida = (cortes && cortes.length > 0 ? cortes.reduce((suma, c) => suma + (c.hasta - c.desde), 0) : largo) / velocidadAj;
  // Duracion exacta (series de 60 s): si el contenido es mas corto, el ultimo cuadro se mantiene y el audio se completa con silencio.
  const exacta = Number(duracionExacta) > 0 && velocidadAj === 1 ? Number(duracionExacta) : null;
  const relleno = exacta && exacta > largoSalida ? exacta - largoSalida : 0;
  const salidaTotal = exacta || largoSalida;

  if (!Number.isFinite(desde) || desde < 0) throw new Error('Inicio de clip invalido');
  if (!Number.isFinite(largo) || largo <= 0) throw new Error('Duracion de clip invalida');
  if (!MODOS.has(modo)) throw new Error('Modo de render invalido: ' + modo);
  if (!(await existe(entrada))) throw new Error('No existe el video de entrada');

  await fs.mkdir(path.dirname(salida), { recursive: true });

  const rutaAss = subtitulos ? path.resolve(subtitulos) : null;
  const fontsDir = (await existe(config.fontsDir)) ? path.resolve(config.fontsDir) : null;
  const logo = await resolverLogo(opcionLogo, { sinMarcaClipLab: Boolean(opciones.sinMarcaClipLab || opciones.promoDirecta), promoDirecta: Boolean(opciones.promoDirecta), tieneLogoPropio: Boolean(ajustes && ajustes.logo) });
  const logoOmitido = opcionLogo === undefined && config.logoEnabled && !logo;
  // Encuadre manual (centrado o plano amplio): no se mide ni sigue el rostro; "amplio" fuerza el fondo desenfocado.
  const sinSeguimiento = Boolean(ajustes && ajustes.encuadre !== 'auto' && cortes && cortes.length > 0);
  const cortesRostro = await analizarCortes(entrada, sinSeguimiento ? cortes.map((c) => ({ ...c, sujeto: null })) : cortes, desde);
  const modoFinal = ajustes && ajustes.encuadre === 'amplio' ? 'blur' : modo;

  function construirFiltroLogoMovimiento(logoCfg = {}, duracionClip = 0) {
  const efecto = String(logoCfg.efecto || logoCfg.entrada || "deslizar").toLowerCase();
  const trans = Math.max(0.1, Math.min(3, Number(logoCfg.trans ?? logoCfg.transicion ?? 0.45) || 0.45));
  const seg = Math.max(0.5, Number(logoCfg.seg ?? logoCfg.segundosCierre ?? 4) || 4);
  const inicioCierre = duracionClip > seg ? Math.max(0, duracionClip - seg) : 0;

  if (efecto === "fade") {
    const filtros = [];
    filtros.push(`fade=t=in:st=0:d=${trans.toFixed(2)}:alpha=1`);
    if (duracionClip > trans) {
      const fadeOutStart = Math.max(0, duracionClip - trans);
      filtros.push(`fade=t=out:st=${fadeOutStart.toFixed(2)}:d=${trans.toFixed(2)}:alpha=1`);
    }
    return {
      filtroPreOverlay: filtros.join(","),
      offsetX: null,
      offsetY: null,
      inicioCierre,
      trans
    };
  }

  if (efecto === "deslizar") {
    return {
      filtroPreOverlay: null,
      offsetX: `if(lt(t,${trans.toFixed(2)}), -w*(1-(t/${trans.toFixed(2)})), 0)`,
      offsetY: null,
      inicioCierre,
      trans
    };
  }

  return {
    filtroPreOverlay: null,
    offsetX: null,
    offsetY: null,
    inicioCierre,
    trans
  };
}

let logoPropio = null;
  if (ajustes && ajustes.logo) {
    const ruta = (await rutaLogo(ajustes.logo.id, ajustes.logo.recorteFondo)) || (await rutaLogo(ajustes.logo.id, false));
    if (ruta) logoPropio = { ...ajustes.logo, ruta, indice: logo ? 2 : 1, movimiento: construirFiltroLogoMovimiento(ajustes.logo, salidaTotal) };
    else logger.warn('Logo propio no encontrado: el clip sale sin el', { id: ajustes.logo.id });
  }
  const audioAj = filtroAudio(ajustes);
  const filtro = construirFiltro({
    modo: modoFinal, subtitulos: rutaAss, fontsDir, logo, cortes: cortesRostro,
    imagen: filtroImagen(ajustes), logoPropio, velocidad: filtroVelocidadVideo(ajustes), audio: cortes && cortes.length > 0 ? audioAj : '',
  });
  const hayCortes = Boolean(cortes && cortes.length > 0);
  let filtroFinal = filtro;
  let mapaVideo = '[v]';
  let mapaAudio = hayCortes ? (audioAj ? '[audiof]' : '[audio]') : '0:a:0?';
  let filtroAudioSimple = hayCortes ? '' : audioAj;
  if (relleno > 0) {
    const extra = (relleno + 1).toFixed(3);   // 1 s de sobra: el -t final recorta al valor exacto
    filtroFinal += ';[v]tpad=stop_mode=clone:stop_duration=' + extra + '[vrell]';
    mapaVideo = '[vrell]';
    if (hayCortes) {
      filtroFinal += ';' + mapaAudio + 'apad=pad_dur=' + extra + '[arell]';
      mapaAudio = '[arell]';
    } else {
      filtroAudioSimple = [audioAj, 'apad=pad_dur=' + extra].filter(Boolean).join(',');
    }
  }
  const hilos = String(config.cpuThreads);
  const preset = presetLigero(config.videoPreset);

  // Orden importante: -ss/-i del video, luego -i del logo y despues las opciones de salida (-t, -map...).
  const tieneNarracionSerie = Boolean(audioNarracionSerie && (await existe(audioNarracionSerie)));
const idxNarracion = 1 + (logo ? 1 : 0) + (logoPropio ? 1 : 0);

let filtroFinalConVoz = filtroFinal;
let mapaAudioConVoz = mapaAudio;
let filtroAudioSimpleConVoz = filtroAudioSimple;

if (tieneNarracionSerie) {
  const fuenteBaseAudio = mapaAudio === '0:a:0?' ? '[0:a:0]' : mapaAudio;
  const cadenaVoz = `[${idxNarracion}:a]aresample=44100,volume=1.15[voz_serie]`;
  const cadenaMezcla = `${fuenteBaseAudio}[voz_serie]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[a_serie_mix]`;

  if (filtroAudioSimpleConVoz) {
    filtroFinalConVoz = `${filtroFinalConVoz ? filtroFinalConVoz + ';' : ''}${filtroAudioSimpleConVoz}[a_base_aj];${cadenaVoz};[${'a_base_aj'}][voz_serie]amix=inputs=2:duration=first:dropout_transition=2:normalize=0[a_serie_mix]`;
    filtroAudioSimpleConVoz = '';
  } else {
    filtroFinalConVoz = `${filtroFinalConVoz ? filtroFinalConVoz + ';' : ''}${cadenaVoz};${cadenaMezcla}`;
  }
  mapaAudioConVoz = '[a_serie_mix]';
}

const args = [
    '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y',
    '-ss', String(desde), '-i', entrada,
    ...(logo ? ['-i', logo] : []),
    ...(logoPropio ? ['-i', logoPropio.ruta] : []),
    ...(tieneNarracionSerie ? ['-i', audioNarracionSerie] : []),
    '-t', String(exacta || (velocidadAj === 1 ? largo : largoSalida)),   // con velocidad se corta en la duracion real de salida (sin cola de video sin audio)
    '-filter_complex', filtroFinalConVoz,
    '-map', mapaVideo, '-map', mapaAudioConVoz,
    ...(filtroAudioSimpleConVoz ? ['-af', filtroAudioSimpleConVoz] : []),
    '-c:v', 'libx264', '-preset', preset, '-crf', String(config.videoCrf),
    '-maxrate', '5000k', '-bufsize', '10000k',
    '-pix_fmt', 'yuv420p', '-fpsmax', '30',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-ar', '44100',
    '-threads', hilos, '-filter_complex_threads', hilos,
    '-map_metadata', '-1', '-movflags', '+faststart',
    salida,
  ];

  let ultimo = -1;
  const alLinea = (linea) => {
    const coincidencia = /^out_time_(?:us|ms)=(\d+)$/.exec(linea);
    if (!coincidencia || !onProgreso) return;
    const fraccion = Math.min(1, Number(coincidencia[1]) / 1e6 / salidaTotal);
    if (fraccion - ultimo >= 0.02) {
      ultimo = fraccion;
      onProgreso(fraccion);
    }
  };

  try {
    await run(config.ffmpegPath, args, {
      timeoutMs: 15 * 60 * 1000,
      signal,
      onStdoutLine: alLinea,
    });
  } catch (error) {
    await fs.rm(salida, { force: true });
    const detalle = String(error.stderr || '').trim().split('\n').filter(Boolean).pop();
    const fallo = new Error('Fallo el render: ' + (detalle || error.message));
    fallo.detalle = stderrCompleto(error.stderr) || error.message;
    throw fallo;
  }

  const bannerFinalSeg = Number(process.env.BANNER_FINAL_SEG || 0);
  const bannerFinalRuta = process.env.BANNER_FINAL_RUTA || (process.env.BANNER_FINAL_SOLO_PROPIO === "true" && logoPropio ? logoPropio.ruta : "");
  const bannerInicioRuta = process.env.BANNER_INICIO_RUTA || "";
  const bannerInicioSeg = Number(process.env.BANNER_INICIO_SEG || 2.5);
  const bannerMedioRuta = process.env.BANNER_MEDIO_RUTA || "";
  const bannerMedioInicio = Number(process.env.BANNER_MEDIO_INICIO || 3);
  const bannerMedioDur = Number(process.env.BANNER_MEDIO_DUR || 4);

  const resolverCoords = (pos, margen) => {
    const pLow = String(pos || "abajo").toLowerCase();
    if (pLow === "arriba") return { x: "(W-w)/2", y: String(margen), top: true };
    if (pLow === "arriba-der") return { x: `W-w-${margen}`, y: String(margen), top: true };
    if (pLow === "arriba-izq") return { x: String(margen), y: String(margen), top: true };
    if (pLow === "centro") return { x: "(W-w)/2", y: "(H-h)/2", top: false };
    if (pLow === "abajo-der") return { x: `W-w-${margen}`, y: `H-h-${margen}`, top: false };
    if (pLow === "abajo-izq") return { x: String(margen), y: `H-h-${margen}`, top: false };
    return { x: "(W-w)/2", y: `H-h-${margen}`, top: false };
  };

  const aplicarCapaTiempo = async ({ ruta, tStart, tEnd, anchoPct, pos, margen, efecto, transSeg }) => {
    await fs.access(ruta);
    const durVentana = Math.max(0.2, tEnd - tStart);
    const dT = Math.min(Math.max(0.05, transSeg), durVentana / 2.5);
    const tOutStart = Math.max(tStart, tEnd - dT);
    const { x, y, top } = resolverCoords(pos, margen);
    const escalaW = Math.round((ANCHO * Math.min(0.98, Math.max(0.15, anchoPct))) / 2) * 2;
    const esAnim = /\.(gif|webp|mp4|mov|webm)$/i.test(ruta);
    const ef = String(efecto || "ninguno").toLowerCase();

    let pre = "";
    let ov = `overlay=x=${x}:y=${y}:enable='between(t,${tStart.toFixed(2)},${tEnd.toFixed(2)})':shortest=1`;
    if (ef === "fade") {
      pre = `,fade=t=in:st=${tStart.toFixed(2)}:d=${dT.toFixed(2)}:alpha=1,fade=t=out:st=${tOutStart.toFixed(2)}:d=${dT.toFixed(2)}:alpha=1`;
    } else if (ef === "deslizar") {
      const yAnim = top
        ? `if(lt(t,${(tStart + dT).toFixed(2)}),-h+((${y})+h)*((t-${tStart.toFixed(2)})/${dT.toFixed(2)}),if(gt(t,${tOutStart.toFixed(2)}),(${y})-(((${y})+h)*((t-${tOutStart.toFixed(2)})/${dT.toFixed(2)})),${y}))`
        : `if(lt(t,${(tStart + dT).toFixed(2)}),H-(H-(${y}))*((t-${tStart.toFixed(2)})/${dT.toFixed(2)}),if(gt(t,${tOutStart.toFixed(2)}),(${y})+(H-(${y}))*((t-${tOutStart.toFixed(2)})/${dT.toFixed(2)}),${y}))`;
      ov = `overlay=x=${x}:y='${yAnim}':enable='between(t,${tStart.toFixed(2)},${tEnd.toFixed(2)})':shortest=1`;
    }

    const tmpOut = salida + ".capa.mp4";
    const ffArgs = [
      "-y",
      "-i", salida,
      ...(esAnim ? ["-stream_loop", "-1", "-i", ruta] : ["-loop", "1", "-i", ruta]),
      "-filter_complex",
      `[1:v]scale=${escalaW}:-2,format=rgba${pre}[bnr];[0:v][bnr]${ov},format=yuv420p[vout]`,
      "-map", "[vout]",
      "-map", "0:a?",
      "-c:v", "libx264",
      "-preset", preset,
      "-crf", "22",
      "-c:a", "copy",
      "-movflags", "+faststart",
      tmpOut,
    ];
    await run(config.ffmpegPath, ffArgs, { timeoutMs: 180 * 1000 });
    await fs.rename(tmpOut, salida);
  };

  
  // Banner CTA propio arriba (sin tapar titulos) si no hay banner de inicio configurado
  if (!bannerInicioRuta && process.env.CTA_BANNER_AUTO !== "0") {
    try {
      const rutaCta = "assets/cta-banner.png";
      if (existeArchivoSync(rutaCta)) {
        const mCta = await medirSalida(salida);
        const dCta = Number(mCta.duracion || salidaTotal || 0);
        const durCta = Math.min(dCta, Number(process.env.CTA_BANNER_SEG || 8));
        if (durCta > 0) {
          await aplicarCapaTiempo({
            ruta: rutaCta,
            tStart: 0,
            tEnd: durCta,
            anchoPct: Number(process.env.CTA_BANNER_ANCHO_PCT || 0.86),
            pos: process.env.CTA_BANNER_POS || "arriba-izq",
            margen: Number(process.env.CTA_BANNER_MARGEN || 36),
            efecto: process.env.CTA_BANNER_EFECTO || "fade",
            transSeg: Number(process.env.CTA_BANNER_TRANS_SEG || 0.3),
          });
        }
      }
    } catch (e) {
      await fs.rm(salida + ".capa.mp4", { force: true }).catch(() => {});
      logger.warn("No se pudo aplicar banner CTA automatico, se conserva clip", { error: e.message });
    }
  }

if (bannerInicioRuta && bannerInicioSeg > 0) {
    try {
      const m0 = await medirSalida(salida);
      const d0 = Number(m0.duracion || salidaTotal || 0);
      await aplicarCapaTiempo({
        ruta: bannerInicioRuta,
        tStart: 0,
        tEnd: Math.min(d0, bannerInicioSeg),
        anchoPct: Number(process.env.BANNER_INICIO_ANCHO_PCT || 0.45),
        pos: process.env.BANNER_INICIO_POS || "arriba-izq",
        margen: Number(process.env.BANNER_INICIO_MARGEN || 50),
        efecto: process.env.BANNER_INICIO_EFECTO || "fade",
        transSeg: Number(process.env.BANNER_INICIO_TRANS_SEG || 0.35),
      });
    } catch (e) {
      await fs.rm(salida + ".capa.mp4", { force: true }).catch(() => {});
      logger.warn("No se pudo aplicar banner de inicio", { error: e.message });
    }
  }

  if (bannerMedioRuta && bannerMedioDur > 0) {
    try {
      const m1 = await medirSalida(salida);
      const d1 = Number(m1.duracion || salidaTotal || 0);
      const tIni = Math.max(0, Math.min(bannerMedioInicio, Math.max(0, d1 - 0.5)));
      const tFin = Math.min(d1, tIni + bannerMedioDur);
      if (tFin > tIni) {
        await aplicarCapaTiempo({
          ruta: bannerMedioRuta,
          tStart: tIni,
          tEnd: tFin,
          anchoPct: Number(process.env.BANNER_MEDIO_ANCHO_PCT || 0.36),
          pos: process.env.BANNER_MEDIO_POS || "abajo-der",
          margen: Number(process.env.BANNER_MEDIO_MARGEN || 60),
          efecto: process.env.BANNER_MEDIO_EFECTO || "fade",
          transSeg: Number(process.env.BANNER_MEDIO_TRANS_SEG || 0.35),
        });
      }
    } catch (e) {
      await fs.rm(salida + ".capa.mp4", { force: true }).catch(() => {});
      logger.warn("No se pudo aplicar banner medio/durante", { error: e.message });
    }
  }

  if (bannerFinalSeg > 0 && bannerFinalRuta) {
    try {
      const m2 = await medirSalida(salida);
      const d2 = Number(m2.duracion || salidaTotal || 0);
      const segEf = Math.min(bannerFinalSeg, Math.max(0.5, d2));
      await aplicarCapaTiempo({
        ruta: bannerFinalRuta,
        tStart: Math.max(0, d2 - segEf),
        tEnd: d2,
        anchoPct: Number(process.env.BANNER_FINAL_ANCHO_PCT || 0.92),
        pos: process.env.BANNER_FINAL_POS || "abajo",
        margen: Number(process.env.BANNER_FINAL_MARGEN || 70),
        efecto: process.env.BANNER_FINAL_EFECTO || "deslizar",
        transSeg: Number(process.env.BANNER_FINAL_TRANS_SEG || 0.45),
      });
    } catch (e) {
      await fs.rm(salida + ".capa.mp4", { force: true }).catch(() => {});
      logger.warn("No se pudo aplicar banner final, se conserva clip base", { error: e.message });
    }
  }

  if (onProgreso) onProgreso(1);
  const info = await fs.stat(salida);
  const medido = await medirSalida(salida);

  if ((medido.ancho && medido.ancho !== ANCHO) || (medido.alto && medido.alto !== ALTO)) {
    logger.warn('El clip no salio en 1080x1920', { ancho: medido.ancho, alto: medido.alto });
  }

  return {
    archivo: salida,
    bytes: info.size,
    duracion: medido.duracion || salidaTotal,
    ancho: medido.ancho || null,
    alto: medido.alto || null,
    conLogo: Boolean(logo),
    logoOmitido,
    ajustes,
    conLogoPropio: Boolean(logoPropio),
    // Para la revision tecnica del clip (curador.js): analisis de rostros por corte y recursos de CPU usados.
    analisis: cortesRostro,
    preset,
    hilos: Number(hilos),
  };
}
