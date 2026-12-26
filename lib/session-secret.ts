/**
 * Segredo que assina e verifica o cookie de sessão do painel (`nuptechs_session`).
 *
 * Fonte única para `middleware.ts` (runtime Edge) e `lib/auth.ts` (runtime Node).
 * Módulo puro: sem imports de `next`, só sintaxe apagável de TypeScript — os
 * testes em `tests/*.test.mjs` o importam direto pelo Node.
 *
 * Regras:
 *  - `SESSION_SECRET` (preferida) ou `NUPIDENTITY_CLIENT_SECRET` (reserva mantida
 *    para não invalidar as sessões de quem só tem a segunda).
 *  - Sem nenhuma das duas NÃO existe segredo: devolve `null` e quem chama nega o
 *    acesso (503 no painel, sessão nula nas APIs). Não há mais texto fixo de
 *    reserva — com ele qualquer pessoa assinava uma sessão de administrador.
 *  - Só com `NODE_ENV` exatamente `development` ou `test` vale um segredo de
 *    desenvolvimento, com aviso. Qualquer outro valor (inclusive ausente) falha
 *    fechado.
 *  - A resolução é sempre preguiçosa (dentro de função): o `next build` roda sem
 *    variáveis e nada aqui pode lançar no carregamento do módulo.
 */

export type SessionSecretEnv = {
  SESSION_SECRET?: string;
  NUPIDENTITY_CLIENT_SECRET?: string;
  NODE_ENV?: string;
};

/** Variáveis aceitas, em ordem de preferência. */
export const SESSION_SECRET_ENV_VARS = ["SESSION_SECRET", "NUPIDENTITY_CLIENT_SECRET"] as const;

// Fixo de propósito: o middleware (Edge) e as rotas (Node) são instâncias
// separadas do módulo e precisam chegar ao mesmo valor em `next dev`.
// Nunca é usado fora de NODE_ENV=development|test.
const DEV_ONLY_SESSION_SECRET = "nuptechs-site-insecure-dev-only-session-secret";

let warnedDevSecret = false;

export function resolveSessionSecret(env: SessionSecretEnv): Uint8Array | null {
  const configured = env.SESSION_SECRET || env.NUPIDENTITY_CLIENT_SECRET;
  if (configured) return new TextEncoder().encode(configured);

  if (env.NODE_ENV === "development" || env.NODE_ENV === "test") {
    if (!warnedDevSecret) {
      warnedDevSecret = true;
      console.warn(
        `[session] ${SESSION_SECRET_ENV_VARS.join(" e ")} ausentes: usando segredo de desenvolvimento (NODE_ENV=${env.NODE_ENV}). Em produção o painel responderia 503.`,
      );
    }
    return new TextEncoder().encode(DEV_ONLY_SESSION_SECRET);
  }

  return null;
}

/**
 * Segredo do processo atual, ou `null` quando não configurado.
 * Os acessos a `process.env.X` são estáticos de propósito (o bundler do Next
 * resolve `NODE_ENV` no build; as outras duas são lidas em tempo de execução).
 */
export function currentSessionSecret(): Uint8Array | null {
  return resolveSessionSecret({
    SESSION_SECRET: process.env.SESSION_SECRET,
    NUPIDENTITY_CLIENT_SECRET: process.env.NUPIDENTITY_CLIENT_SECRET,
    NODE_ENV: process.env.NODE_ENV,
  });
}

/** Lançado ao tentar assinar uma sessão sem segredo configurado. */
export class SessionSecretMissingError extends Error {
  constructor() {
    super(`Segredo de sessão ausente: defina ${SESSION_SECRET_ENV_VARS.join(" ou ")}.`);
    this.name = "SessionSecretMissingError";
  }
}

const MISSING_LOG_INTERVAL_MS = 60_000;
let lastMissingLogAt = 0;

/**
 * Registra (no máximo uma vez por minuto por instância) que o painel está
 * negando acesso por falta de segredo. Só o NOME das variáveis vai para o log.
 */
export function reportMissingSessionSecret(where: string): void {
  const now = Date.now();
  if (lastMissingLogAt !== 0 && now - lastMissingLogAt < MISSING_LOG_INTERVAL_MS) return;
  lastMissingLogAt = now;
  console.error(
    `[session] ${where}: configuração de sessão ausente — defina ${SESSION_SECRET_ENV_VARS.join(" ou ")}. Painel e login respondem 503 até lá; o site público não é afetado.`,
  );
}
