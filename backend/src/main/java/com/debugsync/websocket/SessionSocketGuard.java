/*
 * SessionSocketGuard.java — the same membership check, for the live channel
 *
 * Project text, cursors and the owner's own controls all travel over the
 * socket, so guarding only the REST endpoints would leave the more useful half
 * open: anyone holding an invitation code could subscribe and be sent every
 * file as it synchronised.
 *
 * A connection arriving from another computer must present the token it was
 * given when the owner let it in, and may then only touch that one session.
 * Local connections are left alone, as they are in RemoteAccessGuardFilter.
 */
package com.debugsync.websocket;

import com.debugsync.config.RemoteAccessGuardFilter;
import com.debugsync.config.SessionTokenStore;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.http.server.ServletServerHttpRequest;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.MessagingException;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.stomp.StompCommand;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.messaging.support.MessageHeaderAccessor;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.server.HandshakeInterceptor;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

@Component
public class SessionSocketGuard implements HandshakeInterceptor, ChannelInterceptor {

    /** The client looks for this text to know it should ask to rejoin. */
    static final String NOT_A_MEMBER = "NOT_A_MEMBER";

    private static final String LOCAL = "causify.local";
    private static final String TOKEN = "causify.token";

    private final SessionTokenStore tokenStore;

    /** Socket connection -> the token it presented. Remote connections only. */
    private final Map<String, String> connections = new ConcurrentHashMap<>();

    public SessionSocketGuard(SessionTokenStore tokenStore) {
        this.tokenStore = tokenStore;
    }

    @Override
    public boolean beforeHandshake(ServerHttpRequest request, ServerHttpResponse response,
                                   WebSocketHandler handler, Map<String, Object> attributes) {
        boolean local = request instanceof ServletServerHttpRequest servlet
                && !RemoteAccessGuardFilter.isRemote(servlet.getServletRequest());
        attributes.put(LOCAL, local);
        return true;
    }

    @Override
    public void afterHandshake(ServerHttpRequest request, ServerHttpResponse response,
                               WebSocketHandler handler, Exception exception) { }

    @Override
    public Message<?> preSend(Message<?> message, MessageChannel channel) {
        StompHeaderAccessor stomp = MessageHeaderAccessor.getAccessor(message, StompHeaderAccessor.class);
        if (stomp == null || stomp.getCommand() == null) return message; // heartbeat

        Map<String, Object> attributes = stomp.getSessionAttributes();
        if (attributes != null && Boolean.TRUE.equals(attributes.get(LOCAL))) return message;

        StompCommand command = stomp.getCommand();
        if (command == StompCommand.CONNECT || command == StompCommand.STOMP) {
            String token = stomp.getFirstNativeHeader(RemoteAccessGuardFilter.TOKEN_HEADER);
            if (attributes == null || !tokenStore.isValid(token)) throw new MessagingException(NOT_A_MEMBER);
            attributes.put(TOKEN, token);
            connections.put(stomp.getSessionId(), token);
        } else if (command == StompCommand.SUBSCRIBE || command == StompCommand.SEND) {
            // Looked up each time, so revoking a token takes effect immediately.
            Object token = attributes == null ? null : attributes.get(TOKEN);
            String sessionId = token == null ? null : tokenStore.sessionFor(String.valueOf(token));
            String destination = stomp.getDestination();
            if (sessionId == null || destination == null
                    || !(destination.startsWith("/topic/session/" + sessionId + "/")
                         || destination.startsWith("/app/session/" + sessionId + "/"))) {
                throw new MessagingException(NOT_A_MEMBER);
            }
        } else if (command == StompCommand.DISCONNECT) {
            connections.remove(stomp.getSessionId());
        }
        return message;
    }

    /** Stops delivery to someone who was removed but whose socket is still open. */
    public ChannelInterceptor outbound() {
        return new ChannelInterceptor() {
            @Override
            public Message<?> preSend(Message<?> message, MessageChannel channel) {
                String id = SimpMessageHeaderAccessor.getSessionId(message.getHeaders());
                String token = id == null ? null : connections.get(id);
                return token == null || tokenStore.isValid(token) ? message : null;
            }
        };
    }
}
