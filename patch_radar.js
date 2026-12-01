const fs = require("fs");
const file = "src/engine/youtube-buscador.js";
let code = fs.readFileSync(file, "utf8");

code = code.replace(
  /fuenteBusqueda:\s*"youtube-data-api",?\s*\n\s*\}\);/g,
  (m) => {
    if (m.includes("miniatura:")) return m;
    return `miniatura: entry?.snippet?.thumbnails?.high?.url || entry?.snippet?.thumbnails?.medium?.url || entry?.snippet?.thumbnails?.default?.url || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),\n        thumbnail: entry?.snippet?.thumbnails?.high?.url || entry?.snippet?.thumbnails?.medium?.url || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),\n        imagen: entry?.snippet?.thumbnails?.high?.url || entry?.snippet?.thumbnails?.medium?.url || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),\n        fuenteBusqueda: "youtube-data-api",\n      });`;
  }
);

code = code.replace(
  /fuenteBusqueda:\s*"yt-dlp-search",?\s*\n\s*\}\);/g,
  (m) => {
    if (m.includes("miniatura:")) return m;
    return `miniatura: info?.thumbnail || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),\n        thumbnail: info?.thumbnail || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),\n        imagen: info?.thumbnail || ("https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg"),\n        fuenteBusqueda: "yt-dlp-search",\n      });`;
  }
);

fs.writeFileSync(file, code, "utf8");
console.log("Miniaturas agregadas a resultados de youtube-buscador.js");
