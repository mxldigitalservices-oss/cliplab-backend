import fs from 'node:fs/promises';
import path from 'node:path';
import { REGLAS_OLLAMA_CLIP, normalizarHashtagsClip } from '../services/anuncioMedia.js';

export const VENTANA_DIAS_FORMATO = 7;
export const MS_POR_DIA = 24 * 60 * 60 * 1000;

export const CONTEXTO_AUDIENCIA_CURADO = {
  zonaHoraria: process.env.TZ || 'America/Santo_Domingo',
  focoAlcance: 'no_seguidores_y_descubrimiento',
  franjasPrincipales: 'tarde_y_noche_12_a_21',
  diasFuertesPrioritarios: [2, 3], // 2 = martes, 3 = miércoles
  segmentoPrincipal: '25_a_44_anos_rd_y_diaspora',
};

export const FORMATOS_FACEBOOK = [
  { id: 'fb_01_relato_real', red: 'facebook', nombre: 'Relato de situación real', enfoque: 'Abre con una historia corta de lo que pasa en el día a día y cierra invitando a opinar.', tono: 'cercano y conversacional', pesoDiasFuertes: 1.2 },
  { id: 'fb_02_desglose_contexto', red: 'facebook', nombre: 'Desglose con contexto', enfoque: 'Explica el porqué detrás del clip antes de dar la conclusión.', tono: 'explicativo y claro', pesoDiasFuertes: 1.15 },
  { id: 'fb_03_debate_comunidad', red: 'facebook', nombre: 'Debate de comunidad', enfoque: 'Plantea dos posturas claras sobre un tema cotidiano para abrir comentarios.', tono: 'directo y participativo', pesoDiasFuertes: 1.3 },
  { id: 'fb_04_lo_que_nadie_cuenta', red: 'facebook', nombre: 'Lo que nadie te cuenta del tema', enfoque: 'Aclara un malentendido común con tono cercano y sin rodeos.', tono: 'francamente informativo', pesoDiasFuertes: 1.25 },
  { id: 'fb_05_antes_y_despues', red: 'facebook', nombre: 'Antes y después en contexto', enfoque: 'Compara cómo se veía antes el problema y cómo se entiende ahora.', tono: 'contrastante y práctico', pesoDiasFuertes: 1.15 },
  { id: 'fb_06_resumen_3_ideas', red: 'facebook', nombre: 'Resumen útil en 3 ideas', enfoque: 'Ordena el discurso del clip en puntos claros fáciles de leer en el feed.', tono: 'ordenado y accesible', pesoDiasFuertes: 1.1 },
  { id: 'fb_07_conexion_local_diaspora', red: 'facebook', nombre: 'Conexión local y diáspora', enfoque: 'Conecta el tema con lo que se vive aquí y lo que se comenta en la diáspora.', tono: 'identitario y natural', pesoDiasFuertes: 1.3 },
  { id: 'fb_08_error_y_solucion', red: 'facebook', nombre: 'Error típico y solución práctica', enfoque: 'Señala el tropiezo frecuente y cómo evitarlo sin relleno.', tono: 'constructivo y resolutivo', pesoDiasFuertes: 1.15 },
  { id: 'fb_09_pregunta_directa', red: 'facebook', nombre: 'Pregunta directa al público', enfoque: 'Cierra el texto con una pregunta concreta que invite a responder.', tono: 'dialogado', pesoDiasFuertes: 1.2 },
  { id: 'fb_10_cierre_reflexion', red: 'facebook', nombre: 'Cierre de reflexión o aviso', enfoque: 'Remata con una idea corta de cierre o recordatorio útil para la audiencia.', tono: 'sereno y claro', pesoDiasFuertes: 1.05 },
];

export const FORMATOS_INSTAGRAM = [
  { id: 'ig_01_gancho_3_seg', red: 'instagram', nombre: 'Gancho seco de 3 segundos', enfoque: 'Entra directo al grano en la primera línea sin rodeos ni saludos largos.', tono: 'rápido y contundente', pesoDiasFuertes: 1.35 },
  { id: 'ig_02_dato_frena_scroll', red: 'instagram', nombre: 'Dato o cifra que frena el scroll', enfoque: 'Abre con un contraste o dato puntual extraído del discurso del clip.', tono: 'preciso y ágil', pesoDiasFuertes: 1.35 },
  { id: 'ig_03_verdad_contraste', red: 'instagram', nombre: 'Verdad o contraste rápido', enfoque: 'Confronta dos ideas en pocas palabras con ritmo de Reel.', tono: 'afilado y directo', pesoDiasFuertes: 1.3 },
  { id: 'ig_04_mini_lista_express', red: 'instagram', nombre: 'Mini-lista express', enfoque: 'Puntos breves y limpios con el núcleo del segmento.', tono: 'sintético', pesoDiasFuertes: 1.2 },
  { id: 'ig_05_tip_listo_aplicar', red: 'instagram', nombre: 'Tip listo para aplicar', enfoque: 'Acción concreta y rápida que el usuario puede guardar.', tono: 'práctico y al grano', pesoDiasFuertes: 1.25 },
  { id: 'ig_06_momento_clave', red: 'instagram', nombre: 'Reacción o momento clave', enfoque: 'Destaca el giro exacto o frase central del discurso.', tono: 'dinámico', pesoDiasFuertes: 1.3 },
  { id: 'ig_07_mito_vs_realidad', red: 'instagram', nombre: 'Mito vs. realidad corto', enfoque: 'Desmonta una frase hecha en dos líneas cortas.', tono: 'claro y sin adornos', pesoDiasFuertes: 1.25 },
  { id: 'ig_08_checklist_rapido', red: 'instagram', nombre: 'Checklist rápido', enfoque: 'Pasos breves para no olvidar lo principal del clip.', tono: 'breve y accionable', pesoDiasFuertes: 1.15 },
  { id: 'ig_09_frase_titular', red: 'instagram', nombre: 'Frase titular potente', enfoque: 'Una frase central clara respaldada por 1 o 2 líneas de apoyo.', tono: 'firme y limpio', pesoDiasFuertes: 1.25 },
  { id: 'ig_10_cta_guardar_reenviar', red: 'instagram', nombre: 'CTA de guardar o reenviar', enfoque: 'Cierra invitando a guardar el Reel o enviárselo a alguien a quien le sirva.', tono: 'natural y cercano', pesoDiasFuertes: 1.2 },
];

export const TODOS_LOS_FORMATOS = [...FORMATOS_FACEBOOK, ...FORMATOS_INSTAGRAM];

function rutaArchivoEstado(customPath) {
  if (customPath) return customPath;
  const baseDir = process.env.DATA_DIR || '/data';
  return path.join(baseDir, 'formatos-marketing.json');
}

function formatosPorRed(red) {
  return red === 'facebook' ? FORMATOS_FACEBOOK : FORMATOS_INSTAGRAM;
}

function esDiaYHorarioFuerte(ahoraMs) {
  const fecha = new Date(ahoraMs);
  const diaSemana = fecha.getDay(); // 0=dom, 2=mar, 3=mié
  const hora = fecha.getHours();
  const diaFuerte = CONTEXTO_AUDIENCIA_CURADO.diasFuertesPrioritarios.includes(diaSemana);
  const franjaFuerte = hora >= 12 && hora <= 21;
  return { diaFuerte, franjaFuerte, esPico: diaFuerte || franjaFuerte };
}

function puntuarRendimiento(metricas) {
  const entregasOk = Number(metricas?.entregasOk || 0);
  const entregasError = Number(metricas?.entregasError || 0);
  const interacciones = Number(metricas?.interacciones || 0);
  const impresiones = Number(metricas?.impresiones || 0);
  const totalIntentos = entregasOk + entregasError;
  if (totalIntentos === 0) return 0;
  const tasaEntrega = entregasOk / totalIntentos;
  const tasaInteraccion = impresiones > 0 ? interacciones / impresiones : 0;
  return Number((tasaEntrega * 65 + Math.min(tasaInteraccion * 100, 25) + Math.min(interacciones * 0.5, 15)).toFixed(2));
}

function crearCicloInicial(red, ahoraMs) {
  const lista = formatosPorRed(red);
  const pico = esDiaYHorarioFuerte(ahoraMs);
  const ordenado = pico.esPico
    ? [...lista].sort((a, b) => (b.pesoDiasFuertes || 1) - (a.pesoDiasFuertes || 1))
    : lista;
  const primero = ordenado[0] || lista[0];
  return {
    red,
    formatoActivoId: primero.id,
    iniciadoEnMs: ahoraMs,
    ventanaDias: VENTANA_DIAS_FORMATO,
    umbralMinimo: 45,
    metricas: {
      impresiones: 0,
      interacciones: 0,
      entregasOk: 0,
      entregasError: 0,
    },
    formatosDescartados: [],
    historialRotaciones: [],
  };
}

export async function cargarEstadoFormatos(customPath, ahoraMs = Date.now()) {
  const archivo = rutaArchivoEstado(customPath);
  try {
    const raw = await fs.readFile(archivo, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      facebook: parsed.facebook || crearCicloInicial('facebook', ahoraMs),
      instagram: parsed.instagram || crearCicloInicial('instagram', ahoraMs),
    };
  } catch {
    return {
      facebook: crearCicloInicial('facebook', ahoraMs),
      instagram: crearCicloInicial('instagram', ahoraMs),
    };
  }
}

export async function guardarEstadoFormatos(estado, customPath) {
  const archivo = rutaArchivoEstado(customPath);
  await fs.mkdir(path.dirname(archivo), { recursive: true });
  await fs.writeFile(archivo, JSON.stringify(estado, null, 2), 'utf8');
  return estado;
}

export function evaluarYRotarCanal(ciclo, red, ahoraMs = Date.now()) {
  const lista = formatosPorRed(red);
  const actual = ciclo || crearCicloInicial(red, ahoraMs);
  const transcurridoMs = Math.max(0, ahoraMs - Number(actual.iniciadoEnMs || ahoraMs));
  const diasTranscurridos = transcurridoMs / MS_POR_DIA;
  const puntaje = puntuarRendimiento(actual.metricas);
  const pico = esDiaYHorarioFuerte(ahoraMs);

  let rotado = false;
  let motivo = 'dentro_de_ventana_7_dias';
  let formatoActualId = actual.formatoActivoId;
  const descartados = new Set(actual.formatosDescartados || []);
  const historial = [...(actual.historialRotaciones || [])];

  if (diasTranscurridos >= (actual.ventanaDias || VENTANA_DIAS_FORMATO)) {
    if (puntaje < (actual.umbralMinimo ?? 45)) {
      descartados.add(formatoActualId);
      if (descartados.size >= lista.length) {
        descartados.clear();
      }
      const idxActual = lista.findIndex((f) => f.id === formatoActualId);
      const candidatosDisponibles = [];
      for (let offset = 1; offset <= lista.length; offset++) {
        const candidato = lista[(idxActual + offset) % lista.length];
        if (!descartados.has(candidato.id)) {
          candidatosDisponibles.push(candidato);
        }
      }
      if (pico.esPico && candidatosDisponibles.length > 1) {
        candidatosDisponibles.sort((a, b) => (b.pesoDiasFuertes || 1) - (a.pesoDiasFuertes || 1));
      }
      const siguiente = candidatosDisponibles[0] || lista[(idxActual + 1) % lista.length];
      historial.push({
        fechaIso: new Date(ahoraMs).toISOString(),
        formatoAnterior: formatoActualId,
        formatoNuevo: siguiente.id,
        diasEvaluados: Number(diasTranscurridos.toFixed(2)),
        puntaje,
        motivo: 'bajo_rendimiento_7_dias',
      });
      formatoActualId = siguiente.id;
      rotado = true;
      motivo = 'rotado_por_bajo_rendimiento_7_dias';
      return {
        rotado,
        motivo,
        puntaje,
        diasTranscurridos: Number(diasTranscurridos.toFixed(2)),
        ciclo: {
          ...actual,
          formatoActivoId: formatoActualId,
          iniciadoEnMs: ahoraMs,
          metricas: { impresiones: 0, interacciones: 0, entregasOk: 0, entregasError: 0 },
          formatosDescartados: [...descartados],
          historialRotaciones: historial,
        },
      };
    }
    motivo = 'aprobado_tras_7_dias';
  }

  return {
    rotado,
    motivo,
    puntaje,
    diasTranscurridos: Number(diasTranscurridos.toFixed(2)),
    ciclo: {
      ...actual,
      formatoActivoId: formatoActualId,
      formatosDescartados: [...descartados],
      historialRotaciones: historial,
    },
  };
}

export async function obtenerFormatoActivoCanal(red, { ahoraMs = Date.now(), customPath } = {}) {
  const canal = red === 'facebook' ? 'facebook' : 'instagram';
  const estado = await cargarEstadoFormatos(customPath, ahoraMs);
  const evaluacion = evaluarYRotarCanal(estado[canal], canal, ahoraMs);
  const actualizado = {
    ...estado,
    [canal]: evaluacion.ciclo,
  };
  if (evaluacion.rotado) {
    await guardarEstadoFormatos(actualizado, customPath);
  }
  const formato = formatosPorRed(canal).find((f) => f.id === evaluacion.ciclo.formatoActivoId) || formatosPorRed(canal)[0];
  const pico = esDiaYHorarioFuerte(ahoraMs);
  return {
    red: canal,
    formato,
    contextoAudiencia: CONTEXTO_AUDIENCIA_CURADO,
    franjaActiva: pico,
    rotado: evaluacion.rotado,
    motivo: evaluacion.motivo,
    diasTranscurridos: evaluacion.diasTranscurridos,
    puntaje: evaluacion.puntaje,
    ventanaDias: VENTANA_DIAS_FORMATO,
  };
}

export async function registrarResultadoFormato(red, delta = {}, { ahoraMs = Date.now(), customPath } = {}) {
  const canal = red === 'facebook' ? 'facebook' : 'instagram';
  const estado = await cargarEstadoFormatos(customPath, ahoraMs);
  const actual = estado[canal] || crearCicloInicial(canal, ahoraMs);
  const siguienteCiclo = {
    ...actual,
    metricas: {
      impresiones: Number(actual.metricas?.impresiones || 0) + Number(delta.impresiones || 0),
      interacciones: Number(actual.metricas?.interacciones || 0) + Number(delta.interacciones || 0),
      entregasOk: Number(actual.metricas?.entregasOk || 0) + Number(delta.entregasOk || 0),
      entregasError: Number(actual.metricas?.entregasError || 0) + Number(delta.entregasError || 0),
    },
  };
  const evaluacion = evaluarYRotarCanal(siguienteCiclo, canal, ahoraMs);
  const nuevoEstado = {
    ...estado,
    [canal]: evaluacion.ciclo,
  };
  await guardarEstadoFormatos(nuevoEstado, customPath);
  return {
    red: canal,
    rotado: evaluacion.rotado,
    motivo: evaluacion.motivo,
    puntaje: evaluacion.puntaje,
    diasTranscurridos: evaluacion.diasTranscurridos,
    formatoActivoId: evaluacion.ciclo.formatoActivoId,
  };
}

export function curarTextoConFormato(red, textoBase, etiquetasBase, formato) {
  const tags = normalizarHashtagsClip(etiquetasBase || []).slice(0, REGLAS_OLLAMA_CLIP.maxHashtags);
  const limpio = String(textoBase || '').replace(/\s+/g, ' ').trim();
  const remateCanal = red === 'instagram'
    ? (formato?.nombre ? `${formato.nombre}.` : '')
    : (formato?.enfoque || '');
  const cuerpo = [limpio, remateCanal]
    .filter(Boolean)
    .filter((parte, idx, arr) => idx === 0 || !arr[0].toLowerCase().includes(parte.toLowerCase()))
    .join(' ')
    .trim();
  const pieTags = tags.length > 0 ? `\n\n${tags.join(' ')}` : '';
  return `${cuerpo}${pieTags}`.trim();
}
