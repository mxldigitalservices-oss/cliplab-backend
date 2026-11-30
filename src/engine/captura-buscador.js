// Adaptador entre la captura y src/engine/youtube-buscador.js (buscarVideosRecientes / triangularTendencias).
// OPCIONES_* es el UNICO lugar donde se traduce el contrato de captura al de youtube-buscador.

// buscarVideosRecientes se llama con UN objeto de opciones. Los alias q/query y max/maxResults
// cubren los nombres habituales; ajusta aqui si el modulo real usa otros.
export const OPCIONES_BUSQUEDA = ({ q, vivo, max, horasAtras }) => ({
  q,
  query: q,
  max,
  maxResults: max,
  horasAtras,
  eventType: vivo ? 'live' : undefined,
  type: 'video',
});

// Contrato real: triangularTendencias({ temas, maxPorTema, horasAtras })
//   -> { palabrasCalientes, totalCandidatos, ganador, ranking }
export const OPCIONES_TENDENCIAS = ({ tema, maxPorTema, horasAtras }) => ({
  temas: [tema],
  maxPorTema,
  horasAtras,
});

const pick = (...v) => v.find((x) => x !== undefined && x !== null && x !== '');

export function normalizarVideo(x) {
  if (!x || typeof x !== 'object') return null;
  const id = pick(x.videoId, x.id && x.id.videoId, typeof x.id === 'string' ? x.id : undefined);
  if (!id) return null;
  const sn = x.snippet || {};
  const live = pick(x.liveBroadcastContent, sn.liveBroadcastContent, x.vivo === true ? 'live' : undefined);
  return {
    id: String(id),
    url: pick(x.url, `https://www.youtube.com/watch?v=${id}`),
    titulo: pick(x.titulo, x.title, sn.title, ''),
    enVivo: live === 'live',
  };
}

function aLista(r) {
  if (Array.isArray(r)) return r;
  if (r && typeof r === 'object') return r.items || r.videos || r.resultados || [];
  return [];
}

const aTexto = (x) =>
  typeof x === 'string'
    ? x
    : pick(x && x.palabra, x && x.termino, x && x.consulta, x && x.query, x && x.texto, x && x.titulo, x && x.title);

// Usa palabrasCalientes y, si viene vacia, ranking.
export function normalizarConsultas(r) {
  const fuente = r && !Array.isArray(r) && typeof r === 'object'
    ? (aLista(r.palabrasCalientes).length ? r.palabrasCalientes : r.ranking)
    : r;
  const vistos = new Set();
  return aLista(fuente)
    .map(aTexto)
    .filter((x) => typeof x === 'string' && x.trim())
    .map((x) => x.trim())
    .filter((x) => !vistos.has(x.toLowerCase()) && vistos.add(x.toLowerCase()));
}

// yt = import * as yt from './youtube-buscador.js'
export function crearBuscadorYoutube(yt, { estadoFn, maxPorTema = 8, horasAtras = 48 } = {}) {
  if (typeof yt.buscarVideosRecientes !== 'function') {
    throw new Error('youtube-buscador.js no exporta buscarVideosRecientes');
  }
  const out = {
    ultimaBusqueda: null,
    async buscar({ q, vivo, max }) {
      const crudos = aLista(await yt.buscarVideosRecientes(OPCIONES_BUSQUEDA({ q, vivo, max, horasAtras })));
      out.ultimaBusqueda = { q, vivo: Boolean(vivo), totalCrudos: crudos.length, fecha: new Date().toISOString() };
        return crudos
        .map(normalizarVideo)
        .filter(Boolean)
        .filter((v) => (vivo ? v.enVivo : !v.enVivo)); // vivo: solo directos; grabado: excluye directos
    },
  };
  if (typeof estadoFn === 'function') out.estado = estadoFn;
  if (typeof yt.triangularTendencias === 'function') {
    out.tendencias = async (tema) =>
      normalizarConsultas(await yt.triangularTendencias(OPCIONES_TENDENCIAS({ tema, maxPorTema, horasAtras })));
  }
  return out;
}
