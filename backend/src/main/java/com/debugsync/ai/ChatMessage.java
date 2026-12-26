package com.debugsync.ai;

/** One turn of a conversation. Role is "user" or "assistant". */
public record ChatMessage(String role, String content) {}
