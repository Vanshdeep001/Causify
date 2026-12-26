/*
 * AiConfigController.java — Runtime configuration of the AI engine
 *
 * Lets the frontend discover which providers exist, check whether one is
 * configured, and supply a key at runtime — verified with a real generation
 * call before activation, so a key that cannot actually generate is rejected
 * here rather than silently failing on the first real request.
 *
 * This is the primary way credentials get set, not a convenience: it keeps them
 * out of application.yml, and therefore out of git.
 */
package com.debugsync.controller;

import com.debugsync.ai.CustomOpenAiProvider;
import com.debugsync.ai.ChatMessage;
import com.debugsync.ai.ChatReply;
import com.debugsync.ai.LlmProvider;
import com.debugsync.ai.ProviderRegistry;
import com.debugsync.service.AiAnalysisService;
import com.debugsync.service.AiConfigStore;
import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.net.http.HttpTimeoutException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/ai")
public class AiConfigController {

    private final AiAnalysisService aiAnalysisService;
    private final ProviderRegistry registry;

    public AiConfigController(AiAnalysisService aiAnalysisService, ProviderRegistry registry) {
        this.aiAnalysisService = aiAnalysisService;
        this.registry = registry;
    }

    /** Everything the key form needs to render itself. */
    @GetMapping("/providers")
    public ResponseEntity<Map<String, Object>> providers() {
        List<Map<String, Object>> list = new ArrayList<>();
        for (LlmProvider p : registry.all()) {
            list.add(describe(p, false));
        }
        // The catch-all is offered last: it is the answer for anything not
        // named above, and it needs a base URL the others do not.
        list.add(describe(new CustomOpenAiProvider(""), true));
        return ResponseEntity.ok(Map.of("providers", list));
    }

    private Map<String, Object> describe(LlmProvider p, boolean needsBaseUrl) {
        Map<String, Object> m = new HashMap<>();
        m.put("id", p.id());
        m.put("name", p.displayName());
        m.put("defaultModel", p.defaultModel());
        m.put("consoleUrl", p.consoleUrl());
        m.put("keyHint", p.keyHint());
        m.put("needsBaseUrl", needsBaseUrl);
        return m;
    }

    /** Saved keys, identified by their last four characters. The keys themselves never leave the backend. */
    @GetMapping("/keys")
    public ResponseEntity<Map<String, Object>> keys() {
        List<Map<String, Object>> list = new ArrayList<>();
        AiConfigStore.Config config = aiAnalysisService.savedKeys();
        for (AiConfigStore.Saved k : config.keys()) {
            Map<String, Object> m = new HashMap<>();
            LlmProvider p = null;
            try { p = registry.resolve(k.provider(), k.key(), k.baseUrl()); } catch (Exception ignored) { /* shown by id */ }
            m.put("id", k.id());
            m.put("provider", k.provider());
            m.put("providerName", p != null ? p.displayName() : k.provider());
            m.put("model", k.model() == null || k.model().isBlank() ? (p != null ? p.defaultModel() : "") : k.model());
            m.put("ending", k.key().length() > 12 ? k.key().substring(k.key().length() - 4) : "");
            m.put("active", k.id().equals(config.activeId()));
            list.add(m);
        }
        return ResponseEntity.ok(Map.of("keys", list));
    }

    @PostMapping("/keys/{id}/activate")
    public ResponseEntity<Map<String, Object>> activate(@PathVariable String id) {
        if (!aiAnalysisService.activateKey(id)) return ResponseEntity.notFound().build();
        return status();
    }

    @DeleteMapping("/keys/{id}")
    public ResponseEntity<Map<String, Object>> remove(@PathVariable String id) {
        aiAnalysisService.removeKey(id);
        return status();
    }

    @GetMapping("/models")
    public ResponseEntity<Map<String, Object>> models() {
        return ResponseEntity.ok(Map.of("models", aiAnalysisService.availableModels()));
    }

    @PostMapping("/model")
    public ResponseEntity<Map<String, Object>> changeModel(@RequestBody Map<String, String> body) {
        String error = aiAnalysisService.changeModel(body.getOrDefault("model", "").trim());
        return ResponseEntity.ok(error == null
                ? Map.of("success", true, "model", aiAnalysisService.activeModel())
                : Map.of("success", false, "error", error));
    }

    public record ChatRequest(String system, List<ChatMessage> messages, JsonNode tools, Integer maxTokens) {}

    /**
     * One step of the agent's loop. Stateless: the client holds the conversation
     * and runs the tools, because the project is on the client.
     */
    @PostMapping("/chat")
    public ResponseEntity<Map<String, Object>> chat(@RequestBody ChatRequest request) {
        if (!aiAnalysisService.isConfigured()) {
            return ResponseEntity.ok(Map.of("error", "Add an API key to talk to Mario.", "needsKey", true));
        }
        try {
            ChatReply reply = aiAnalysisService.chat(request.system(), request.messages(),
                    request.maxTokens() == null ? 4096 : Math.max(512, Math.min(4096, request.maxTokens())), request.tools());
            return ResponseEntity.ok(Map.of(
                    "text", reply.text() == null ? "" : reply.text(),
                    "inputTokens", reply.inputTokens(),
                    "outputTokens", reply.outputTokens(),
                    "truncated", reply.truncated()));
        } catch (HttpTimeoutException e) {
            return ResponseEntity.ok(Map.of("error", "The AI provider took too long to answer."));
        } catch (Exception e) {
            String reason = e.getMessage();
            return ResponseEntity.ok(Map.of("error",
                    reason == null || reason.isBlank() ? "Could not reach the AI provider." : reason));
        }
    }

    @GetMapping("/status")
    public ResponseEntity<Map<String, Object>> status() {
        Map<String, Object> body = new HashMap<>();
        body.put("configured", aiAnalysisService.isConfigured());
        LlmProvider active = aiAnalysisService.activeProvider();
        body.put("provider", active != null ? active.id() : null);
        body.put("providerName", active != null ? active.displayName() : null);
        body.put("model", aiAnalysisService.activeModel());
        return ResponseEntity.ok(body);
    }

    /**
     * Guess the provider from a pasted key so the form can pre-select it.
     * Purely advisory — an unrecognised key is not an error, it just means the
     * user picks from the list themselves.
     */
    @PostMapping("/detect")
    public ResponseEntity<Map<String, Object>> detect(@RequestBody Map<String, String> body) {
        LlmProvider p = registry.detect(body.getOrDefault("key", ""));
        Map<String, Object> out = new HashMap<>();
        out.put("provider", p != null ? p.id() : null);
        out.put("providerName", p != null ? p.displayName() : null);
        out.put("defaultModel", p != null ? p.defaultModel() : null);
        return ResponseEntity.ok(out);
    }

    /**
     * Forget the active key.
     *
     * The desktop app keeps its own encrypted copy in the OS keychain and
     * clears that separately — this only drops what the running server holds.
     */
    @DeleteMapping("/key")
    public ResponseEntity<Map<String, Object>> clearKey() {
        aiAnalysisService.clearConfig();
        return ResponseEntity.ok(Map.of("success", true));
    }

    @PostMapping("/key")
    public ResponseEntity<Map<String, Object>> setKey(@RequestBody Map<String, String> body) {
        String key = body.getOrDefault("key", "").trim();
        String provider = body.getOrDefault("provider", "").trim();
        String model = body.getOrDefault("model", "").trim();
        String baseUrl = body.getOrDefault("baseUrl", "").trim();

        if (key.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("success", false, "error", "No key provided."));
        }

        String error = aiAnalysisService.testConfig(key, provider, model, baseUrl);

        /* The key may be perfectly good and only our default model retired.
         *
         * Only when the user named no model of their own: if they typed one and
         * it does not exist, that is theirs to correct and silently substituting
         * a different model would be worse than the error. Blank means they
         * expressed no preference, so picking a live one is doing what they
         * asked rather than overriding them.
         *
         * The retry is a real verification call, exactly like the first, so a
         * suggestion that also fails is reported as the original failure — the
         * user never hears about a model that did not work either. */
        if (error != null && model.isEmpty()) {
            String suggested = aiAnalysisService.suggestModel(key, provider, baseUrl);
            if (suggested != null && !suggested.isBlank()) {
                String retryError = aiAnalysisService.testConfig(key, provider, suggested, baseUrl);
                if (retryError == null) {
                    model = suggested;
                    error = null;
                }
            }
        }

        if (error != null) {
            return ResponseEntity.ok(Map.of("success", false, "error", error));
        }

        aiAnalysisService.updateConfig(key, provider, model, baseUrl);

        LlmProvider active = aiAnalysisService.activeProvider();
        Map<String, Object> out = new HashMap<>();
        out.put("success", true);
        out.put("provider", active != null ? active.id() : provider);
        out.put("providerName", active != null ? active.displayName() : provider);
        out.put("model", aiAnalysisService.activeModel());
        return ResponseEntity.ok(out);
    }
}
