/*
 * RemoteAccessGuardFilter.java — keeps machine-local endpoints off the internet
 *
 * The desktop app can publish its backend through a Cloudflare tunnel so an
 * invited collaborator can reach a session hosted on someone's laptop. That
 * makes port 8080 publicly addressable, and a few endpoints exist only to
 * serve the machine the backend runs on:
 *
 *   /h2-console/**   — a full database console; catastrophic if exposed
 *   /api/system/**   — process control, including shutdown
 *   /actuator/**     — environment and configuration detail
 *   /api/ai/**       — the owner's AI keys, and requests billed to them
 *   /api/auto-fix    — the same; each person's agent runs on their own machine
 *
 * A remote-address check alone does not defend these. cloudflared runs ON the
 * host and forwards to 127.0.0.1, so tunnelled requests arrive at Spring
 * looking exactly like local ones — request.getRemoteAddr() is loopback for
 * both. What separates them is the proxy headers Cloudflare adds on the way
 * in, so those are what this inspects.
 *
 * Everything else needs a session token when it arrives from off-machine. The
 * default is closed: a new endpoint is protected until someone lists it below.
 * It used to be the other way round — a list of dangerous endpoints needed a
 * token and the rest did not — which left a session's files, and its password,
 * readable by anyone who had the invitation code.
 *
 * The only open doors are the ones a guest has to walk through to be given a
 * token in the first place: asking to join, waiting for the answer, and joining.
 *
 * A token opens one session. Asking about another one is refused.
 *
 * Local requests are untouched — the machine running the backend is already
 * trusted with its own shell, and demanding a token there would break working
 * without a session at all.
 *
 * Guarded paths answer 404 rather than 403: a forbidden response confirms the
 * console is there, and there is no reason to tell a scanner that.
 */
package com.debugsync.config;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RemoteAccessGuardFilter extends OncePerRequestFilter {

    private static final Logger log = LoggerFactory.getLogger(RemoteAccessGuardFilter.class);

    private static final Set<String> LOOPBACK =
        Set.of("127.0.0.1", "0:0:0:0:0:0:0:1", "::1", "localhost");

    /** Endpoints that must only ever serve the machine running the backend. */
    private static final List<String> GUARDED_PREFIXES =
        List.of("/h2-console", "/api/system", "/actuator", "/api/ai", "/api/auto-fix");

    /** What a guest needs before they have a token. */
    private static final Pattern OPEN_TO_GUESTS = Pattern.compile(
        "POST /api/session/(knock|knock/cancel|join)|GET /api/session/[A-Za-z0-9-]+/knock/[A-Za-z0-9-]+");

    /** Paths that carry a session id in the URL. */
    private static final Pattern NAMES_A_SESSION = Pattern.compile(
        "/api/(?:session|timeline)/([0-9a-fA-F-]{36})(?:/.*)?");

    /** Set on a request that presented a valid token: the session it opens. */
    private static final String TOKEN_SESSION = "causify.tokenSession";

    /** Header the client presents its session token in. */
    public static final String TOKEN_HEADER = "X-Causify-Session";

    private final SessionTokenStore tokenStore;

    public RemoteAccessGuardFilter(SessionTokenStore tokenStore) {
        this.tokenStore = tokenStore;
    }

    /**
     * Headers a reverse proxy adds. Their presence means the request did not
     * originate on this machine, whatever the socket address claims.
     */
    private static final List<String> PROXY_HEADERS = List.of(
        "cf-connecting-ip",
        "cf-ray",
        "cf-ipcountry",
        "cf-visitor",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
        "x-real-ip",
        "forwarded"
    );

    /**
     * True when a request reached us from anywhere other than this machine —
     * including via a tunnel, which is invisible to an address check alone.
     */
    public static boolean isRemote(HttpServletRequest request) {
        String remote = request.getRemoteAddr();
        if (remote != null && !LOOPBACK.contains(remote)) {
            return true;
        }
        for (String header : PROXY_HEADERS) {
            if (request.getHeader(header) != null) {
                return true;
            }
        }
        return false;
    }

    private static boolean matches(String path, List<String> prefixes) {
        if (path == null) return false;
        for (String prefix : prefixes) {
            if (path.equals(prefix) || path.startsWith(prefix + "/")) {
                return true;
            }
        }
        return false;
    }

    /**
     * Whether this request may act on a session named in its body, which the
     * filter cannot see without consuming it.
     */
    public static boolean mayUse(HttpServletRequest request, String sessionId) {
        Object allowed = request.getAttribute(TOKEN_SESSION);
        return allowed == null ? !isRemote(request) : allowed.equals(sessionId);
    }

    /** Every session the URL names is the one this token opens. */
    private static boolean staysInside(HttpServletRequest request, String member) {
        Matcher m = NAMES_A_SESSION.matcher(request.getRequestURI());
        if (m.matches() && !m.group(1).equals(member)) return false;
        for (String name : List.of("sessionId", "projectId")) {
            String[] values = request.getParameterValues(name);
            if (values == null) continue;
            for (String value : values) if (!value.equals(member)) return false;
        }
        return true;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {

        // Local requests are left alone entirely: without a session there is no
        // token to present, and the host is already trusted with its own shell.
        if (!isRemote(request)) {
            chain.doFilter(request, response);
            return;
        }

        String path = request.getRequestURI();

        /* The rules below compare text, while Spring decodes and tidies the path
         * before choosing a handler. Refusing anything that could read
         * differently to the two of them is what keeps the comparison honest. */
        if (path.contains("%") || path.contains(";") || path.contains("//")
                || path.contains("..") || path.contains("\\")) {
            refuse(response, HttpServletResponse.SC_BAD_REQUEST);
            return;
        }

        if (matches(path, GUARDED_PREFIXES)) {
            log.warn("[Security] Blocked remote access to {} (from {})", path, request.getRemoteAddr());
            refuse(response, HttpServletResponse.SC_NOT_FOUND);
            return;
        }

        // The socket checks membership itself, per message: SessionSocketGuard.
        // A preflight carries no headers by design and runs nothing.
        if ("OPTIONS".equals(request.getMethod()) || matches(path, List.of("/ws"))
                || OPEN_TO_GUESTS.matcher(request.getMethod() + " " + path).matches()) {
            chain.doFilter(request, response);
            return;
        }

        String member = tokenStore.sessionFor(request.getHeader(TOKEN_HEADER));
        /* 401, never 404: a client that is told "not found" believes the session
         * has ended and clears it away, when it only needs to ask to come back.
         *
         * Creating a session hands out a token, so from another computer it
         * would be a way to get one without being invited. */
        if (member == null || !staysInside(request, member)
                || path.equals("/api/session/create")) {
            log.warn("[Security] Refused remote call to {} — not a member", path);
            refuse(response, HttpServletResponse.SC_UNAUTHORIZED);
            return;
        }

        request.setAttribute(TOKEN_SESSION, member);
        chain.doFilter(request, response);
    }

    /** Refused before CORS runs, so the header is added here or the app cannot read the status. */
    private static void refuse(HttpServletResponse response, int status) {
        response.setHeader("Access-Control-Allow-Origin", "*");
        response.setStatus(status);
    }
}
