import fs from 'node:fs/promises';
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
async function resolverLogo(opcion) {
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
    let marca = '[1:v]scale=' + config.logoWidth + ':-2,format=rgba';
    if (config.logoOpacity < 1) marca += ',colorchannelmixer=aa=' + config.logoOpacity;
    partes.push(marca + '[logo]');
    partes.push(entrada() + '[logo]overlay=' + posicionLogo(config.logoPosition, config.logoMargin) + ':format=auto' + salida());
  }

  if (logoPropio) {
    n++;
    const ancho = Math.round((ANCHO * logoPropio.escala) / 2) * 2;
    partes.push('[' + logoPropio.indice + ':v]scale=' + ancho + ':-2,format=rgba[propio]');
    // Centro (x, y) en fraccion del cuadro, sin salirse de el: las comas van dentro de comillas simples del filtro.
    const px = 'min(max(0,' + logoPropio.x + '*W-w/2),W-w)';
    const py = 'min(max(0,' + logoPropio.y + '*H-h/2),H-h)';
    partes.push(entrada() + "[propio]overlay=x='" + px + "':y='" + py + "':format=auto" + salida());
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
  const { entrada, salida, inicio = 0, duracion, subtitulos = null, modo = 'recorte', onProgreso, signal, logo: opcionLogo, cortes = null, ajustes: opcionAjustes, duracionExacta = null } = opciones;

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
  const logo = await resolverLogo(opcionLogo);
  const logoOmitido = opcionLogo === undefined && config.logoEnabled && !logo;
  // Encuadre manual (centrado o plano amplio): no se mide ni sigue el rostro; "amplio" fuerza el fondo desenfocado.
  const sinSeguimiento = Boolean(ajustes && ajustes.encuadre !== 'auto' && cortes && cortes.length > 0);
  const cortesRostro = await analizarCortes(entrada, sinSeguimiento ? cortes.map((c) => ({ ...c, sujeto: null })) : cortes, desde);
  const modoFinal = ajustes && ajustes.encuadre === 'amplio' ? 'blur' : modo;

  let logoPropio = null;
  if (ajustes && ajustes.logo) {
    const ruta = (await rutaLogo(ajustes.logo.id, ajustes.logo.recorteFondo)) || (await rutaLogo(ajustes.logo.id, false));
    if (ruta) logoPropio = { ...ajustes.logo, ruta, indice: logo ? 2 : 1 };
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
  const args = [
    '-hide_banner', '-loglevel', 'error', '-nostats', '-progress', 'pipe:1', '-y',
    '-ss', String(desde), '-i', entrada,
    ...(logo ? ['-i', logo] : []),
    ...(logoPropio ? ['-i', logoPropio.ruta] : []),
    '-t', String(exacta || (velocidadAj === 1 ? largo : largoSalida)),   // con velocidad se corta en la duracion real de salida (sin cola de video sin audio)
    '-filter_complex', filtroFinal,
    '-map', mapaVideo, '-map', mapaAudio,
    ...(filtroAudioSimple ? ['-af', filtroAudioSimple] : []),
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

  const bannerSeg = Number(process.env.BANNER_FINAL_SEG || 0);
  const bannerRuta = process.env.BANNER_FINAL_RUTA || (process.env.BANNER_FINAL_SOLO_PROPIO === "true" && logoPropio ? logoPropio.ruta : "");
  if (bannerSeg > 0 && bannerRuta) {
    try {
      await fs.access(bannerRuta);
      const baseMed = await medirSalida(salida);
      const durTotal = Number(baseMed.duracion || salidaTotal || 0);
      const segEfectivos = Math.min(bannerSeg, Math.max(0.5, durTotal));
      const inicioBanner = Math.max(0, durTotal - segEfectivos);
      const finBanner = durTotal;
      const transSeg = Math.min(Number(process.env.BANNER_FINAL_TRANS_SEG || 0.45), segEfectivos / 2.5);
      const anchoPct = Math.min(0.98, Math.max(0.2, Number(process.env.BANNER_FINAL_ANCHO_PCT || 0.92)));
      const pos = String(process.env.BANNER_FINAL_POS || "abajo").toLowerCase();
      const efecto = String(process.env.BANNER_FINAL_EFECTO || "deslizar").toLowerCase();
      const margen = Number(process.env.BANNER_FINAL_MARGEN || 70);

      let xFinal = "(W-w)/2";
      let yFinal = `H-h-${margen}`;
      if (pos === "arriba") { xFinal = "(W-w)/2"; yFinal = String(margen); }
      else if (pos === "centro") { xFinal = "(W-w)/2"; yFinal = "(H-h)/2"; }
      else if (pos === "abajo-der") { xFinal = `W-w-${margen}`; yFinal = `H-h-${margen}`; }
      else if (pos === "abajo-izq") { xFinal = String(margen); yFinal = `H-h-${margen}`; }
      else if (pos === "arriba-der") { xFinal = `W-w-${margen}`; yFinal = String(margen); }
      else if (pos === "arriba-izq") { xFinal = String(margen); yFinal = String(margen); }

      const tIn = inicioBanner.toFixed(2);
      const tOutStart = Math.max(inicioBanner, finBanner - transSeg).toFixed(2);
      const tEnd = finBanner.toFixed(2);
      const dT = Math.max(0.05, transSeg).toFixed(2);

      let overlayExpr = `overlay=x=${xFinal}:y=${yFinal}:enable='between(t,${tIn},${tEnd})':shortest=1`;
      let extraPre = "";
      if (efecto === "fade") {
        extraPre = `,fade=t=in:st=${tIn}:d=${dT}:alpha=1,fade=t=out:st=${tOutStart}:d=${dT}:alpha=1`;
      } else if (efecto === "deslizar") {
        const ySlide = pos.startsWith("arriba")
          ? `if(lt(t,${tIn}+${dT}),-h+((${yFinal})+h)*((t-${tIn})/${dT}),if(gt(t,${tOutStart}),(${yFinal})-(((${yFinal})+h)*((t-${tOutStart})/${dT})),${yFinal}))`
          : `if(lt(t,${tIn}+${dT}),H-(H-(${yFinal}))*((t-${tIn})/${dT}),if(gt(t,${tOutStart}),(${yFinal})+(H-(${yFinal}))*((t-${tOutStart})/${dT}),${yFinal}))`;
        overlayExpr = `overlay=x=${xFinal}:y='${ySlide}':enable='between(t,${tIn},${tEnd})':shortest=1`;
      }

      const tempOutro = salida + ".outro.mp4";
      const esAnimado = /\.(gif|webp|mp4|mov|webm)$/i.test(bannerRuta);
      const escalaAncho = Math.round((ANCHO * anchoPct) / 2) * 2;
      const ffArgs = [
        "-y",
        "-i", salida,
        ...(esAnimado ? ["-stream_loop", "-1", "-i", bannerRuta] : ["-loop", "1", "-i", bannerRuta]),
        "-filter_complex",
        `[1:v]scale=${escalaAncho}:-2,format=rgba${extraPre}[bnr];[0:v][bnr]${overlayExpr},format=yuv420p[vout]`,
        "-map", "[vout]",
        "-map", "0:a?",
        "-c:v", "libx264",
        "-preset", preset,
        "-crf", "22",
        "-c:a", "copy",
        "-movflags", "+faststart",
        tempOutro,
      ];
      await run(config.ffmpegPath, ffArgs, { timeoutMs: 180 * 1000 });
      await fs.rename(tempOutro, salida);
    } catch (e) {
      await fs.rm(salida + ".outro.mp4", { force: true }).catch(() => {});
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
