import * as configMod from "../config.js";

const cfgObj = configMod.cfg || configMod.CFG || configMod.default || {};
const CAPTION_MAX = Number(cfgObj.captionMax || cfgObj.CAPTION_MAX || 2200);

const limpio = s => String(s || "").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").replace(/[ \t]+/g, " ").trim();

export function normalizarHandle(raw) {
  const h = limpio(raw).replace(/^@+/, "").split(/[\s,;]+/)[0];
  return h ? "@" + h : "";
}

export function resolverModoEtiquetado(c = {}) {
  const rawModo = String(c.modoEtiquetado || c.modoColaboracion || c.modo || c.tipoEnvio || "").toLowerCase();
  if (c.esColaboracion === true || c.colaborar === true || rawModo.includes("colab")) {
    return "colaboracion";
  }
  return "etiquetar";
}

function normalizarTag(raw) {
  const t = limpio(raw)
    .replace(/^#+/, "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_]/g, "")
    .toLowerCase();
  return t ? "#" + t : "";
}

const TEMAS_SIMILARES = [
  {
    claves: ["truco", "trucos", "casa de los trucos", "foke", "alofoke", "reality", "casa"],
    tags: ["#lacasadelostrucos", "#trucos", "#realityshow", "#entretenimiento", "#viralrd", "#tendencia"]
  },
  {
    claves: ["debate", "polemica", "pleito", "discusion", "reaccion", "bomba", "escandalo"],
    tags: ["#polemica", "#debate", "#en tendedencia", "#viral", "#farandula", "#parati"]
  },
  {
    claves: ["noticia", "ultimo minuto", "economia", "gobierno", "rd", "republica dominicana"],
    tags: ["#republicadominicana", "#noticiasrd", "#actualidad", "#informativo", "#rd"]
  },
  {
    claves: ["musica", "urbano", "dembow", "concierto", "entrevista", "podcast"],
    tags: ["#musicaurbana", "#podcast", "#entrevista", "#clips", "#reels"]
  }
];

function extraerHashtagsSimilares(c = {}, handle = "") {
  const baseTags = Array.isArray(c.hashtags) ? c.hashtags : [];
  const textoFuente = [c.titulo, c.descripcion, c.cta, handle, ...(Array.isArray(c.tagsSimilares) ? c.tagsSimilares : []), ...(Array.isArray(c.hashtagsExtra) ? c.hashtagsExtra : [])]
    .filter(Boolean)
    .join(" ");

  const enTexto = (textoFuente.match(/#[\p{L}\p{N}_]+/gu) || []);
  const fuenteLower = textoFuente
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const sugeridos = [];
  for (const grupo of TEMAS_SIMILARES) {
    if (grupo.claves.some(k => fuenteLower.includes(k))) {
      sugeridos.push(...grupo.tags);
    }
  }

  const handleTag = handle ? normalizarTag(handle.replace(/^@+/, "")) : "";
  if (handleTag) sugeridos.unshift(handleTag);

  // Palabras clave del título para generar tags similares al título si no hay suficientes
  const palabrasTitulo = limpio(c.titulo)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(p => p.length >= 4 && !["para", "como", "este", "esta", "unos", "unas", "mas", "todo", "toda", "sobre", "aqui"].includes(p))
    .slice(0, 3)
    .map(p => "#" + p);

  const combinados = [...baseTags, ...enTexto, ...sugeridos, ...palabrasTitulo];
  const vistos = new Set();
  const finales = [];

  for (const item of combinados) {
    const tag = normalizarTag(item);
    if (tag && !vistos.has(tag)) {
      vistos.add(tag);
      finales.push(tag);
    }
    if (finales.length >= 10) break;
  }

  return finales.join(" ");
}

// Título + descripción + CTA + mención opcional + hashtags triangulados al tema/título.
export function armarCaption(c) {
  const titulo = limpio(c.titulo);
  const cta = limpio(c.cta);
  const handle = normalizarHandle(c.colaborador || c.usuario || c.etiqueta || c.mencion || "");
  const tags = extraerHashtagsSimilares(c, handle);

  const escapado = handle ? handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
  const yaEsta = escapado ? new RegExp(escapado + "(?!\\w)", "i").test([titulo, c.descripcion, cta, tags].join(" ")) : true;
  const mencion = handle && !yaEsta ? handle : "";

  const fijo = [titulo, cta, mencion, tags].filter(Boolean).join("\n").length + 6;
  let desc = limpio(c.descripcion);
  const presupuesto = Math.max(0, CAPTION_MAX - fijo);
  if (desc.length > presupuesto) desc = desc.slice(0, presupuesto).replace(/\s+\S*$/, "");
  return [titulo, desc, cta, mencion, tags].filter(Boolean).join("\n").slice(0, CAPTION_MAX);
}
