/**
 * Origem do nup-energy nos rewrites do next.config.js.
 *
 * Uso: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const CONFIG_PATH = require.resolve("../next.config.js");

// Endereço em uso antes da variável existir: tem de continuar sendo o padrão.
const DEFAULT_ORIGIN = "https://nup-energy-production.up.railway.app";

/** Carrega o next.config.js do zero com ENERGY_APP_ORIGIN = value (undefined = ausente). */
async function energyRewrites(value) {
  const before = process.env.ENERGY_APP_ORIGIN;
  if (value === undefined) delete process.env.ENERGY_APP_ORIGIN;
  else process.env.ENERGY_APP_ORIGIN = value;
  try {
    delete require.cache[CONFIG_PATH];
    const config = require(CONFIG_PATH);
    const all = await config.rewrites();
    assert.ok(Array.isArray(all), "rewrites() deve devolver uma lista");
    const energy = all.filter((r) => r.source.startsWith("/energiasolar") || r.source.startsWith("/energy-assets"));
    return { energy, total: all.length };
  } finally {
    delete require.cache[CONFIG_PATH];
    if (before === undefined) delete process.env.ENERGY_APP_ORIGIN;
    else process.env.ENERGY_APP_ORIGIN = before;
  }
}

const expected = (origin) => [
  { source: "/energiasolar", destination: origin },
  { source: "/energiasolar/:path*", destination: `${origin}/:path*` },
  { source: "/energy-assets/:path*", destination: `${origin}/energy-assets/:path*` },
];

test("sem ENERGY_APP_ORIGIN os três rewrites apontam para o endereço atual", async () => {
  assert.deepEqual((await energyRewrites(undefined)).energy, expected(DEFAULT_ORIGIN));
});

test("ENERGY_APP_ORIGIN vazia (ARG do Dockerfile não informado) também cai no endereço atual", async () => {
  assert.deepEqual((await energyRewrites("")).energy, expected(DEFAULT_ORIGIN));
});

test("ENERGY_APP_ORIGIN definida troca a origem dos três rewrites", async () => {
  assert.deepEqual((await energyRewrites("https://exemplo.test")).energy, expected("https://exemplo.test"));
});

test("barra final na variável não gera barra dupla no destino", async () => {
  assert.deepEqual((await energyRewrites("https://exemplo.test/")).energy, expected("https://exemplo.test"));
});

test("a variável não altera os demais rewrites", async () => {
  const semVar = await energyRewrites(undefined);
  const comVar = await energyRewrites("https://exemplo.test");
  assert.equal(comVar.total, semVar.total);
});
