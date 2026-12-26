/* -------------------------------------------------------
 * useMarioStore.js — the conversation with Mario
 *
 * Kept apart from the editor store, which is saved on every change and is
 * already large. A conversation belongs to one project: switching projects
 * stops the task and starts a fresh one, so nothing read in one project is
 * carried into another.
 * ------------------------------------------------------- */

import { create } from 'zustand';
import useEditorStore from './useEditorStore';
import { runMario } from '../services/mario/agent';
import { applyDraft, describeChanges, newDraft, undoDraft } from '../services/mario/changes';
import { getAiStatus } from '../services/api';
import { projectKey } from '../services/mario/project';

let running = null; // AbortController of the task in progress
let nextId = 1;

const OUTCOME = { ready: 'still waiting for the user to apply', applied: 'the user applied these', undone: 'the user applied these, then undid them', discarded: 'the user discarded these' };

const useMarioStore = create((set, get) => ({
  panelOpen: false,
  view: 'chat',      // 'chat' | 'keys'
  messages: [],      // { id, role, text, steps?, state?: 'working' | 'done' | 'stopped' | 'failed', review? }
  /* A message that changed files has review: { draft, changes, state, error, note }
     where state is 'ready' | 'busy' | 'applied' | 'undone' | 'discarded'. A
     request made while one is still 'ready' carries on with the same draft. */
  status: '',        // what he is doing right now; empty when idle
  tokens: 0,
  retryAfterKey: null,
  stage: null,       // { x, y } where he stands while the panel is open
  ai: null,          // which provider and model answer; null until known

  openPanel: (view = 'chat') => set({ panelOpen: true, view }),
  closePanel: () => set({ panelOpen: false }),
  setView: (view) => set({ view }),
  setStage: (stage) => set({ stage }),
  refreshAi: () => getAiStatus().then((ai) => set({ ai })).catch(() => {}),

  ask: async (text) => {
    const request = text.trim();
    if (!request || running || get().messages.some((m) => m.review?.state === 'busy')) return;

    // Only what was asked and answered. What he read along the way is stale by
    // the next request, and would be paid for again each time.
    const turns = get().messages.flatMap((m, i, all) => (
      m.role === 'assistant' && m.state === 'done'
        ? [{ role: 'user', content: all[i - 1].text }, { role: 'assistant', content: m.text + (m.review ? `\n\n[Files: ${describeChanges(m.review.changes)}. State: ${OUTCOME[m.review.state] || ''}]` : '') }]
        : []
    )).slice(-12);
    const open = get().messages.findLast((m) => m.review?.state === 'ready');
    const draft = open?.review.draft || newDraft();

    const controller = new AbortController();
    running = controller;
    const id = nextId + 1;
    nextId += 2;
    set((s) => ({
      status: 'Thinking',
      retryAfterKey: null,
      messages: [...s.messages.map((m) => (m === open ? { ...m, review: null } : m)),
        { id: id - 1, role: 'user', text: request },
        { id, role: 'assistant', text: '', steps: [], state: 'working', review: open?.review }],
    }));
    const patch = (change) => set((s) => ({
      messages: s.messages.map((m) => (m.id === id ? { ...m, ...change(m) } : m)),
    }));
    const live = () => running === controller;

    try {
      const answer = await runMario(turns, request, {
        signal: controller.signal,
        onStatus: (status) => live() && set({ status }),
        onStep: ({ changes, ...step }) => live() && patch((m) => ({
          steps: [...m.steps, step],
          review: changes.length ? { draft, changes: [...changes], state: 'ready' } : null,
        })),
        onTokens: (n) => live() && set((s) => ({ tokens: s.tokens + n })),
      }, draft);
      if (live()) patch(() => ({ text: answer, state: 'done' }));
    } catch (err) {
      if (!live()) return;
      const lostServer = err.isAxiosError && !err.response;
      patch(() => ({ text: lostServer ? 'Causify’s own server is not answering. Try restarting the app.' : err.message, state: 'failed', at: Date.now() }));
      if (err.needsKey) set({ view: 'keys', retryAfterKey: request });
    } finally {
      if (live()) { running = null; set({ status: '' }); }
      get().refreshAi(); // a retired model may have been replaced along the way
    }
  },

  stop: () => {
    if (!running) return;
    const controller = running;
    running = null;
    controller.abort();
    set((s) => ({
      status: '',
      messages: s.messages.map((m) => (m.state === 'working' ? { ...m, state: 'stopped' } : m)),
    }));
  },

  /** Apply, undo or discard the files a message prepared. */
  review: async (id, action) => {
    const held = get().messages.find((m) => m.id === id)?.review;
    if (!held || held.state === 'busy' || running) return;
    const update = (change) => set((s) => ({
      messages: s.messages.map((m) => (m.id === id && m.review ? { ...m, review: { ...m.review, error: '', note: '', ...change } } : m)),
    }));
    if (action === 'discard') { update({ state: 'discarded' }); return; }
    update({ state: 'busy' });
    try {
      if (action === 'apply') {
        await applyDraft(held.draft);
        update({ state: 'applied' });
      } else {
        const lost = await undoDraft(held.draft);
        update({ state: 'undone', note: lost ? `${lost} ${lost === 1 ? 'file that is not text is' : 'files that are not text are'} in the Recycle Bin.` : '' });
      }
    } catch (err) {
      update({ state: held.state, error: err.message });
    }
  },

  clear: () => {
    get().stop();
    set({ messages: [], tokens: 0, retryAfterKey: null });
  },

  /** A key now works: carry on with whatever was waiting for one. */
  keyReady: () => {
    const request = get().retryAfterKey;
    set((s) => ({
      view: 'chat',
      retryAfterKey: null,
      messages: request ? s.messages.slice(0, -2) : s.messages,
    }));
    if (request) get().ask(request);
  },
}));

let project = projectKey();
useEditorStore.subscribe(() => {
  const now = projectKey();
  if (now === project) return;
  project = now;
  useMarioStore.getState().clear();
});

export default useMarioStore;
