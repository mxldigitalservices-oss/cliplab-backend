import { Router } from 'express';
import {
  CATEGORIAS_MARKETING,
  VENTANA_DIAS,
  cargarMarketing20,
  evaluarYRotarCategoria,
  activarVarianteManual,
  actualizarMetricasVariante
} from '../engine/marketing20.js';

const router = Router();

router.get('/estado', (req, res) => {
  const estado = cargarMarketing20();
  const categoria = CATEGORIAS_MARKETING.includes(req.query.categoria) ? req.query.categoria : 'noticias';
  res.json({
    ok: true,
    ventanaDias: VENTANA_DIAS,
    categorias: CATEGORIAS_MARKETING,
    categoriaActual: categoria,
    variantes: estado.categorias[categoria],
    todas: estado.categorias,
    actualizadoEn: estado.actualizadoEn
  });
});

router.post('/activar', (req, res) => {
  try {
    const { categoria, varianteId } = req.body || {};
    const out = activarVarianteManual(categoria, varianteId);
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/metricas', (req, res) => {
  try {
    const { categoria, varianteId, reproducciones, impresiones, interacciones, umbralReproducciones } = req.body || {};
    const out = actualizarMetricasVariante(categoria, varianteId, {
      reproducciones,
      impresiones,
      interacciones,
      umbralReproducciones
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

router.post('/evaluar-7dias', (req, res) => {
  try {
    const { categoria, simularDias, forzarVentana } = req.body || {};
    const out = evaluarYRotarCategoria(categoria || 'noticias', {
      simularDias: simularDias !== undefined && simularDias !== '' ? Number(simularDias) : null,
      forzarVentana: Boolean(forzarVentana)
    });
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

export default router;
