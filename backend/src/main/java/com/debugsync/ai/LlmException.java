/*
 * LlmException.java — A provider failure whose message is meant for the user.
 *
 * Distinct from a bare RuntimeException on purpose: everything thrown as one of
 * these carries text that has already been translated out of vendor-speak
 * ("insufficient_quota", "ValidationException") into something a developer can
 * act on. Callers surface getMessage() straight to the UI, so anything thrown
 * here must read as a sentence, not a status code.
 */
package com.debugsync.ai;

public class LlmException extends RuntimeException {

    public LlmException(String message) {
        super(message);
    }

    private boolean modelGone;

    /** The provider no longer serves the model that was asked for; another one would work. */
    public static LlmException modelGone(String message) {
        LlmException e = new LlmException(message);
        e.modelGone = true;
        return e;
    }

    public boolean isModelGone() {
        return modelGone;
    }

    public LlmException(String message, Throwable cause) {
        super(message, cause);
    }
}
