import test from 'node:test';
import assert from 'node:assert/strict';
import { planCortes, parseDeteccion, puntuar } from '../src/engine/captura-cortes.js';

test('planCortes: 4 cortes sin solaparse en video largo', () => {
  const p = planCortes(600);
  assert.equal(p.length, 4);
  for (let i = 1; i < p.length; i++) assert.ok(p[i].inicio >= p[i - 1].inicio + p[i - 1].duracion);
  assert.ok(p.every((c) => c.duracion <= 45 && c.inicio + c.duracion <= 600));
});
test('planCortes: 3 cortes en video medio, 0 si es muy corto', () => {
  assert.equal(planCortes(80).length, 3);
  assert.equal(planCortes(30).length, 0);
  assert.equal(planCortes(0).length, 0);
});
test('parseDeteccion y puntuar', () => {
  const err = '[blackdetect @ x] black_start:0 black_end:3 black_duration:3\n[silencedetect @ y] silence_duration: 6';
  const d = parseDeteccion(err, 30);
  assert.equal(d.ratioNegro, 0.1);
  assert.equal(d.ratioSilencio, 0.2);
  assert.equal(puntuar(d), 0.8);
});
