
import express from 'express';
import { limpiarUsados } from '../engine/captura-limpieza.js';

// proteger: middleware de auth existente (p. ej. requireMasterKey). Si no se pasa, no se protege.
export function crearRutaCaptura({ captura, repo, rm, log = () => {}, proteger }) {
  const router = express.Router();
  router.use(express.json());
  if (proteger) router.use(proteger);
  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ ok: false, error: e.message }));

  router.get('/estado', (req, res) => res.json({ ok: true, ...captura.estado() }));

  router.post('/tematica', wrap(async (req, res) => {
    const { tema, max } = req.body || {};
    if (!tema) return res.status(400).json({ ok: false, error: 'tema requerido' });
    res.json({ ok: true, ...(await captura.capturarTematica(tema, { max })) });
  }));

  router.post('/enlace', wrap(async (req, res) => {
    const { url } = req.body || {};
    if (!/^https?:\/\//i.test(url || '')) return res.status(400).json({ ok: false, error: 'url invalida' });
    res.json({ ok: true, ...(await captura.capturarEnlace(req.body)) });
  }));

  router.post('/limpiar', wrap(async (req, res) => {
    res.json({ ok: true, ...(await limpiarUsados({ repo, rm, log })) });
  }));

  
  router.post('/ejecutar', wrap(async (req, res) => {
    const r = await captura.capturarTodas({ forzar: true });
    res.json({ ok: true, ...r });
  }));

  return router;
}
