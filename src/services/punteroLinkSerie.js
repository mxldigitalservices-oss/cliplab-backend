import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export function normalizarLink(urlRaw = '') {
  const s = String(urlRaw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    u.hash = '';
    return u.toString();
  } catch {
    return s;
  }
}

export function crearGestorPunteros({ rutaArchivo = path.resolve(process.cwd(), 'data/punteros-series.json') } = {}) {
  let estado = { links: {} };
  let cargada = false;

  async function cargar() {
    if (cargada) return;
    try {
      const raw = await fs.readFile(rutaArchivo, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.links === 'object') {
        estado.links = parsed.links;
      }
    } catch {
      estado.links = {};
    }
    cargada = true;
  }

  async function guardar() {
    await fs.mkdir(path.dirname(rutaArchivo), { recursive: true });
    const tmp = `${rutaArchivo}.${process.pid}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(estado, null, 2), 'utf8');
    await fs.rename(tmp, rutaArchivo);
  }

  async function prepararSiguienteCorte({ url, duracionCorteSeg = 25, leerMetaFn }) {
    await cargar();
    const clave = normalizarLink(url);
    if (!clave) throw new Error('Link invalido o vacio');

    const hashId = crypto.createHash('sha1').update(clave).digest('hex').slice(0, 10);
    let puntero = estado.links[clave];

    if (!puntero) {
      if (typeof leerMetaFn !== 'function') {
        throw new Error('Falta leerMetaFn para la lectura inicial del link');
      }
      const meta = await leerMetaFn(clave);
      const finTotalSeg = Math.max(1, Number(meta?.duracionTotalSeg) || 0);
      puntero = {
        id: `ptr_${hashId}`,
        url: clave,
        titulo: meta?.titulo || 'Serie sin titulo',
        inicioSeg: 0,
        finTotalSeg,
        cursorSeg: 0,
        corteActual: 0,
        completado: false,
        actualizadoEn: new Date().toISOString(),
      };
      estado.links[clave] = puntero;
      await guardar();
    }

    if (puntero.completado || puntero.cursorSeg >= puntero.finTotalSeg) {
      puntero.completado = true;
      puntero.actualizadoEn = new Date().toISOString();
      await guardar();
      return {
        listo: false,
        videoTerminado: true,
        puntero,
        mensaje: 'El video entero ya se completo; no quedan mas cortes en este link.',
      };
    }

    const paso = Math.max(5, Number(duracionCorteSeg) || 25);
    const inicioCorte = puntero.cursorSeg;
    const finCorte = Math.min(inicioCorte + paso, puntero.finTotalSeg);
    const numeroCorte = puntero.corteActual + 1;
    const esUltimoCorte = finCorte >= puntero.finTotalSeg;

    return {
      listo: true,
      videoTerminado: false,
      corte: {
        numero: numeroCorte,
        inicioSeg: inicioCorte,
        finSeg: finCorte,
        duracionSeg: Math.max(1, finCorte - inicioCorte),
        esUltimoCorte,
        restanteSeg: Math.max(0, puntero.finTotalSeg - finCorte),
      },
      puntero,
      async confirmarCorte({ episodioRenderizado } = {}) {
        puntero.cursorSeg = finCorte;
        puntero.corteActual = numeroCorte;
        puntero.completado = esUltimoCorte;
        puntero.ultimoEpisodioId = episodioRenderizado?.id || null;
        puntero.actualizadoEn = new Date().toISOString();
        estado.links[clave] = puntero;
        await guardar();
        return puntero;
      },
    };
  }

  return { cargar, prepararSiguienteCorte, normalizarLink };
}

export const gestorPunteros = crearGestorPunteros();
export default gestorPunteros;
