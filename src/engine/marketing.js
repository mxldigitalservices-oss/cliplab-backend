import { normalizarRedes, REDES, etiquetaRed, ErrorRed } from "../utils/plataformas.js";
import { analizarBloque, analizarBloqueLocal } from "./cerebro-marketing.js";
import { autodiagnostico } from "./autodiagnostico.js";


function esRuidoArchivo(texto = '') {
  const s = String(texto || '').trim();
  if (!s) return true;
  if (/\.(mp4|mov|mkv|avi|webm|m4v|mp3|wav)(\s|$)/i.test(s)) return true;
  if (/^cap[-_][a-zA-Z0-9_-]{5,}/i.test(s)) return true;
  if (/^[a-zA-Z0-9_-]{14,}$/.test(s) && !/\s/.test(s)) return true;
  return false;
}

function sanitizarTextoHumano(texto = '') {
  let t = String(texto || '');
  t = t.replace(/https?:\/\/\S+/gi, ' ');
  t = t.replace(/\bcap[-_][a-zA-Z0-9_-]+(?:\.(mp4|mov|mkv|avi|webm|m4v))?\b/gi, ' ');
  t = t.replace(/\b[a-zA-Z0-9_-]{8,}-\d{10,}-[a-zA-Z0-9_-]+(?:\.(mp4|mov|mkv|avi|webm|m4v))?\b/gi, ' ');
  t = t.replace(/\b\S+\.(mp4|mov|mkv|avi|webm|m4v)\b/gi, ' ');
  t = t.replace(/#\S+/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  if (esRuidoArchivo(t)) return '';
  return t;
}

function limpiarTexto(valor = "") {
  const baseLimpia = sanitizarTextoHumano(arguments[0] ?? '');
  if (!baseLimpia) return '';

  const base = String(valor ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!base) return "";

  const norm = (s) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9áéíóúüñ\s]/gi, "")
      .replace(/\s+/g, " ")
      .trim();

  // 1) Colapsar frases repetidas consecutivas
  const partes = base.split(/(?<=[.!?।])\s+|\s+[|·•]+\s*/);
  const sinFrasesRep = [];
  let ultNorm = "";
  for (const parte of partes) {
    const p = parte.trim();
    if (!p) continue;
    const n = norm(p);
    if (n && n === ultNorm) continue;
    sinFrasesRep.push(p);
    ultNorm = n;
  }

  let texto = sinFrasesRep.join(" ").replace(/\s+/g, " ").trim();

  // 2) Colapsar patrones/ngrams repetidos seguidos (ej: "frase X frase X frase X")
  const palabras = texto.split(/\s+/).filter(Boolean);
  if (palabras.length >= 6) {
    const resultado = [];
    let i = 0;
    while (i < palabras.length) {
      let bloqueRepetido = false;
      const maxLen = Math.min(12, Math.floor((palabras.length - i) / 2));
      for (let len = maxLen; len >= 2; len--) {
        const chunk1 = norm(palabras.slice(i, i + len).join(" "));
        const chunk2 = norm(palabras.slice(i + len, i + len * 2).join(" "));
        if (chunk1 && chunk1 === chunk2) {
          resultado.push(...palabras.slice(i, i + len));
          let k = i + len * 2;
          while (k + len <= palabras.length && norm(palabras.slice(k, k + len).join(" ")) === chunk1) {
            k += len;
          }
          i = k;
          bloqueRepetido = true;
          break;
        }
      }
      if (!bloqueRepetido) {
        resultado.push(palabras[i]);
        i += 1;
      }
    }
    texto = resultado.join(" ");
  }

  return texto.replace(/\s+/g, " ").trim();
}

function dividirOraciones(texto = "") {
  return limpiarTexto(texto)
    .split(/(?<=[.!?])\s+|\s*[|•·]+\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function extraerPuntosClave(texto = "", maximo = 3) {
  const limpio = limpiarTexto(texto);
  if (!limpio) return [];

  const oraciones = dividirOraciones(limpio);
  if (oraciones.length >= 2) {
    return oraciones.slice(0, maximo).map((o) => (o.length > 130 ? `${o.slice(0, 127).trim()}...` : o));
  }

  const palabras = limpio.split(/\s+/).filter(Boolean);
  if (palabras.length <= 12) return [limpio];

  const puntos = [];
  const tamanoTrozo = Math.max(8, Math.ceil(palabras.length / maximo));
  for (let i = 0; i < palabras.length && puntos.length < maximo; i += tamanoTrozo) {
    const trozo = palabras.slice(i, i + tamanoTrozo).join(" ").trim();
    if (trozo) puntos.push(trozo);
  }
  return puntos;
}


function detectarEnfoqueClip(ctx = {}) {
  const texto = `${ctx.tituloBase || ""} ${ctx.instruccion || ""} ${ctx.transcripcion || ""} ${ctx.descripcionBase || ""}`.toLowerCase();
  if (/\b(noticia|noticias|urgente|reporte|informan|denuncian|gobierno|ley|tribunal|policia|econom[ií]a|elecciones|suceso)\b/.test(texto)) {
    return "noticia";
  }
  if (/\b(pelota|b[eé]isbol|f[uú]tbol|baloncesto|gol|jonr[oó]n|liga|partido|torneo|selecci[oó]n|deporte|deportes)\b/.test(texto)) {
    return "deportes";
  }
  if (/\b(viral|tendencia|trend|secreto|truco|nadie te cuenta|pol[eé]mica|debate|reacci[oó]n|momento)\b/.test(texto)) {
    return "tendencia";
  }
  return "general";
}

function construirEvaluacionRed(enfoque, red) {
  if (enfoque === "noticia") {
    return red === "facebook"
      ? { idoneidad: "alta", alerta: null, recomendacion: "Enfoque noticioso fuerte para Facebook y debate." }
      : {
          idoneidad: "media",
          alerta: "Noticia pura: suele rendir mas en Facebook que en Instagram si no tiene gancho visual o tendencia.",
          recomendacion: "Prioriza noticia en Facebook y dale gancho de tendencia/resumen rapido en Instagram.",
        };
  }
  if (enfoque === "deportes" || enfoque === "tendencia") {
    
function deduplicarBloquesCopy(bloques = []) {
  const vistos = new Set();
  const limpios = [];
  for (const b of bloques) {
    const t = String(b || '').trim();
    if (!t) continue;
    const clave = t.toLowerCase().replace(/[^a-z0-9áéíóúñ]+/gi, ' ').trim();
    if (!clave || vistos.has(clave)) continue;
    // Evitar repetir la misma frase dentro de otro bloque ya incluido
    let incluido = false;
    for (const previo of vistos) {
      if (previo.length > 20 && clave.length > 20 && (previo.includes(clave) || clave.includes(previo))) {
        incluido = true;
        break;
      }
    }
    if (incluido) continue;
    vistos.add(clave);
    limpios.push(t);
  }
  return limpios;
}

  const bloquesFinales = deduplicarBloquesCopy([contextoDetallado, puntosExtra, cta, hashtags.join(" ")]);
  const descripcionSinDuplicados = bloquesFinales.join("\n\n");
  return {
      idoneidad: "alta",
      alerta: null,
      recomendacion: "Buen pulso de ritmo y alcance para Instagram y Facebook.",
    };
  }
  return {
    idoneidad: "media",
    alerta: null,
    recomendacion: "Ajusta el titulo y el primer segundo del clip para conectar con la audiencia de cada red.",
  };
}

function enriquecerConSumoYRed(paquete = {}, entrada = {}) {
  const enfoque = detectarEnfoqueClip({
    tituloBase: entrada?.tituloVideo || entrada?.titulo || paquete?.titulo || "",
    instruccion: entrada?.instruccion || "",
    transcripcion: entrada?.transcripcion || "",
    descripcionBase: entrada?.descripcion || paquete?.descripcion || "",
  });
  const evaluacionRed = {
    facebook: construirEvaluacionRed(enfoque, "facebook"),
    instagram: construirEvaluacionRed(enfoque, "instagram"),
  };
  const sumo = {
    enfoque,
    nicho: paquete?.nicho || "general",
    titulo: paquete?.titulo || "",
    gancho: paquete?.cerebro?.gancho || paquete?.titulo || "",
  };
  return { ...paquete, enfoque, evaluacionRed, sumo };
}

export function construirContextoClip(clip = {}) {
  const tituloBase = limpiarTexto(
    clip.titulo ?? clip.title ?? clip.nombre ?? clip.tema ?? "Clip sin título"
  );
  const instruccion = limpiarTexto(
    clip.instruccion ?? clip.busqueda ?? clip.query ?? clip.prompt ?? ""
  );
  const transcripcion = limpiarTexto(
    clip.transcripcion ?? clip.transcript ?? clip.texto ?? clip.guion ?? clip.resumen ?? ""
  );
  const descripcionBase = limpiarTexto(clip.descripcion ?? clip.description ?? "");
  const duracionSeg = Number(clip.duracion ?? clip.duration ?? clip.segundos ?? 0) || null;

  const fuentePrincipal = transcripcion || descripcionBase || tituloBase;
  const puntosClave = extraerPuntosClave(fuentePrincipal, 3);
  const gancho = limpiarTexto(
    clip.gancho ?? clip.hook ?? puntosClave[0] ?? tituloBase
  );

  return {
    tituloBase,
    instruccion,
    gancho: gancho.length > 110 ? `${gancho.slice(0, 107).trim()}...` : gancho,
    puntosClave,
    resumenLargo: fuentePrincipal.length > 260,
    duracionSeg,
    fuenteTexto: fuentePrincipal,
  };
}

function construirHashtags(red, ctx, extraTags = []) {
  const baseTags = ["clips", "contenido", "aprende"];
  const porRed = {
    tiktok: ["tiktok", "parati", "fyp", "viraltips"],
    instagram: ["instagram", "reels", "guardar", "compartir"],
    facebook: ["facebook", "comunidad", "debate", "hablemos"],
  };

  const palabrasTema = `${ctx.tituloBase} ${ctx.instruccion}`
    .toLowerCase()
    .replace(/[^a-záéíóúñ0-9\s]/gi, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && w.length <= 16)
    .slice(0, 2);

  const combinados = [
    ...palabrasTema,
    ...(porRed[red] ?? []),
    ...baseTags,
    ...(Array.isArray(extraTags) ? extraTags : []),
  ]
    .map((t) => String(t).replace(/^#+/, "").replace(/[^a-zA-Z0-9áéíóúñÁÉÍÓÚÑ_]/g, "").toLowerCase())
    .filter(Boolean);

  return [...new Set(combinados)].slice(0, 7).map((t) => `#${t}`);
}

export function adaptarCopyPorRed({ clip = {}, red, hashtagsExtra = [] } = {}) {
  const [redNormalizada] = normalizarRedes(red, { requerida: true });
  const ctx = construirContextoClip(clip);
  const hashtags = construirHashtags(redNormalizada, ctx, hashtagsExtra);

  if (redNormalizada === "tiktok") {
    const titulo = `${ctx.gancho}${ctx.duracionSeg ? ` (${ctx.duracionSeg}s)` : ""}`.slice(0, 100);
    const bullets = ctx.puntosClave.map((p) => `• ${p}`).join("\n");
    const cta = "¿Te pasó o qué opinas? Déjalo en comentarios.";
    const descripcion = [
      ctx.resumenLargo ? "Lo clave en corto:" : ctx.gancho,
      bullets,
      cta,
      hashtags.join(" "),
    ]
      .filter(Boolean)
      .join("\n\n");

    return {
      red: "tiktok",
      etiqueta: etiquetaRed("tiktok"),
      titulo,
      descripcion: descripcionSinDuplicados,
      cta,
      hashtags,
      contexto: ctx,
    };
  }

  if (redNormalizada === "instagram") {
    const titulo = ctx.tituloBase.slice(0, 100);
    const puntosFormateados = ctx.puntosClave.map((p, idx) => `${idx + 1}. ${p}`).join("\n");
    const cta = "Guarda este clip y compártelo con alguien que necesite verlo.";
    const descripcion = [
      titulo,
      puntosFormateados || ctx.fuenteTexto.slice(0, 220),
      cta,
      hashtags.join(" "),
    ]
      .filter(Boolean)
      .join("\n\n");

    return {
      red: "instagram",
      etiqueta: etiquetaRed("instagram"),
      titulo,
      descripcion,
      cta,
      hashtags,
      contexto: ctx,
    };
  }

  const titulo = `${ctx.tituloBase}${ctx.instruccion ? ` — ${ctx.instruccion}` : ""}`.slice(0, 120);
  const contextoDetallado = ctx.resumenLargo
    ? `${ctx.fuenteTexto.slice(0, 360)}${ctx.fuenteTexto.length > 360 ? "..." : ""}`
    : ctx.fuenteTexto || ctx.gancho;
  const puntosExtra = ctx.puntosClave.length > 1
    ? `Puntos principales:\n${ctx.puntosClave.map((p) => `- ${p}`).join("\n")}`
    : "";
  const cta = "¿Qué te parece este tema? Cuéntanos tu experiencia en los comentarios.";
  const descripcion = [
    contextoDetallado,
    puntosExtra,
    cta,
    hashtags.join(" "),
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    red: "facebook",
    etiqueta: etiquetaRed("facebook"),
    titulo,
    descripcion,
    cta,
    hashtags,
    contexto: ctx,
  };
}

export function generarCopy({ clip = {}, red, redes, hashtagsExtra = [] } = {}) {
  if (red) {
    return adaptarCopyPorRed({ clip, red, hashtagsExtra });
  }
  const listaRedes = normalizarRedes(redes, { requerida: true });
  const porRed = {};
  for (const r of listaRedes) {
    porRed[r] = adaptarCopyPorRed({ clip, red: r, hashtagsExtra });
  }
  return {
    redes: listaRedes,
    porRed,
  };
}

// ---------------------------------------------------------------------------
// Paquete base (sin red): titulo, descripcion, CTA, hashtags y nicho a partir del titulo del video + transcripcion.
// Lo usan el curador (fichas), el planificador y el pipeline. Es local y determinista (misma semilla -> mismo texto).
// NO exige red: la red solo se pide en adaptarCopyPorRed / generarCopy (publicacion).
// ---------------------------------------------------------------------------
const NICHOS = {
  negocios: ["negocio", "emprend", "cliente", "venta", "dinero", "empresa", "pesos", "inversi", "ganancia", "marca", "marketing", "precio"],
  tecnologia: ["tecnolog", "inteligencia artificial", "software", "app", "program", "codigo", "celular", "computador", "internet", "robot"],
  debate: ["opini", "debate", "pol[ií]tic", "gobierno", "polemic", "verdad", "mentira", "culpa", "discusi"],
  entretenimiento: ["pel[ií]cula", "serie", "m[uú]sica", "cancion", "famos", "chiste", "risa", "humor", "juego", "show"],
};
const HASHTAGS_NICHO = {
  negocios: ["negocios", "emprendimiento", "dinero", "ventas", "exito"],
  tecnologia: ["tecnologia", "innovacion", "digital", "futuro", "tips"],
  debate: ["debate", "opinion", "hablemos", "actualidad", "reflexion"],
  entretenimiento: ["entretenimiento", "divertido", "momentos", "viral", "humor"],
  general: ["aprende", "tips", "consejos", "contenido", "motivacion"],
};
const CTAS = [
  "Sígueme para más contenido como este.",
  "Guarda este clip y compártelo con quien lo necesite.",
  "Cuéntame en los comentarios qué opinas.",
  "Si te sirvió, deja tu like y comparte.",
  "¿Te pasó algo parecido? Escríbelo abajo.",
  "Activa las notificaciones para no perderte la siguiente parte.",
];
const PLANTILLAS_TITULO = [
  (t) => t,
  (t) => `¿Qué hay detrás de ${t}?`,
  (t) => `El giro real en ${t}`,
  (t) => `Mira este detalle sobre ${t}`,
  (t) => `Así se mueve ${t} hoy`,
  (t) => `Lo que se comenta de ${t}`,
];
const MULETILLAS = /^(mira|oye|bueno|pues|entonces|ok|okay|so|look|y|pero|o sea|eh+|mm+|um+)[,\s]+/i;

function hashSemilla(semilla = "") {
  let h = 2166136261;
  for (const c of String(semilla)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h >>> 0;
}
const elegir = (lista, n) => lista[n % lista.length];
const mayus = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
const sinAcentosMk = (t) => String(t ?? "").toLowerCase().replace(/ñ/g, "n").normalize("NFD").replace(/[\u0300-\u036f]/g, "");

function cortarPalabra(texto, max) {
  const t = limpiarTexto(texto);
  if (t.length <= max) return t;
  const corte = t.slice(0, max - 1);
  const sp = corte.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? corte.slice(0, sp) : corte).replace(/[\s.,;:]+$/, "")}…`;
}

function detectarNicho(texto) {
  const t = sinAcentosMk(texto);
  let mejor = "general";
  let max = 0;
  for (const [nicho, claves] of Object.entries(NICHOS)) {
    const n = claves.filter((k) => new RegExp(sinAcentosMk(k).replace(/\[i\]/g, "i")).test(t)).length;
    if (n > max) { max = n; mejor = nicho; }
  }
  return mejor;
}

function ganchoDeTexto(transcripcion) {
  const frases = dividirOraciones(transcripcion)
    .map((f) => limpiarTexto(f).replace(MULETILLAS, "").replace(/[.,;:]+$/, ""))
    .filter((f) => f.split(/\s+/).length >= 4);
  if (!frases.length) return "";
  const puntuar = (f) => (/\d/.test(f) ? 2 : 0) + (/\?/.test(f) ? 1 : 0) + (/(error|secreto|nunca|siempre|clave|cuidado|truco|verdad)/i.test(f) ? 2 : 0);
  const ventana = frases.slice(0, 3);
  return mayus(ventana.reduce((m, f) => (puntuar(f) > puntuar(m) ? f : m), ventana[0]));
}

export function generarMarketingBase({ tituloVideo = "", transcripcion = "", semilla = "", indice = 1, total = 1 } = {}) {
  const tema = limpiarTexto(tituloVideo) || "Clip";
  const h = hashSemilla(semilla || `${tema}|${indice}`);
  const gancho = ganchoDeTexto(transcripcion);
  let titulo = gancho ? cortarPalabra(gancho, 88) : cortarPalabra(elegir(PLANTILLAS_TITULO, h)(tema), 88);
  if (titulo.length < 11) titulo = cortarPalabra(`${titulo}: lo esencial`, 88);
  const cta = elegir(CTAS, hashSemilla(`cta|${semilla}|${indice}`));
  const nicho = detectarNicho(`${tema} ${transcripcion}`);
  const palabrasTema = sinAcentosMk(tema).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && w.length <= 16).slice(0, 2);
  const etiquetas = [...new Set([...HASHTAGS_NICHO[nicho], ...palabrasTema, "clips", "parati"].map((x) => x.replace(/[^a-z0-9]/g, "")).filter(Boolean))].slice(0, 8);
  const hashtags = etiquetas.map((x) => `#${x}`);
  const parte = total > 1 ? ` (parte ${indice} de ${total})` : "";
  const descripcion = [titulo, `Mira hasta el final${parte}.`].join("\n\n");
  const paquete = { titulo, descripcion, cta, hashtags, nicho, version: 2, generadoEn: new Date().toISOString() };
  const cerebro = resumenCerebro(() => analizarBloqueLocal({ texto: transcripcion, tituloVideo: tema }), transcripcion);
  if (cerebro) paquete.cerebro = cerebro;
  return paquete;
}

// Resumen del cerebro de marketing (angulo, puntaje, veredicto y mejores titulos). Solo agrega datos: nunca cambia
// titulo/descripcion/cta/hashtags del paquete base, y si el analisis falla el paquete sale igual, sin el campo.
function resumenCerebro(analizar, transcripcion) {
  if (!limpiarTexto(transcripcion)) return null;
  try {
    const a = analizar();
    return {
      angulo: a.angulo, puntaje: a.puntaje, veredicto: a.veredicto, motor: a.motor, gancho: a.gancho,
      variantesTitulo: a.variantesTitulo.slice(0, 3),
    };
  } catch {
    return null;
  }
}

/**
 * Version asincrona del paquete base: ademas del analisis local consulta Ollama (si esta encendido) para pulir
 * gancho, titulo, copy y CTA. Si Ollama no responde devuelve exactamente el paquete base con el cerebro heuristico.
 */
export async function generarMarketingInteligente(entrada = {}, opciones = {}) {
  const base = enriquecerConSumoYRed(generarMarketingBase(entrada), entrada);
  try {
    const a = await analizarBloque(
      { texto: entrada.transcripcion || "", duracion: entrada.duracion, instruccion: entrada.instruccion, tituloVideo: limpiarTexto(entrada.tituloVideo) },
      opciones
    );
    if (a.puntaje === 0) return base;
    const cerebro = {
      angulo: a.angulo, puntaje: a.puntaje, veredicto: a.veredicto, motor: a.motor, gancho: a.gancho,
      variantesTitulo: a.variantesTitulo.slice(0, 3),
    };
    if (a.motor === "ollama") {
      return { ...base, titulo: a.tituloPrincipal || base.titulo, descripcion: a.copy || base.descripcion, cta: a.cta || base.cta, hashtags: a.hashtags.length >= 3 ? a.hashtags : base.hashtags, cerebro };
    }
    return { ...base, cerebro };
  } catch {
    return base;
  }
}


function evaluarConSumo(paquete = {}, resumenSumo = null) {
  const enfoque = paquete?.enfoque || "general";
  const porRed = resumenSumo?.porRed || {};
  const porEnfoque = resumenSumo?.porEnfoque || {};
  const statsEnfoque = porEnfoque[enfoque] || null;
  const fbOk = Number(porRed?.facebook?.ok || 0);
  const igOk = Number(porRed?.instagram?.ok || 0);

  let redPreferida = enfoque === "noticia" ? "facebook" : "instagram";
  let motivo = enfoque === "noticia"
    ? "Enfoque noticioso: prioriza Facebook por contexto y debate."
    : "Enfoque de ritmo/tendencia: buen encaje para gancho rapido en redes.";

  if (statsEnfoque && statsEnfoque.total >= 2 && statsEnfoque.ok === 0) {
    motivo = `El enfoque ${enfoque} registra publicaciones sin confirmar en el sumo; ajusta gancho o red antes de repetir.`;
  } else if (enfoque !== "noticia" && fbOk > igOk + 2 && fbOk >= 3) {
    redPreferida = "facebook";
    motivo = "El sumo muestra mayor historial confirmado en Facebook; prioriza ahi primero.";
  } else if (enfoque === "noticia" && igOk > fbOk + 2 && igOk >= 3) {
    motivo = "Noticia con historial fuerte en Instagram; acompana con gancho visual corto.";
  }

  return {
    redPreferida,
    enfoque,
    muestraEnfoque: statsEnfoque ? { total: statsEnfoque.total, ok: statsEnfoque.ok } : null,
    motivo,
  };
}

export function generarMarketing(entrada = {}) {
  // Con { clip, red|redes } -> copy adaptado por red (exige red explicita). Sin clip -> paquete base del curador/pipeline.
  if (entrada && typeof entrada === "object" && "clip" in entrada) {
    return generarCopy(entrada);
  }
  return generarMarketingBase(entrada);
}

export default {
  REDES,
  generarMarketingBase,
  construirContextoClip,
  adaptarCopyPorRed,
  generarCopy,
  generarMarketing,
  generarMarketingInteligente,
};
