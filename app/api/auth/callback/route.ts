import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import {
  exchangeCode,
  validateToken,
  createSessionToken,
  fetchUserPermissions,
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_MAX_AGE,
  getCookieDomain,
} from "../../../../lib/auth";
import { currentSessionSecret, reportMissingSessionSecret } from "../../../../lib/session-secret";

// A resposta depende de variável lida em tempo de execução: nunca pré-renderizar.
export const dynamic = "force-dynamic";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const error = searchParams.get("error");

  console.error(`[CALLBACK] HIT — code=${!!code} state=${!!state} error=${error || 'none'} url=${request.url.substring(0, 120)}`);

  // Sem segredo de sessão não há como emitir a sessão: 503 antes de gastar o
  // código de autorização (e sem redirecionar para /admin, que também é 503).
  if (!currentSessionSecret()) {
    reportMissingSessionSecret("callback");
    return new NextResponse("Login indisponível: configuração de sessão ausente.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }

  if (error) {
    const desc = searchParams.get("error_description") || error;
    return NextResponse.redirect(
      new URL(`/admin?error=${encodeURIComponent(desc)}`, SITE_URL)
    );
  }

  if (!code || !state) {
    return NextResponse.redirect(new URL("/admin?error=missing_params", SITE_URL));
  }

  const cookieStore = await cookies();
  const savedState = cookieStore.get("oidc_state")?.value;
  const codeVerifier = cookieStore.get("oidc_verifier")?.value;
  const rawReturn = cookieStore.get("oidc_return")?.value || "";
  const returnTo =
    rawReturn.startsWith("/") && !rawReturn.startsWith("//") && !rawReturn.includes("\\")
      ? rawReturn
      : "/admin";

  if (!savedState || !codeVerifier || state !== savedState) {
    console.error("[CALLBACK] STATE MISMATCH", { hasSavedState: !!savedState, hasVerifier: !!codeVerifier, stateMatch: state === savedState, stateFromUrl: state?.substring(0, 10), stateFromCookie: savedState?.substring(0, 10) });
    return NextResponse.redirect(new URL("/admin?error=invalid_state", SITE_URL));
  }

  try {
    const tokens = await exchangeCode(code, codeVerifier);
    const claims = await validateToken(tokens.access_token);

    if (!claims) {
      return NextResponse.redirect(new URL("/admin?error=invalid_token", SITE_URL));
    }

    const permissions = await fetchUserPermissions(tokens.access_token);

    const sessionJwt = await createSessionToken({
      accessToken: tokens.access_token,
      idToken: tokens.id_token,
      refreshToken: tokens.refresh_token,
      user: {
        sub: claims.sub as string,
        name: (claims as any).name,
        email: (claims as any).email,
        picture: (claims as any).picture,
      },
      permissions,
    });

    // Set ALL cookies on the redirect response object directly
    // (cookies() + NextResponse.redirect() may not merge Set-Cookie headers reliably)
    console.error(`[CALLBACK] SUCCESS — creating session. sub=${claims.sub} email=${(claims as any).email} permissions=[${permissions.join(',')}] jwtLen=${sessionJwt.length}`);
    const response = NextResponse.redirect(new URL(returnTo, SITE_URL));
    const cookieDomain = getCookieDomain();
    console.error(`[CALLBACK] Setting cookie domain=${cookieDomain} secure=${process.env.NODE_ENV === 'production'} SITE_URL=${SITE_URL}`);
    response.cookies.set(SESSION_COOKIE_NAME, sessionJwt, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: SESSION_COOKIE_MAX_AGE,
      ...(cookieDomain && { domain: cookieDomain }),
    });
    // Delete OIDC cookies with matching domain so browsers actually remove them
    response.cookies.set("oidc_state", "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 0,
      ...(cookieDomain && { domain: cookieDomain }),
    });
    response.cookies.set("oidc_verifier", "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 0,
      ...(cookieDomain && { domain: cookieDomain }),
    });
    response.cookies.set("oidc_return", "", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 0,
      ...(cookieDomain && { domain: cookieDomain }),
    });
    return response;
  } catch (err) {
    console.error("Auth callback error:", err);
    return NextResponse.redirect(new URL("/admin?error=exchange_failed", SITE_URL));
  }
}
