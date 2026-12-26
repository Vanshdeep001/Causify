/*
 * PasswordHasher.java — session passwords, stored so they cannot be read back
 *
 * People reuse passwords, and a session's row outlives the session's window.
 * PBKDF2 rather than bcrypt because it ships with the JDK.
 *
 * Rows written before this existed hold the password itself. matches() still
 * accepts those, and needsUpgrade() tells the caller to replace them.
 */
package com.debugsync.util;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;

public final class PasswordHasher {

    private static final String PREFIX = "pbkdf2$";
    private static final int ITERATIONS = 210_000;
    private static final int KEY_BITS = 256;
    private static final SecureRandom RANDOM = new SecureRandom();

    private PasswordHasher() {}

    /** @return the stored form, or null for a session with no password */
    public static String hash(String password) {
        if (password == null) return null;
        byte[] salt = new byte[16];
        RANDOM.nextBytes(salt);
        Base64.Encoder b64 = Base64.getEncoder().withoutPadding();
        return PREFIX + ITERATIONS + "$" + b64.encodeToString(salt)
                + "$" + b64.encodeToString(derive(password, salt, ITERATIONS));
    }

    public static boolean matches(String password, String stored) {
        if (stored == null) return true; // no password was set
        if (password == null) return false;
        if (needsUpgrade(stored)) {
            return MessageDigest.isEqual(
                    password.getBytes(StandardCharsets.UTF_8), stored.getBytes(StandardCharsets.UTF_8));
        }
        String[] parts = stored.split("\\$");
        byte[] salt = Base64.getDecoder().decode(parts[2]);
        byte[] expected = Base64.getDecoder().decode(parts[3]);
        return MessageDigest.isEqual(expected, derive(password, salt, Integer.parseInt(parts[1])));
    }

    /** True for a row that still holds the password itself. */
    public static boolean needsUpgrade(String stored) {
        return stored != null && !stored.matches("pbkdf2\\$\\d+\\$[A-Za-z0-9+/]+\\$[A-Za-z0-9+/]+");
    }

    private static byte[] derive(String password, byte[] salt, int iterations) {
        try {
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                    .generateSecret(new PBEKeySpec(password.toCharArray(), salt, iterations, KEY_BITS))
                    .getEncoded();
        } catch (Exception e) {
            throw new IllegalStateException("Could not hash the session password", e);
        }
    }
}
