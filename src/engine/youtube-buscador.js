import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const TEMAS_POR_DEFECTO = {
  debates: ["debate de pareja podcast rd", "entrevista callejera republica dominicana", "infidelidad o lealtad debate"],
  denuncias: ["denuncia ciudadana republica dominicana", "programa de opinion rd hoy", "noticias impacto santo domingo"],
  historias: ["historia de superacion entrevista rd", "testimonio impactante podcast", "casos de la vida real historias"],
  reality: ["la casa de alofoke momentos", "la casa de los trucos", "reality show republica dominicana"],
  noticias: ["noticias republica dominicana hoy", "ultimas noticias RD hoy"],
};

function fechaCorteIso(horasAtras = 36) {
  const ms = Math.max(1, Number(horasAtras) || 36) * 3600 * 1000;
  return new Date(Date.now() - ms).toISOString();
}

export async function buscarVideosRecientes({
  temas = ["debates", "reality", "denuncias", "historias"],
  consulta,
  maxPorTema = 4,
  horasAtras = 36,
  ytdlpBin = process.env.YTDLP_BIN || "/usr/local/bin/yt-dlp",
  apiKey = process.env.YOUTUBE_API_KEY || "",
} = {}) {
  const limite = Math.min(15, Math.max(1, Number(maxPorTema) || 4));
  const corteIso = fechaCorteIso(horasAtras);

  const queries = consulta
    ? [{ tema: "personalizada", q: String(consulta).trim() }]
    : (Array.isArray(temas) ? temas : String(temas).split(","))
        .map((t) => String(t).trim().toLowerCase())
        .filter(Boolean)
        .flatMap((tema) =>
          (TEMAS_POR_DEFECTO[tema] || [`${tema} republica dominicana hoy`]).map((q) => ({
            tema,
            q,
          }))
        );

  const resultados = [];
  const vistos = new Set();

  for (const item of queries) {
    if (apiKey) {
      const url = new URL("https://www.googleapis.com/youtube/v3/search");
      url.searchParams.set("part", "snippet");
      url.searchParams.set("type", "video");
      url.searchParams.set("order", "date");
      url.searchParams.set("maxResults", String(limite));
      url.searchParams.set("publishedAfter", corteIso);
      url.searchParams.set("q", item.q);
      url.searchParams.set("key", apiKey);

      const resp = await fetch(url);
      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error(`YouTube API error (${resp.status}): ${txt.slice(0, 200)}`);
      }
      const data = await resp.json();

      for (const entry of data.items || []) {
        const videoId = entry?.id?.videoId;
        if (!videoId || vistos.has(videoId)) continue;
        vistos.add(videoId);
        resultados.push({
          id: videoId,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          titulo: entry?.snippet?.title || "",
          canal: entry?.snippet?.channelTitle || "",
          publicadoEn: entry?.snippet?.publishedAt || null,
          tema: item.tema,
          miniatura: entry?.snippet?.thumbnails?.high?.url || entry?.snippet?.thumbnails?.medium?.url || entry?.snippet?.thumbnails?.default?.url || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),
        thumbnail: entry?.snippet?.thumbnails?.high?.url || entry?.snippet?.thumbnails?.medium?.url || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),
        imagen: entry?.snippet?.thumbnails?.high?.url || entry?.snippet?.thumbnails?.medium?.url || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),
        fuenteBusqueda: "youtube-data-api",
      });
      }
    } else {
      const { stdout } = await execFileAsync(
        ytdlpBin,
        [
          "--flat-playlist",
          "--dump-json",
          "--no-warnings",
          `ytsearch${limite}:${item.q}`,
        ],
        { timeout: 45000 }
      );

      for (const linea of stdout.split("\n")) {
        if (!linea.trim()) continue;
        let info;
        try {
          info = JSON.parse(linea);
        } catch {
          continue;
        }
        const videoId = info?.id;
        if (!videoId || vistos.has(videoId)) continue;
        vistos.add(videoId);
        resultados.push({
          id: videoId,
          url: info?.webpage_url || `https://www.youtube.com/watch?v=${videoId}`,
          titulo: info?.title || "",
          canal: info?.channel || info?.uploader || "",
          publicadoEn: info?.upload_date || null,
          tema: item.tema,
          miniatura: info?.thumbnail || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),
        thumbnail: info?.thumbnail || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),
        imagen: info?.thumbnail || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),
        fuenteBusqueda: "yt-dlp-search",
      });
      }
    }
  }

  return resultados;
}

function extraerTerminos(textos = []) {
  const conteo = new Map();
  const stop = new Set([
    'para', 'como', 'que', 'los', 'las', 'del', 'por', 'con', 'una', 'uno',
    'hoy', 'mas', 'más', 'sin', 'sobre', 'desde', 'hasta', 'este', 'esta',
    'estos', 'estas', 'en', 'el', 'la', 'de', 'y', 'a', 'un', 'al', 'se', 'lo',
  ]);

  for (const raw of textos) {
    const tokens = String(raw || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9#\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !stop.has(t));

    for (const tok of tokens) {
      conteo.set(tok, (conteo.get(tok) || 0) + 1);
    }
  }

  return [...conteo.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([palabra]) => palabra);
}

export async function triangularTendencias({
  temas = ['noticias', 'politica', 'deportes'],
  maxPorTema = 2,
  horasAtras = 36,
  publicacionesRecientes = [],
  hashtagsBase = ['#NoticiasRD', '#RepublicaDominicana', '#TendenciaRD'],
} = {}) {
  const textosRed = publicacionesRecientes.flatMap((p) => [
    p?.titulo,
    p?.texto,
    p?.caption,
    ...(Array.isArray(p?.hashtags) ? p.hashtags : []),
  ]);

  const palabrasCalientes = extraerTerminos(textosRed);
  const consultaGuiada = palabrasCalientes.slice(0, 4).join(' ');

  const baseVideos = await buscarVideosRecientes({
    temas,
    maxPorTema,
    horasAtras,
  });

  const guiadosVideos = consultaGuiada
    ? await buscarVideosRecientes({
        consulta: `${consultaGuiada} republica dominicana`,
        maxPorTema: Math.max(2, Number(maxPorTema) || 2),
        horasAtras,
      })
    : [];

  const mapa = new Map();

  for (const vid of [...baseVideos, ...guiadosVideos]) {
    if (!vid?.id) continue;
    const actual = mapa.get(vid.id);
    if (!actual) {
      mapa.set(vid.id, {
        ...vid,
        apariciones: 1,
        score: 20,
        coincidenciasRed: [],
      });
    } else {
      actual.apariciones += 1;
      actual.score += 30;
    }
  }

  const candidatos = [...mapa.values()].map((item) => {
    const tituloNorm = String(item.titulo || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    const coincidencias = palabrasCalientes.filter(
      (pal) => !pal.startsWith('#') && tituloNorm.includes(pal)
    );

    const score = item.score + coincidencias.length * 15;
    const hashtagsSugeridos = [
      ...new Set([
        ...hashtagsBase,
        ...coincidencias.map((c) => `#${c.replace(/[^a-z0-9]/gi, '')}`),
      ]),
    ].slice(0, 6);

    return {
      ...item,
      score,
      coincidenciasRed: coincidencias,
      hashtagsSugeridos,
    };
  });

  candidatos.sort((a, b) => b.score - a.score);

  return {
    palabrasCalientes,
    totalCandidatos: candidatos.length,
    ganador: candidatos[0] || null,
    ranking: candidatos,
  };
}
