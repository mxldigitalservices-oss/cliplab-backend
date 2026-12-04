import { gestorPunteros } from './punteroLinkSerie.js';

const PERFILES_INTENCION = {
  calma: { rate: '-4%', pitch: '-1Hz', ritmoCorte: 'suave' },
  sorpresa: { rate: '+10%', pitch: '+5Hz', ritmoCorte: 'dinamico' },
  tension: { rate: '-6%', pitch: '-3Hz', ritmoCorte: 'pausado' },
  giro: { rate: '+7%', pitch: '+3Hz', ritmoCorte: 'firme' },
  cierre: { rate: '-2%', pitch: '-2Hz', ritmoCorte: 'reflexivo' },
};

export function detectarIntencion(texto = '', esUltimoCorte = false) {
  if (esUltimoCorte) return 'cierre';
  const t = String(texto || '').toLowerCase();
  if (/(increible|sorpresa|no vas a creer|mira esto|bam|impacto)/.test(t)) return 'sorpresa';
  if (/(cuidado|peligro|ojo|secreto|error|problema|alerta)/.test(t)) return 'tension';
  if (/(pero|sin embargo|cambio|giro|al final|resulta que)/.test(t)) return 'giro';
  return 'calma';
}

export function perfilVozIntencion(intencion = 'calma') {
  return PERFILES_INTENCION[intencion] || PERFILES_INTENCION.calma;
}

export async function prepararNarracionCorte({
  url,
  duracionCorteSeg = 25,
  intencionManual = 'auto',
  leerMetaFn,
  sintetizarVozFn = null,
}) {
  const plan = await gestorPunteros.prepararSiguienteCorte({
    url,
    duracionCorteSeg,
    leerMetaFn,
  });

  if (!plan.listo) return plan;

  const intencion =
    intencionManual && intencionManual !== 'auto'
      ? intencionManual
      : detectarIntencion('', plan.corte.esUltimoCorte);

  const voz = perfilVozIntencion(intencion);
  const textoNarracion =
    `Parte ${plan.corte.numero} (${plan.corte.inicioSeg}s a ${plan.corte.finSeg}s): ` +
    `${plan.puntero.titulo}.`;

  let audioTemp = null;
  if (typeof sintetizarVozFn === 'function') {
    audioTemp = await sintetizarVozFn({
      texto: textoNarracion,
      rate: voz.rate,
      pitch: voz.pitch,
      intencion,
      corte: plan.corte,
    });
  }

  return {
    listo: true,
    videoTerminado: false,
    corte: plan.corte,
    puntero: plan.puntero,
    narracion: { intencion, voz, texto: textoNarracion, audioTemp },
    confirmarCorte: plan.confirmarCorte,
  };
}
