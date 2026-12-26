/* -------------------------------------------------------
 * MarioPanel.jsx — where you talk to Mario
 *
 * Docked beside the editor rather than floating over it, so the code he is
 * talking about stays readable. The strip at the top is a stage: the panel
 * reports where it is, and the companion walks over and stands on it. There is
 * only ever one Mario on screen.
 * ------------------------------------------------------- */

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import useEditorStore from '../../store/useEditorStore';
import useMarioStore from '../../store/useMarioStore';
import { allPaths } from '../../services/mario/project';
import AutoFixPanel from '../Output/AutoFixPanel';
import AiKeySetupCard from '../Output/AiKeySetupCard';
import MarioChanges from './MarioChanges';
import MarioMarkdown from './MarioMarkdown';
import { explainError } from '../../services/mario/errors';
import { Foe, LevelMap, Scenery, Spinner, StepCoin } from './MarioWorld';
import '@fontsource/bungee-shade/400.css';
import './pixelFont';
import './mario.css';

const COMMANDS = [
  { name: '/explain', title: 'Tour the castle', about: 'How this project works', mark: 'castle', hint: 'How this project works', text: 'Explain how this project works: what it does, its main parts, and where to start reading.' },
  { name: '/file', title: 'Open the ? block', about: 'Explain', mark: 'ask', hint: 'Explain the open file', text: 'Explain the open file: what it is for, how it works, and what depends on it.', needsFile: true },
  { name: '/review', title: 'Hunt for bugs', about: 'Find problems in', mark: 'lens', hint: 'Find problems in the open file', text: 'Review the open file. List real bugs, security problems and risky code, most serious first, with line numbers and how to fix each.', needsFile: true },
  { name: '/draw', title: 'Draw the map', about: 'This project on the whiteboard', mark: 'map', hint: 'Draw this project on the whiteboard', text: 'Draw a diagram of how the main parts of this project fit together on the whiteboard.' },
  { name: '/new', hint: 'Start a new chat', action: 'clear' },
];

const Steps = ({ steps, working }) => {
  const [open, setOpen] = useState(false);
  if (steps.length === 0) return null;
  const shown = open || working ? steps : [];
  return (
    <div className="mp-steps">
      {!working && (
        <button type="button" className="mp-steps-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? '▾' : '▸'} {steps.length} {steps.length === 1 ? 'step' : 'steps'}
        </button>
      )}
      {shown.map((step, i) => (
        <div key={i} className={`mp-step ${step.ok ? '' : 'is-bad'}`} title={step.detail || undefined}>
          <span className="mp-step-mark">{step.ok ? <StepCoin /> : '✕'}</span>
          <span className="mp-step-text">{step.label}</span>
          {!step.ok && <span className="mp-step-why">{step.detail}</span>}
        </div>
      ))}
    </div>
  );
};

/* A line or two of talk can be set in the pixel face; anything longer has to be easy to read. */
const isChat = (text) => text.length < 220 && !/[`|#]|\n[-*\d]/.test(text);

const Failure = ({ message, onRetry, onKeys }) => {
  const { title, text, detail, fix } = explainError(message.text, message.at);
  const retry = <button key="retry" type="button" className={fix === 'retry' ? 'is-main' : ''} onClick={onRetry}>Try again</button>;
  const keys = <button key="keys" type="button" className={fix === 'retry' ? '' : 'is-main'} onClick={onKeys}>{fix === 'key' ? 'Change key' : 'Change model'}</button>;
  return (
    <div className="mp-failed" role="alert">
      <div className="mp-failed-say">
        <span className="mp-failed-foe" aria-hidden="true"><Foe /></span>
        <div><h4>{title}</h4><p>{text}</p></div>
      </div>
      {onRetry && <div className="mp-failed-do">{fix === 'retry' ? [retry, keys] : [keys, retry]}</div>}
      {detail && <details><summary>Details</summary><p>{detail}</p></details>}
    </div>
  );
};

const Message = ({ message, onRetry, onKeys }) => {
  if (message.role === 'user') return <div className="mp-msg is-user">{message.text}</div>;
  return (
    <div className="mp-msg is-mario">
      <Steps steps={message.steps} working={message.state === 'working'} />
      {message.state === 'working' && <Spinner />}
      {message.state === 'done' && (
        <div className={`mp-box ${isChat(message.text) ? 'is-chat' : ''}`}><MarioMarkdown text={message.text} /></div>
      )}
      {message.review && <MarioChanges id={message.id} review={message.review} working={message.state === 'working'} />}
      {message.state === 'stopped' && <p className="mp-note">Stopped.</p>}
      {message.state === 'failed' && (
        <Failure message={message} onRetry={onRetry} onKeys={onKeys} />
      )}
    </div>
  );
};

const Composer = ({ busy, tokens }) => {
  const ask = useMarioStore((s) => s.ask);
  const stop = useMarioStore((s) => s.stop);
  const clear = useMarioStore((s) => s.clear);
  const activePath = useEditorStore((s) => s.activePath);
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissed, setDismissed] = useState('');
  const field = useRef(null);

  useEffect(() => { field.current?.focus(); }, []);
  useLayoutEffect(() => {
    const el = field.current;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  /* The word being typed decides the menu: "/" at the very start for commands,
     "@" anywhere for a file. */
  const word = /(^|\s)(@[^\s]*)$/.exec(text.slice(0, caret))?.[2] || (/^\/\S*$/.test(text) ? text : '');
  const options = useMemo(() => {
    if (!word || word === dismissed) return [];
    if (word[0] === '/') {
      return COMMANDS.filter((c) => c.name.startsWith(word.toLowerCase()))
        .map((c) => ({ key: c.name, label: c.name, hint: c.needsFile && !activePath ? 'Open a file first' : c.hint, off: c.needsFile && !activePath, command: c }));
    }
    const wanted = word.slice(1).toLowerCase();
    const score = (p) => (p.split('/').pop().toLowerCase().startsWith(wanted) ? 0 : 1);
    return allPaths().filter((p) => p.toLowerCase().includes(wanted))
      .sort((a, b) => score(a) - score(b) || a.length - b.length).slice(0, 7)
      .map((p) => ({ key: p, label: p.split('/').pop(), hint: p, path: p }));
  }, [word, dismissed, activePath]);
  const active = Math.min(picked, options.length - 1);

  const choose = (option) => {
    if (option.off) return;
    if (option.command) {
      setText('');
      if (option.command.action === 'clear') clear();
      else ask(option.command.text);
      return;
    }
    const start = caret - word.length;
    const next = `${text.slice(0, start)}@${option.path} ${text.slice(caret)}`;
    const at = start + option.path.length + 2;
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(at, at); });
  };

  const send = () => {
    if (!text.trim() || busy) return;
    ask(text);
    setText('');
  };

  const onKeyDown = (e) => {
    if (options.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setPicked((active + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); choose(options[active]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setDismissed(word); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
    if (e.key === 'Escape' && busy) stop();
  };

  return (
    <div className="mp-composer">
      {options.length > 0 && (
        <div className="mp-menu" role="listbox">
          {options.map((o, i) => (
            <button
              type="button" role="option" aria-selected={i === active} key={o.key} disabled={o.off}
              className={i === active ? 'is-active' : ''}
              onMouseEnter={() => setPicked(i)}
              onMouseDown={(e) => { e.preventDefault(); choose(o); }}
            >
              <b>{o.label}</b><span>{o.hint}</span>
            </button>
          ))}
        </div>
      )}
      <div className="mp-field">
        <textarea
          ref={field} rows={1} value={text} aria-label="Message Mario"
          placeholder="Ask, or describe a change"
          onChange={(e) => { setText(e.target.value); setCaret(e.target.selectionStart); setPicked(0); setDismissed(''); }}
          onSelect={(e) => setCaret(e.target.selectionStart)}
          onKeyDown={onKeyDown}
        />
        {busy
          ? <button type="button" className="mp-send is-stop" onClick={stop} title="Stop (Esc)" aria-label="Stop"><i /></button>
          : <button type="button" className="mp-send" onClick={send} disabled={!text.trim()} title="Send (Enter)" aria-label="Send">▲</button>}
      </div>
      <div className="mp-hint"><span><b>@</b> file</span><span><b>/</b> commands</span>
        {tokens > 0 && <span className="mp-usage" title={`${tokens.toLocaleString()} tokens used in this chat, counted by your AI provider`}>{tokens.toLocaleString()} tokens</span>}
      </div>
    </div>
  );
};

const MarioPanel = () => {
  const marioOpen = useEditorStore((s) => s.marioOpen);
  const setMarioOpen = useEditorStore((s) => s.setMarioOpen);
  const autoFix = useEditorStore((s) => s.autoFix);
  const autoFixState = useEditorStore((s) => s.autoFixState);
  const { panelOpen, view, messages, status, tokens, ai } = useMarioStore();
  const { closePanel, setView, setStage, clear, ask, keyReady, refreshAi } = useMarioStore.getState();
  const stage = useRef(null);
  const end = useRef(null);
  const shown = marioOpen && panelOpen;
  const proposal = autoFixState === 'working' || (autoFix && !autoFix.applied);

  /* Tell the companion where to stand. Checked every frame, because the panel can
     move without changing size (a banner opening above it) and nothing reports
     that; left alone he would hang in the air. */
  useLayoutEffect(() => {
    if (!shown || !stage.current) return undefined;
    let at = '';
    let frame = 0;
    const follow = () => {
      const box = stage.current?.getBoundingClientRect();
      if (box && at !== `${box.left},${box.bottom}`) {
        at = `${box.left},${box.bottom}`;
        setStage({ x: box.left + 12, y: box.bottom - 60 - 6 });
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => { cancelAnimationFrame(frame); setStage(null); };
  }, [shown, setStage]);

  useEffect(() => { if (shown) refreshAi(); }, [shown, refreshAi]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [messages, proposal, view, shown]);

  if (!shown) return null;

  const busy = Boolean(status);
  const lastRequest = [...messages].reverse().find((m) => m.role === 'user')?.text;
  const line = status || (view === 'keys' ? 'Pick who powers me.' : messages.length ? 'What next?' : 'What are we building?');

  return (
    <aside className="mp" aria-label="Mario">
      <div className="mp-stage" ref={stage}>
        <div className="mp-stage-text">
          <p className={busy ? 'is-busy' : ''} role="status" title={line}>{line}{busy && <span className="mp-dots"><i /><i /><i /></span>}</p>
          <button
            type="button" className={`mp-model ${ai?.configured ? '' : 'is-off'}`}
            onClick={() => setView(view === 'keys' ? 'chat' : 'keys')}
            title={ai?.configured ? `${ai.providerName} · ${ai.model}` : 'Add an API key'}
          >
            {view === 'keys' ? '← Back to chat' : ai?.configured ? (ai.model || ai.providerName).split('/').pop() : 'Add an API key'}
          </button>
        </div>
        <div className="mp-tools">
          {messages.length > 0 && <button type="button" onClick={clear} title="New chat" aria-label="New chat">＋</button>}
          <button type="button" onClick={closePanel} title="Close the chat, keep Mario" aria-label="Close chat">—</button>
          <button type="button" onClick={() => { closePanel(); setMarioOpen(false); }} title="Send Mario back beside Run" aria-label="Send Mario back">✕</button>
        </div>
      </div>

      {view === 'keys' ? (
        <div className="mp-body"><AiKeySetupCard context="agent" onActivated={keyReady} /></div>
      ) : (
        <>
          <div className="mp-body mw">
            {messages.length === 0 && !proposal && <LevelMap commands={COMMANDS} />}
            {messages.map((m, i) => (
              <Message key={m.id} message={m} onKeys={() => setView('keys')} onRetry={!busy && i === messages.length - 1 && lastRequest ? () => ask(lastRequest) : null} />
            ))}
            {proposal && <div className="mp-proposal"><AutoFixPanel /></div>}
            <Scenery />
            <div ref={end} />
          </div>
          <Composer busy={busy} tokens={tokens} />
        </>
      )}
    </aside>
  );
};

export default MarioPanel;
