
// Funciones puras: plan de cortes y lectura de deteccion de negro/silencio.

export function planCortes(duracion, o = {}) {
  const durMin = o.durMin ?? 20;
  const durMax = o.durMax ?? 45;
  const margen = o.margen ?? 0.05;
  if (!(duracion > 0)) return [];
  const m = duracion * margen;
  const util = duracion - 2 * m;
  const n = util >= 4 * durMin ? 4 : util >= 3 * durMin ? 3 : 0;
  if (!n) return [];
  const L = Math.floor(Math.min(durMax, util / n));
  const paso = (util - L) / (n - 1);
  const r = (x) => Math.round(x * 100) / 100;
  return Array.from({ length: n }, (_, i) => ({
    indice: i,
    inicio: r(m + i * paso),
    duracion: L,
  }));
}

function sumar(re, texto) {
  let t = 0;
  let x;
  while ((x = re.exec(texto)) !== null) t += parseFloat(x[1]) || 0;
  return t;
}

// stderr de: ffmpeg -vf blackdetect -af silencedetect -f null -
export function parseDeteccion(stderr, duracion) {
  const txt = String(stderr || '');
  const negro = sumar(/black_duration:\s*([\d.]+)/g, txt);
  const silencio = sumar(/silence_duration:\s*([\d.]+)/g, txt);
  const d = duracion > 0 ? duracion : 1;
  return {
    ratioNegro: Math.min(1, negro / d),
    ratioSilencio: Math.min(1, silencio / d),
  };
}

export function puntuar({ ratioNegro, ratioSilencio }) {
  return Math.max(0, 1 - Math.max(ratioNegro, ratioSilencio));
}
