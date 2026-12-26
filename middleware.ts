import { NextRequest, NextResponse } from "next/server";
import * as jose from "jose";
import { currentSessionSecret, reportMissingSessionSecret } from "./lib/session-secret";

const COOKIE_NAME = "nuptechs_session";
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export async function middleware(request: NextRequest) {
  const host = request.headers.get("host") || "";

  // Canonical redirect: nuptechs.com → www.nuptechs.com
  if (host === "nuptechs.com") {
    const target = new URL(request.nextUrl.pathname + request.nextUrl.search, "https://www.nuptechs.com");
    return NextResponse.redirect(target, 308);
  }

  const { pathname } = request.nextUrl;

  // Rotas protegidas por NuPIdentify (login obrigatório): admin + docs + dashboard de arquitetura.
  const PROTECTED_PREFIXES = ["/admin", "/admin-assets", "/docs", "/downloads", "/arquitetura"];
  const isProtected = PROTECTED_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
  if (!isProtected) {
    return NextResponse.next();
  }

  // Sem segredo de sessão não há como validar nenhuma sessão: nega com 503.
  // Não redireciona para o login (ele também responde 503 — seria um laço) e
  // não derruba o processo: o site público continua no ar.
  const secret = currentSessionSecret();
  if (!secret) {
    reportMissingSessionSecret("middleware");
    return new NextResponse("Painel indisponível: configuração de sessão ausente.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  // Volta para a página originalmente pedida após o login.
  const loginUrl = (): URL => {
    const u = new URL("/api/auth/login", SITE_URL);
    u.searchParams.set("returnTo", pathname + request.nextUrl.search);
    return u;
  };

  const token = request.cookies.get(COOKIE_NAME)?.value;

  if (!token) {
    return NextResponse.redirect(loginUrl());
  }

  try {
    await jose.jwtVerify(token, secret, { algorithms: ["HS256"] });
    return NextResponse.next();
  } catch {
    // Invalid or expired session — redirect to login (preservando returnTo)
    const response = NextResponse.redirect(loginUrl());
    response.cookies.delete(COOKIE_NAME);
    return response;
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|padaria|salao|sales|igreja|.*\\.(?:png|jpg|jpeg|webp|svg|ico|woff|woff2)).*)"],
};
