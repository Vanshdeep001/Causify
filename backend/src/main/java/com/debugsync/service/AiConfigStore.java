/*
 * AiConfigStore.java — the AI provider settings, kept across restarts
 *
 * ── Why this exists at all ──
 *
 * The key already had a home: Electron encrypts it with the OS keychain
 * (safeStorage) and hands it to the backend as AI_API_KEY. That works, and it
 * is the better store — but only along one path, when the packaged app spawns
 * the packaged jar. Run the backend any other way — `mvn spring-boot:run`, a
 * jar started by hand, the browser at :5173 with no Electron at all — and the
 * env var is never set, so the key is asked for again on every restart. The
 * user had entered one; nothing was reading it.
 *
 * So the backend keeps its own copy. It is the one process that is always
 * present whichever way the app was started, which makes it the only place a
 * setting can live and be found again every time.
 *
 * ── Precedence ──
 *
 * AI_API_KEY (env) wins when set: an explicitly supplied credential should not
 * be quietly overruled by a file. This is consulted only when nothing else has
 * configured the service, and it is written on every successful activation, so
 * the two stay in step rather than competing.
 *
 * ── What is stored, and how safe it is ──
 *
 * The whole configuration, not just the key. A key alone cannot restore a
 * custom provider, a named model or a base URL, so restoring one would silently
 * drop the other three and send the next request to a different model than the
 * user chose.
 *
 * The file is NOT encrypted, and this is worth being plain about: it is a
 * credential in a JSON file under the user's own profile, the same shape as
 * ~/.aws/credentials, .git-credentials or .npmrc. Anything with read access to
 * that profile can read the key. Java has no portable binding to DPAPI or the
 * macOS keychain, and encrypting with a second secret kept beside it would be
 * theatre rather than protection. Where the desktop app is doing the launching,
 * the safeStorage copy remains the primary one and this is a mirror; run any
 * other way, this is the only thing standing between the user and typing their
 * key in again every morning. Permissions are narrowed to the owner wherever
 * the filesystem supports it.
 */
package com.debugsync.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.attribute.PosixFilePermission;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

@Component
public class AiConfigStore {

    private static final Logger log = LoggerFactory.getLogger(AiConfigStore.class);
    private static final ObjectMapper MAPPER = new ObjectMapper();

    /** Beside the H2 database, for the same reason: the user profile survives updates. */
    @Value("${CAUSIFY_DATA_DIR:./data}")
    private String dataDir;

    /** One saved key and what it was set up with. */
    public record Saved(String id, String key, String provider, String model, String baseUrl) {}

    /** Every saved key, and which one is in use ("" when none is). */
    public record Config(String activeId, List<Saved> keys) {
        public Saved active() {
            return keys.stream().filter(k -> k.id().equals(activeId)).findFirst().orElse(null);
        }
    }

    private Path file() {
        return Paths.get(dataDir, "ai-config.json");
    }

    /** Never null and never throws: an unreadable file is the same as no keys. */
    public Config load() {
        Path path = file();
        if (!Files.exists(path)) return new Config("", List.of());

        try {
            JsonNode root = MAPPER.readTree(Files.readString(path));
            List<Saved> keys = new ArrayList<>();
            for (JsonNode k : root.path("keys")) {
                Saved saved = read(k, k.path("id").asText(""));
                if (!saved.key().isBlank()) keys.add(saved);
            }
            if (root.has("keys")) return new Config(root.path("active").asText(""), keys);

            // Written by a version that kept a single key.
            Saved only = read(root, newId());
            return only.key().isBlank() ? new Config("", List.of()) : new Config(only.id(), List.of(only));
        } catch (Exception e) {
            log.warn("[AiConfig] Could not read {}: {}", path, e.getMessage());
            return new Config("", List.of());
        }
    }

    public static String newId() {
        return UUID.randomUUID().toString().substring(0, 8);
    }

    private static Saved read(JsonNode n, String id) {
        return new Saved(id, n.path("key").asText(""), n.path("provider").asText(""),
                n.path("model").asText(""), n.path("baseUrl").asText(""));
    }

    private static void write(ObjectNode n, Saved s) {
        n.put("key", s.key());
        n.put("provider", s.provider());
        n.put("model", s.model() == null ? "" : s.model());
        n.put("baseUrl", s.baseUrl() == null ? "" : s.baseUrl());
    }

    /** Remember these for the next launch. Never throws. */
    public void save(Config config) {
        Path path = file();
        try {
            if (config.keys().isEmpty()) {
                Files.deleteIfExists(path);
                return;
            }
            Files.createDirectories(path.getParent());

            ObjectNode root = MAPPER.createObjectNode();
            // The active key is repeated at the top level, where older versions look.
            if (config.active() != null) write(root, config.active());
            root.put("active", config.activeId());
            ArrayNode keys = root.putArray("keys");
            for (Saved s : config.keys()) {
                ObjectNode n = keys.addObject();
                n.put("id", s.id());
                write(n, s);
            }

            Files.writeString(path, MAPPER.writerWithDefaultPrettyPrinter().writeValueAsString(root));
            restrictToOwner(path);
        } catch (Exception e) {
            /* Best effort by design. Failing to remember the key must never fail
               the activation the user just completed successfully — they end up
               with a working session that asks again next launch. */
            log.warn("[AiConfig] Could not save provider settings: {}", e.getMessage());
        }
    }

    /**
     * Owner-only, where the filesystem has an opinion.
     *
     * A no-op on Windows, whose ACLs are not reachable through this API — the
     * file is already inside the user's own profile there. Silent on failure
     * because a permission that could not be tightened is not a reason to
     * refuse to store the setting.
     */
    private void restrictToOwner(Path path) {
        try {
            Files.setPosixFilePermissions(path, Set.of(
                    PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE));
        } catch (UnsupportedOperationException | java.io.IOException ignored) {
            // Windows, or a filesystem without POSIX bits.
        }
    }
}
