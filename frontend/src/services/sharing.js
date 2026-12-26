/* -------------------------------------------------------
 * sharing.js — making a session on this machine reachable
 *
 * A session lives on the backend of whoever is hosting it. For anyone outside
 * that machine to reach it, three things have to happen in order: a tunnel is
 * opened, the address it hands back is folded into the code the host shares,
 * and that address is filed with the rendezvous so an invite still resolves
 * after the tunnel next changes name.
 *
 * All three used to live inside FileExplorer's create flow, which meant the
 * other way a session comes to be hosted here — reformSessionAsHost, when the
 * original host's laptop closes and someone else picks the session up — did
 * none of them. That path published a bare session id and no tunnel at all, so
 * the people it was meant to bring back could not reach the new host: exactly
 * the failure it exists to repair.
 * ------------------------------------------------------- */

import useEditorStore from '../store/useEditorStore';
import { buildJoinCode } from './backendHost';
import { publishSession } from './rendezvous';

/**
 * Open a tunnel to this machine's backend and turn `sessionId` into a code
 * that names both the session and where it lives.
 *
 * Deliberately not awaited by callers. Opening a tunnel takes several seconds,
 * and blocking on it would make starting a session feel slow for the common
 * case where everyone is already on this machine or this network. The session
 * is usable immediately; the code upgrades itself when the tunnel answers, and
 * the UI keeps it uncopyable until then.
 */
export function beginSharing(sessionId) {
  const store = useEditorStore.getState();
  store.setJoinCode(sessionId);

  if (!window.electronAPI?.tunnel) {
    store.setTunnel('off');
    return;
  }

  store.setTunnel('starting');
  window.electronAPI.tunnel.start(8080)
    .then((res) => {
      // The session may already have been left while we were waiting.
      if (useEditorStore.getState().sessionId !== sessionId) return;
      if (res?.ok && res.url) {
        useEditorStore.getState().setJoinCode(buildJoinCode(sessionId, res.url));
        useEditorStore.getState().setTunnel('on');
        // File this address under the session id, so a joiner who was sent an
        // older code still lands here. Not awaited: the session is already
        // shareable, and the phone book being slow or down must not hold that
        // up — it only ever adds a way to find us.
        publishSession(sessionId, res.url);
      } else {
        useEditorStore.getState().setTunnel('error', res?.error || 'Tunnel failed to start');
      }
    })
    .catch((err) => {
      if (useEditorStore.getState().sessionId !== sessionId) return;
      useEditorStore.getState().setTunnel('error', err.message);
    });
}
