/*
 * GeminiProvider.java — Google Gemini, native generateContent API.
 *
 * Not routed through the OpenAI-compatible base because Gemini's own format is
 * the better-supported path, and its 2.5 models have a failure mode the generic
 * client cannot see: thinking tokens are drawn from the SAME output budget as
 * the reply, so an undersized budget returns a candidate with no text at all
 * rather than an error. Measured here: ~700 thinking tokens before a ~120 token
 * answer. That case is detected and reported instead of surfacing as silence.
 */
package com.debugsync.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

public class GeminiProvider implements LlmProvider {

    private static final Logger log = LoggerFactory.getLogger(GeminiProvider.class);
    private static final String BASE = "https://generativelanguage.googleapis.com/v1beta/models/";

    private final ObjectMapper mapper = new ObjectMapper();
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(15))
            .build();

    @Override public String id() { return "gemini"; }
    @Override public String displayName() { return "Google Gemini"; }
    /* Flash rather than Pro: free-tier keys commonly have gemini-2.5-pro capped
     * at zero requests, which returns a 429 that reads like rate limiting. */
    @Override public String defaultModel() { return "gemini-2.5-flash"; }
    @Override public String consoleUrl() { return "https://aistudio.google.com/apikey"; }
    @Override public String keyHint() { return "AIza… or AQ.…"; }

    @Override
    public boolean looksLikeMyKey(String key) {
        return key != null && (key.startsWith("AIza") || key.startsWith("AQ."));
    }

    /**
     * Models that accept {@code thinkingBudget: 0}.
     *
     * Gated by name rather than tried-and-caught: 2.5 Pro rejects a budget of
     * zero (its minimum is 128) and pre-2.5 models do not know the field at
     * all, so guessing wrong costs a 400 and a retry — which is the opposite of
     * what the flag is for. The 2.5 Flash line is the one that both supports it
     * and is fast enough to be worth the switch.
     */
    private static boolean canSkipThinking(String modelId) {
        String m = modelId.toLowerCase(java.util.Locale.ROOT);
        return m.contains("2.5") && m.contains("flash");
    }

    @Override
    public String complete(String apiKey, String model, String prompt, int maxTokens, double temperature)
            throws Exception {
        return complete(apiKey, model, prompt, maxTokens, temperature, false);
    }

    @Override
    public String complete(String apiKey, String model, String prompt, int maxTokens,
                           double temperature, boolean preferSpeed) throws Exception {

        String modelId = (model == null || model.isBlank()) ? defaultModel() : model;

        ObjectNode part = mapper.createObjectNode();
        part.put("text", prompt);
        ArrayNode parts = mapper.createArrayNode();
        parts.add(part);

        ObjectNode turn = mapper.createObjectNode();
        turn.set("parts", parts);
        ArrayNode contents = mapper.createArrayNode();
        contents.add(turn);

        ObjectNode generationConfig = mapper.createObjectNode();
        generationConfig.put("maxOutputTokens", maxTokens);
        generationConfig.put("temperature", temperature);

        /* Thinking off, when the caller asked for speed and the model allows it.
         *
         * This is the single largest saving available here. The reasoning pass
         * is not a small overhead on top of the answer — on short tasks it IS
         * the request, several times over, and it happens before the first
         * token of the reply exists. Turning it off for a one-line edit takes
         * the round trip from seconds to about one.
         *
         * Never applied to root-cause analysis or to a retry, where working the
         * problem through is exactly what is being paid for. */
        if (preferSpeed && canSkipThinking(modelId)) {
            ObjectNode thinking = mapper.createObjectNode();
            thinking.put("thinkingBudget", 0);
            generationConfig.set("thinkingConfig", thinking);
        }

        ObjectNode body = mapper.createObjectNode();
        body.set("contents", contents);
        body.set("generationConfig", generationConfig);

        return extractReply(send(apiKey, modelId, body, 90)).text();
    }

    @Override
    public ChatReply chat(String apiKey, String model, String system, List<ChatMessage> turns, int maxTokens)
            throws Exception {
        String modelId = (model == null || model.isBlank()) ? defaultModel() : model;

        ObjectNode body = mapper.createObjectNode();
        body.putObject("systemInstruction").putArray("parts").addObject().put("text", system);
        ArrayNode contents = body.putArray("contents");
        for (ChatMessage turn : turns) {
            ObjectNode content = contents.addObject();
            content.put("role", "assistant".equals(turn.role()) ? "model" : "user");
            content.putArray("parts").addObject().put("text", turn.content());
        }
        // Reasoning is billed against the same limit here, so leave room for it.
        body.putObject("generationConfig").put("maxOutputTokens", maxTokens + 4096).put("temperature", 0.2);

        return extractReply(send(apiKey, modelId, body, 150));
    }

    @Override
    public List<String> chatModels(String apiKey) {
        try {
            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create(BASE.substring(0, BASE.length() - 1) + "?pageSize=200"))
                    .header("x-goog-api-key", apiKey)
                    .timeout(Duration.ofSeconds(20))
                    .build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) return List.of();

            List<String> ids = new ArrayList<>();
            for (JsonNode m : mapper.readTree(response.body()).path("models")) {
                String id = m.path("name").asText("").replaceFirst("^models/", "");
                boolean chats = m.path("supportedGenerationMethods").toString().contains("generateContent");
                if (chats && !id.matches(".*(tts|image|embed|live|audio|robotics).*")) ids.add(id);
            }
            return ids;
        } catch (Exception e) {
            return List.of(); // the picker falls back to typing a name
        }
    }

    @Override
    public String suggestModel(String apiKey) {
        List<String> models = chatModels(apiKey);
        return models.stream().filter(m -> m.matches("gemini-[\\d.]+-flash")).max(String::compareTo)
                .or(() -> models.stream().filter(m -> m.contains("flash")).findFirst())
                .orElse(null);
    }

    private String send(String apiKey, String modelId, ObjectNode body, int timeoutSeconds) throws Exception {
        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(BASE + modelId + ":generateContent"))
                .header("Content-Type", "application/json")
                // Header rather than ?key= — a key in a URL leaks into logs.
                .header("x-goog-api-key", apiKey)
                .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
                .timeout(Duration.ofSeconds(timeoutSeconds))
                .build();

        HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() != 200) {
            String reason = describeFailure(response.statusCode(), response.body(), modelId);
            throw response.statusCode() == 404 ? LlmException.modelGone(reason) : new LlmException(reason);
        }
        return response.body();
    }

    private ChatReply extractReply(String json) throws Exception {
        JsonNode root = mapper.readTree(json);

        JsonNode candidates = root.path("candidates");
        if (!candidates.isArray() || candidates.isEmpty()) {
            String blocked = root.path("promptFeedback").path("blockReason").asText("");
            if (!blocked.isEmpty()) throw new LlmException("Gemini blocked the prompt (" + blocked + ").");
            return new ChatReply(null, 0, 0, false);
        }

        JsonNode candidate = candidates.get(0);
        StringBuilder sb = new StringBuilder();
        for (JsonNode p : candidate.path("content").path("parts")) {
            JsonNode text = p.get("text");
            if (text != null && !text.isNull()) sb.append(text.asText());
        }

        if (sb.length() == 0) {
            if ("MAX_TOKENS".equals(candidate.path("finishReason").asText())) {
                int thoughts = root.path("usageMetadata").path("thoughtsTokenCount").asInt();
                log.warn("Gemini spent the whole budget thinking ({} tokens) and wrote nothing", thoughts);
                throw new LlmException("Gemini used its entire token budget on reasoning and returned no answer. "
                        + "Try a smaller prompt or a non-reasoning model.");
            }
            return new ChatReply(null, 0, 0, false);
        }
        JsonNode usage = root.path("usageMetadata");
        return new ChatReply(sb.toString(), usage.path("promptTokenCount").asInt(),
                usage.path("candidatesTokenCount").asInt() + usage.path("thoughtsTokenCount").asInt(),
                "MAX_TOKENS".equals(candidate.path("finishReason").asText()));
    }

    private String describeFailure(int status, String body, String modelId) {
        String detail = body == null ? "" : body;
        if (status == 400 && detail.contains("API_KEY_INVALID")) {
            return "Google rejected this key as invalid. Check it was copied in full.";
        }
        if (status == 401 || status == 403) {
            return "Google rejected this key (" + status + "). Make sure the Gemini API is enabled for it.";
        }
        if (status == 404) return "No Gemini model named '" + modelId + "'.";
        if (status == 429) {
            return "Quota exhausted for '" + modelId + "'. Some models are capped at zero on free-tier keys "
                    + "(gemini-2.5-pro often is) — try gemini-2.5-flash.";
        }
        String said = "";
        try { said = mapper.readTree(detail).at("/error/message").asText(""); } catch (Exception ignored) { /* not JSON */ }
        return "Gemini could not answer (status " + status + ")" + (said.isBlank() ? "." : ": " + said);
    }
}
