/**
 * Testes unitários do segredo de sessão do painel (lib/session-secret.ts).
 *
 * Uso: npm test   (Node >= 22.18: importa o .ts direto, sem dependência nova)
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as jose from "jose";
import {
  resolveSessionSecret,
  SessionSecretMissingError,
  SESSION_SECRET_ENV_VARS,
} from "../lib/session-secret.ts";

// Texto fixo que o código antigo usava quando faltavam as duas variáveis.
const LEGACY_FIXED_FALLBACK = "nuptechs-fallback-secret-change-me";

const bytes = (s) => new TextEncoder().encode(s);

test("produção sem nenhuma das duas variáveis: não há segredo (null)", () => {
  assert.equal(resolveSessionSecret({ NODE_ENV: "production" }), null);
  // Variável presente mas vazia conta como ausente (mesma regra do `||` de antes).
  assert.equal(
    resolveSessionSecret({ NODE_ENV: "production", SESSION_SECRET: "", NUPIDENTITY_CLIENT_SECRET: "" }),
    null,
  );
});

test("NODE_ENV ausente ou desconhecido falha fechado (null), nunca cai em segredo de desenvolvimento", () => {
  assert.equal(resolveSessionSecret({}), null);
  assert.equal(resolveSessionSecret({ NODE_ENV: undefined }), null);
  assert.equal(resolveSessionSecret({ NODE_ENV: "staging" }), null);
  assert.equal(resolveSessionSecret({ NODE_ENV: "Production" }), null);
});

test("SESSION_SECRET definida: usa exatamente os bytes dela (comportamento de hoje)", () => {
  assert.deepEqual(
    resolveSessionSecret({ NODE_ENV: "production", SESSION_SECRET: "valor-a", NUPIDENTITY_CLIENT_SECRET: "valor-b" }),
    bytes("valor-a"),
  );
});

test("só NUPIDENTITY_CLIENT_SECRET definida: a reserva entre as duas variáveis é mantida", () => {
  assert.deepEqual(
    resolveSessionSecret({ NODE_ENV: "production", NUPIDENTITY_CLIENT_SECRET: "valor-b" }),
    bytes("valor-b"),
  );
  assert.deepEqual(
    resolveSessionSecret({ NODE_ENV: "production", SESSION_SECRET: "", NUPIDENTITY_CLIENT_SECRET: "valor-b" }),
    bytes("valor-b"),
  );
});

test("development/test sem variáveis: segredo de desenvolvimento, com aviso uma única vez", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const dev = resolveSessionSecret({ NODE_ENV: "development" });
  const tst = resolveSessionSecret({ NODE_ENV: "test" });
  assert.ok(dev instanceof Uint8Array && dev.length > 0);
  assert.deepEqual(tst, dev);
  // O segredo de desenvolvimento não é o antigo texto fixo.
  assert.notDeepEqual(dev, bytes(LEGACY_FIXED_FALLBACK));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /SESSION_SECRET/);
});

test("cookie assinado com o antigo texto fixo não é aceito em nenhum ambiente sem variáveis", async (t) => {
  t.mock.method(console, "warn", () => {});
  const forged = await new jose.SignJWT({ user: { sub: "x" }, permissions: ["nuptechs:admin"] })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(bytes(LEGACY_FIXED_FALLBACK));

  // Produção: não existe segredo com que verificar — a sessão é negada.
  assert.equal(resolveSessionSecret({ NODE_ENV: "production" }), null);

  // Desenvolvimento: o segredo de desenvolvimento não valida o cookie forjado.
  const dev = resolveSessionSecret({ NODE_ENV: "development" });
  await assert.rejects(jose.jwtVerify(forged, dev, { algorithms: ["HS256"] }), /signature verification failed/);
});

test("erro tipado e lista das variáveis para os chamadores", () => {
  const err = new SessionSecretMissingError();
  assert.ok(err instanceof Error);
  assert.equal(err.name, "SessionSecretMissingError");
  assert.match(err.message, /SESSION_SECRET/);
  assert.match(err.message, /NUPIDENTITY_CLIENT_SECRET/);
  assert.deepEqual([...SESSION_SECRET_ENV_VARS], ["SESSION_SECRET", "NUPIDENTITY_CLIENT_SECRET"]);
});
