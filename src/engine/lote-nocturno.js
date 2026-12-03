const CINCO_MIN_MS = 5 * 60 * 1000;

export function resolverHoraBaseMedianoche(ahoraMs = Date.now()) {
  const fecha = new Date(ahoraMs);
  const medianocheHoy = new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate(), 0, 0, 0, 0).getTime();
  const hora = fecha.getHours();
  if (hora >= 0 && hora < 6) return ahoraMs;
  return Math.max(ahoraMs, medianocheHoy + 24 * 60 * 60 * 1000);
}

export async function programarLoteCada5Min({ pendientes = [], programarItem, baseMs = resolverHoraBaseMedianoche(), pasoMs = CINCO_MIN_MS }) {
  if (typeof programarItem !== "function") throw new Error("programarItem debe ser una función");
  const resultados = [];
  for (let i = 0; i < pendientes.length; i++) {
    const item = pendientes[i];
    const scheduledAt = new Date(baseMs + i * pasoMs).toISOString();
    const resultado = await programarItem(item, scheduledAt, i);
    resultados.push({ indice: i, scheduledAt, item, resultado });
  }
  return { total: resultados.length, pasoMinutos: pasoMs / (60 * 1000), inicioIso: new Date(baseMs).toISOString(), finIso: resultados.length ? resultados[resultados.length - 1].scheduledAt : new Date(baseMs).toISOString(), resultados };
}

export async function ejecutarLoteNocturno({ obtenerPendientes, programarItem, inmediato = false, pasoMs = CINCO_MIN_MS }) {
  if (typeof obtenerPendientes !== "function") throw new Error("obtenerPendientes debe ser una función");
  const pendientes = await obtenerPendientes();
  if (!Array.isArray(pendientes) || pendientes.length === 0) return { total: 0, pasoMinutos: pasoMs / (60 * 1000), resultados: [] };
  const baseMs = inmediato ? Date.now() : resolverHoraBaseMedianoche(Date.now());
  return programarLoteCada5Min({ pendientes, programarItem, baseMs, pasoMs });
}

export function iniciarDisparadorMedianoche({ obtenerPendientes, programarItem, pasoMs = CINCO_MIN_MS }) {
  let ultimoDiaEjecutado = "";
  const timer = setInterval(async () => {
    const ahora = new Date();
    const claveDia = ahora.getFullYear() + "-" + (ahora.getMonth() + 1) + "-" + ahora.getDate();
    if (ahora.getHours() === 0 && ahora.getMinutes() === 0 && ultimoDiaEjecutado !== claveDia) {
      ultimoDiaEjecutado = claveDia;
      try { await ejecutarLoteNocturno({ obtenerPendientes, programarItem, inmediato: false, pasoMs }); }
      catch (err) { console.error("Error ejecutando lote de medianoche:", err); }
    }
  }, 60 * 1000);
  if (timer.unref) timer.unref();
  return () => clearInterval(timer);
}
