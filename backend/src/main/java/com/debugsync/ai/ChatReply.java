package com.debugsync.ai;

/**
 * @param text         the reply, or null when the model returned nothing usable
 * @param inputTokens  as the provider counted them; 0 when it did not say
 * @param truncated    true when the reply hit the length limit
 */
public record ChatReply(String text, int inputTokens, int outputTokens, boolean truncated) {}
