/* eslint-disable no-console */
/**
 * Ponta a ponta do gate de sessão do painel, contra o servidor standalone real
 * (o mesmo `node server.js` que o Dockerfile sobe).
 *
 * Uso:
 *   npm run build        # sem SESSION_SECRET / NUPIDENTITY_CLIENT_SECRET, como o Dockerfile
 *   npm run test:e2e
 *
 * O que prova:
 *  - sem nenhum segredo de sessão em produção, o painel responde 503 (não
 *    redireciona, não autentica) e o site público segue de pé;
 *  - um cookie assinado com o antigo texto fixo de reserva NÃO autentica mais;
 *  - o segredo é lido em tempo de execução (o build é feito sem variáveis e o
 *    mesmo build passa a aceitar a sessão quando a variável existe no processo);
 *  - com as variáveis de hoje definidas, o comportamento é o de antes.
 *
 * Nenhuma chamada externa: só o servidor local em 127.0.0.1.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import * as jose from "jose";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STANDALONE_DIR = path.join(ROOT, ".next", "standalone");
const SERVER_JS = path.join(STANDALONE_DIR, "server.js");

// Texto fixo que o código antigo usava quando faltavam as duas variáveis.
// Está no histórico público do repositório: qualquer pessoa conseguia assinar
// uma sessão de administrador com ele.
const LEGACY_FIXED_FALLBACK = "nuptechs-fallback-secret-change-me";

const COOKIE_NAME = "nuptechs_session";
const PROTECTED_PATHS = ["/admin", "/admin/leads", "/admin-assets/x.css", "/docs/arquitetura", "/downloads/x.apk", "/arquitetura"];
const SECRET_VARS = ["SESSION_SECRET", "NUPIDENTITY_CLIENT_SECRET"];

async function signSession(secret, { alg = "HS256" } = {}) {
  return new jose.SignJWT({
    user: { sub: "e2e-user", name: "E2E", email: "e2e@example.test" },
    permissions: ["nuptechs:admin"],
  })
    .setProtectedHeader({ alg })
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(secret));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Sobe o servidor standalone com NODE_ENV=production e só as variáveis dadas. */
async function startServer(extraEnv) {
  assert.ok(
    existsSync(SERVER_JS),
    `Build ausente (${SERVER_JS}). Rode "npm run build" antes de "npm run test:e2e".`,
  );
  const port = await freePort();
  const env = { ...process.env, ...extraEnv, NODE_ENV: "production", PORT: String(port), HOSTNAME: "127.0.0.1" };
  for (const name of SECRET_VARS) {
    if (!(name in extraEnv)) delete env[name];
  }
  // Nenhum teste aqui deve tocar banco ou serviço externo.
  delete env.DATABASE_URL;

  const child = spawn(process.execPath, ["server.js"], { cwd: STANDALONE_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (d) => (logs += d));
  child.stderr.on("data", (d) => (logs += d));

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`servidor saiu com código ${child.exitCode}:\n${logs}`);
    try {
      await fetch(`${base}/robots.txt`, { redirect: "manual" });
      break;
    } catch {
      if (Date.now() > deadline) {
        child.kill("SIGKILL");
        throw new Error(`servidor não respondeu em 30s:\n${logs}`);
      }
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  return {
    base,
    logs: () => logs,
    get: (pathname, cookie) =>
      fetch(`${base}${pathname}`, {
        redirect: "manual",
        headers: cookie ? { cookie: `${COOKIE_NAME}=${cookie}` } : {},
      }),
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve();
        child.once("exit", () => resolve());
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 3000).unref();
      }),
  };
}

test("produção SEM segredo de sessão: painel nega com 503 e o site público segue de pé", async (t) => {
  const srv = await startServer({});
  t.after(() => srv.stop());
  const forged = await signSession(LEGACY_FIXED_FALLBACK);

  await t.test("site público continua respondendo", async () => {
    const res = await srv.get("/");
    assert.equal(res.status, 200);
    const robots = await srv.get("/robots.txt");
    assert.equal(robots.status, 200);
  });

  for (const p of PROTECTED_PATHS) {
    await t.test(`${p} sem cookie responde 503, sem redirecionar para o login`, async () => {
      const res = await srv.get(p);
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("location"), null);
      assert.match(await res.text(), /Painel indispon/);
    });
  }

  await t.test("cookie assinado com o antigo texto fixo NÃO abre /admin", async () => {
    const res = await srv.get("/admin", forged);
    assert.equal(res.status, 503);
  });

  await t.test("cookie assinado com o antigo texto fixo NÃO autentica em /api/auth/me", async () => {
    const res = await srv.get("/api/auth/me", forged);
    assert.equal(res.status, 401);
    assert.equal((await res.json()).authenticated, false);
  });

  await t.test("cookie assinado com o antigo texto fixo NÃO autentica em /api/admin/*", async () => {
    const res = await srv.get("/api/admin/leads", forged);
    assert.equal(res.status, 401);
  });

  await t.test("login responde 503 em vez de iniciar o fluxo", async () => {
    const res = await srv.get("/api/auth/login?returnTo=%2Fadmin");
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("location"), null);
    assert.match(await res.text(), /Login indispon/);
  });

  await t.test("callback responde 503 em vez de trocar o código", async () => {
    const res = await srv.get("/api/auth/callback?code=x&state=y");
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("location"), null);
  });

  await t.test("o log nomeia as variáveis faltantes e não derruba o processo", async () => {
    assert.match(srv.logs(), /SESSION_SECRET/);
    assert.match(srv.logs(), /NUPIDENTITY_CLIENT_SECRET/);
    const res = await srv.get("/");
    assert.equal(res.status, 200);
  });
});

test("produção COM SESSION_SECRET e NUPIDENTITY_CLIENT_SECRET (definidas só em execução): comportamento de hoje", async (t) => {
  const sessionSecret = randomBytes(32).toString("hex");
  const srv = await startServer({
    SESSION_SECRET: sessionSecret,
    NUPIDENTITY_CLIENT_SECRET: randomBytes(16).toString("hex"),
  });
  t.after(() => srv.stop());

  await t.test("/admin sem cookie redireciona para o login com returnTo", async () => {
    const res = await srv.get("/admin/leads?x=1");
    assert.equal(res.status, 307);
    const loc = new URL(res.headers.get("location"));
    assert.equal(loc.pathname, "/api/auth/login");
    assert.equal(loc.searchParams.get("returnTo"), "/admin/leads?x=1");
  });

  await t.test("sessão assinada com o segredo configurado abre /admin e /api/auth/me", async () => {
    const good = await signSession(sessionSecret);
    assert.equal((await srv.get("/admin", good)).status, 200);
    const me = await srv.get("/api/auth/me", good);
    assert.equal(me.status, 200);
    const body = await me.json();
    assert.equal(body.authenticated, true);
    assert.deepEqual(body.permissions, ["nuptechs:admin"]);
  });

  await t.test("cookie assinado com o antigo texto fixo é recusado (volta ao login / 401)", async () => {
    const forged = await signSession(LEGACY_FIXED_FALLBACK);
    assert.equal((await srv.get("/admin", forged)).status, 307);
    assert.equal((await srv.get("/api/auth/me", forged)).status, 401);
  });

  await t.test("sessão só vale em HS256 (HS384 com o mesmo segredo é recusada)", async () => {
    const hs384 = await signSession(sessionSecret, { alg: "HS384" });
    assert.equal((await srv.get("/admin", hs384)).status, 307);
    assert.equal((await srv.get("/api/auth/me", hs384)).status, 401);
  });

  await t.test("login inicia o fluxo no provedor de identidade", async () => {
    const res = await srv.get("/api/auth/login?returnTo=%2Fadmin");
    assert.equal(res.status, 307);
    assert.match(res.headers.get("location"), /\/api\/oidc\/authorize\?/);
  });
});

test("produção só com NUPIDENTITY_CLIENT_SECRET: a reserva entre as duas variáveis continua valendo", async (t) => {
  const clientSecret = randomBytes(32).toString("hex");
  const srv = await startServer({ NUPIDENTITY_CLIENT_SECRET: clientSecret });
  t.after(() => srv.stop());

  const good = await signSession(clientSecret);
  assert.equal((await srv.get("/admin", good)).status, 200);
  assert.equal((await srv.get("/api/auth/me", good)).status, 200);
  assert.equal((await srv.get("/admin")).status, 307);
  assert.equal((await srv.get("/api/auth/login")).status, 307);
});

test("produção com SESSION_SECRET mas sem NUPIDENTITY_CLIENT_SECRET: nada muda (sessão vale, login segue iniciando o fluxo)", async (t) => {
  const sessionSecret = randomBytes(32).toString("hex");
  const srv = await startServer({ SESSION_SECRET: sessionSecret });
  t.after(() => srv.stop());

  const good = await signSession(sessionSecret);
  assert.equal((await srv.get("/admin", good)).status, 200);
  assert.equal((await srv.get("/api/auth/me", good)).status, 200);
  assert.equal((await srv.get("/admin")).status, 307);

  const login = await srv.get("/api/auth/login");
  assert.equal(login.status, 307);
  assert.match(login.headers.get("location"), /\/api\/oidc\/authorize\?/);
});
