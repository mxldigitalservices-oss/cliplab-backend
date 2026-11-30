# Integracion (ESM) - cableado en src/routes/index.js o arranque

    import * as youtube from '../engine/youtube-buscador.js';
    import { montarCaptura } from '../engine/captura-arranque.js';

    const cap = montarCaptura({
      almacen, bd, config, youtube,
      requireMasterKey,                 // el middleware existente
      bitacora: <tu funcion de bitacora>,   // opcional
      estadoFn: <opcional: () => ({ frenado })>,
      // opsAlmacen: { agregar: (clip) => ..., eliminar: (id) => ... },  // solo si tu almacen usa otros nombres
    });
    router.use('/captura', cap.router);   // queda en /api/captura

Clips: se guardan en config.clipsDir y se registran con { id, estado:'listo', url:'/clips/<archivo>.mp4', ... },
que es lo que barrido-cola.js toma via almacen.clipsDonde. Programador y barrido no se tocan ni se invocan.

Almacen: se necesita escritura. Por defecto se buscan agregarClip|guardarClip|crearClip|addClip|registrarClip y
eliminarClip|borrarClip|removerClip|quitarClip|deleteClip; si no hay ninguno, montarCaptura falla al arrancar con un
mensaje claro (usa opsAlmacen). eliminar recibe el id del clip.
Cola: con bd se usa cliplab_cola ({ clipId, estado }); un clip con trabajo queued/running no se limpia.
Sin bd: fuentes vistas en JSON (DATA_DIR) con fallback en memoria, y solo rige el periodo de gracia.

Variables: CAPTURA_AUTO=1, CAPTURA_CADA_MIN=20, CAPTURA_MAX_LISTOS=12, CAPTURA_GRACIA_MIN=10, CAPTURA_VIVO_SEG=300,
CAPTURA_MIN_PUNTAJE=0.6, CAPTURA_MAX_POR_TEMA=8, CAPTURA_HORAS_ATRAS=48, CAPTURA_TEMATICAS='{"deportes":["..."]}'.
yt-dlp usa el formato bv*[height<=720]+ba/b[height<=720]/best.
