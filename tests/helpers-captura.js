// Fakes: coleccion Mongo minima (igualdad, $in, $nin, $lt) y almacen en memoria.
function coincide(doc, filtro) {
  return Object.entries(filtro).every(([k, v]) => {
    const x = doc[k];
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('$in' in v) return v.$in.includes(x);
      if ('$nin' in v) return !v.$nin.includes(x);
      if ('$lt' in v) return x < v.$lt;
    }
    return x === v;
  });
}
export function coleccion(inicial = []) {
  const docs = inicial.slice();
  return {
    docs,
    async findOne(f) { return docs.find((d) => coincide(d, f)) || null; },
    async insertOne(d) { docs.push(d); return { insertedId: d._id }; },
    async updateOne(f, u, o = {}) {
      const d = docs.find((x) => coincide(x, f));
      if (d) Object.assign(d, u.$set); else if (o.upsert) docs.push({ ...f, ...u.$set });
    },
    async deleteMany(f) {
      let c = 0;
      for (let i = docs.length - 1; i >= 0; i--) if (coincide(docs[i], f)) { docs.splice(i, 1); c++; }
      return { deletedCount: c };
    },
  };
}
export function crearBdFake(datos = {}) {
  const cols = {};
  const bd = { cols, collection(n) { return (cols[n] ||= coleccion(datos[n] || [])); } };
  ['cliplab_cola', 'fuentes_vistas'].forEach((n) => bd.collection(n));
  return bd;
}
export function crearAlmacenFake(clips = []) {
  return {
    clips,
    clipsDonde: (fn) => clips.filter(fn),
    agregarClip: (c) => { clips.push(c); return c; },
    eliminarClip: (id) => { const i = clips.findIndex((c) => c.id === id); if (i >= 0) clips.splice(i, 1); },
  };
}
