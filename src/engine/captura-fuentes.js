// Registro de fuentes ya vistas (evita repetir videos). Usa `bd` (Mongo) si existe;
// si no, un JSON en disco con fallback a memoria.
import fs from 'node:fs';
import path from 'node:path';

export function crearFuentes({ bd, archivo, nombre = 'fuentes_vistas' } = {}) {
  if (bd && typeof bd.collection === 'function') {
    const col = () => bd.collection(nombre);
    return {
      tipo: 'bd',
      async vista(id) { return !!(await col().findOne({ _id: id })); },
      async marcar(id, datos = {}) {
        await col().updateOne({ _id: id }, { $set: { ...datos, ts: new Date() } }, { upsert: true });
      },
      async podar(antesDe) {
        const r = await col().deleteMany({ ts: { $lt: antesDe } });
        return (r && r.deletedCount) || 0;
      },
    };
  }

  let mapa = null; // id -> ms
  const cargar = () => {
    if (mapa) return mapa;
    mapa = new Map();
    try {
      if (archivo && fs.existsSync(archivo)) {
        for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(archivo, 'utf8')))) mapa.set(k, Number(v) || 0);
      }
    } catch { /* archivo ilegible: memoria */ }
    return mapa;
  };
  const guardar = () => {
    if (!archivo) return;
    try {
      fs.mkdirSync(path.dirname(archivo), { recursive: true });
      fs.writeFileSync(archivo, JSON.stringify(Object.fromEntries(mapa)));
    } catch { /* sin disco escribible: queda en memoria */ }
  };
  return {
    tipo: 'archivo',
    async vista(id) { return cargar().has(id); },
    async marcar(id) { cargar().set(id, Date.now()); guardar(); },
    async podar(antesDe) {
      const lim = antesDe.getTime();
      let n = 0;
      for (const [k, v] of cargar()) if (v < lim) { mapa.delete(k); n++; }
      if (n) guardar();
      return n;
    },
  };
}
