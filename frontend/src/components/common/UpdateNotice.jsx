/* -------------------------------------------------------
 * UpdateNotice.jsx — makes updates visible
 *
 * Updates download by themselves and install when the app closes. That works,
 * but silently: nobody knew a new version was waiting, or that they had just
 * been given one. This says both, in one strip under the header.
 *
 * WHATS_NEW describes the version being shipped. Rewrite it for each release.
 * ------------------------------------------------------- */

import React, { useEffect, useState } from 'react';
import useEditorStore from '../../store/useEditorStore';

const WHATS_NEW = 'Mario now has his own chat: ask about your project, let him change files and approve the result, or have him draw it on the whiteboard. You can also save drawings as images. Sessions are more secure, so everyone in one needs this version.';

const SEEN_KEY = 'causify-last-version';

/* Read once, before the store has written anything: earlier versions left no
 * version behind, so any saved workspace is what tells an update apart from a
 * first install. */
const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };

const UpdateNotice = () => {
  const [ready, setReady] = useState(null);        // version waiting to install
  const [updatedTo, setUpdatedTo] = useState(null); // version just installed
  const [installing, setInstalling] = useState(false);
  const [before] = useState(() => ({ version: read(SEEN_KEY), usedApp: Boolean(read('causify-session')) }));
  const sessionId = useEditorStore((s) => s.sessionId);
  const userRole = useEditorStore((s) => s.userRole);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.onUpdateDownloaded) return undefined;

    const off = api.onUpdateDownloaded((info) => setReady(info?.version || 'new'));
    // It may have finished downloading before this was listening.
    api.getReadyUpdate?.().then((version) => { if (version) setReady(version); }).catch(() => {});

    api.getAppVersion?.().then((current) => {
      if (!current) return;
      try { localStorage.setItem(SEEN_KEY, current); } catch { /* shown again next time */ }
      if (before.version ? before.version !== current : before.usedApp) setUpdatedTo(current);
    }).catch(() => {});
    return off;
  }, [before]);

  if (ready) {
    return (
      <div className="conn-banner is-reauth" role="status">
        <div className="conn-banner-body">
          <div className="conn-banner-title">Causify {ready === 'new' ? 'update' : ready} is ready</div>
          <div className="conn-banner-sub">
            {sessionId && userRole === 'owner'
              ? 'Restarting disconnects everyone in your session. Or carry on: it installs when you close Causify.'
              : 'Save your work, then restart to update. Or carry on: it installs when you close Causify.'}
          </div>
        </div>
        <button
          className="conn-banner-btn"
          disabled={installing}
          onClick={() => { setInstalling(true); window.electronAPI.installUpdate(); }}
        >
          {installing ? 'Restarting…' : 'Restart and update'}
        </button>
        <button className="conn-banner-btn" style={{ marginLeft: 0 }} onClick={() => setReady(null)}>Later</button>
      </div>
    );
  }

  if (updatedTo) {
    return (
      <div className="conn-banner is-reauth" role="status">
        <div className="conn-banner-body">
          <div className="conn-banner-title">Causify was updated to {updatedTo}</div>
          <div className="conn-banner-sub">{WHATS_NEW}</div>
        </div>
        <button className="conn-banner-btn" onClick={() => setUpdatedTo(null)}>Got it</button>
      </div>
    );
  }
  return null;
};

export default UpdateNotice;
