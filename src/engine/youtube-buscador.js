import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const TEMAS_POR_DEFECTO = {
  noticias: ["noticias republica dominicana hoy", "ultimas noticias RD hoy"],
  politica: ["politica republica dominicana hoy", "congreso presidencia RD noticias"],
  deportes: ["deportes republica dominicana hoy", "lidom beisbol noticias RD hoy"],
};

function fechaCorteIso(horasAtras = 36) {
  const ms = Math.max(1, Number(horasAtras) || 36) * 3600 * 1000;
  return new Date(Date.now() - ms).toISOString();
}

export async function buscarVideosRecientes({
  temas = ["noticias", "politica", "deportes"],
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
          fuenteBusqueda: "yt-dlp-search",
        });
      }
    }
  }

  return resultados;
}
