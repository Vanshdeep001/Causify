/* -------------------------------------------------------
 * AiKeySetupCard.jsx — bring your own AI provider
 *
 * One screen, used everywhere a key can be added: the keys already saved, the
 * model in use, and one box for another. Pasting a key is the whole job: its
 * provider is recognised by the key's shape, then it is tested and saved. The
 * list of providers appears only when that guess fails or is asked for.
 *
 * A key is only saved after a real request with it succeeds. A key that signs
 * in but cannot generate is turned away here, not in the middle of a task.
 * ------------------------------------------------------- */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  activateAiKey, detectAiProvider, getAiKeys, getAiModels, getAiProviders, getAiStatus,
  removeAiKey, saveAiKey, setAiModel,
} from '../../services/api';
import useMarioStore from '../../store/useMarioStore';
import '../Mario/mario.css';

/* One line each on why you would pick it. No prices or limits: those change. */
const ABOUT = {
  openrouter: ['OR', 'Many models with one key'],
  groq: ['GQ', 'Very fast open models'],
  gemini: ['GM', 'Google’s models'],
  bedrock: ['BR', 'Models in your AWS account'],
  openai: ['OA', 'GPT models'],
  custom: ['…', 'Any OpenAI-compatible server'],
};
const badge = (id) => ABOUT[id]?.[0] || String(id || '?').slice(0, 2).toUpperCase();
const shortName = (p) => p.name.replace(/ \(.*\)/, '');
const reason = (err, fallback) => err.response?.data?.error || (err.response ? fallback : 'Causify’s own server is not answering.');

/* Keys get copied with quotes, a header or a whole .env line around them. */
const tidyKey = (raw) => raw.trim()
  .replace(/^(?:export\s+)?[A-Z][A-Z0-9_]*\s*=\s*/, '')
  .replace(/^Bearer\s+/i, '')
  .replace(/^["'`]+|["'`;,]+$/g, '')
  .trim();

const ModelPicker = ({ current, onChanged }) => {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState(null);
  const [filter, setFilter] = useState('');
  const [trying, setTrying] = useState('');
  const [error, setError] = useState('');

  const toggle = () => {
    setOpen(!open);
    setError('');
    setFilter('');
    if (!open) getAiModels().then(setModels).catch(() => setModels([]));
  };
  const pick = async (model) => {
    if (!model || trying) return;
    if (model === current) { setOpen(false); return; }
    setTrying(model);
    setError('');
    try {
      const res = await setAiModel(model);
      if (res.success) { setOpen(false); onChanged(); } else setError(res.error);
    } catch (err) { setError(reason(err, 'That model could not be used.')); }
    setTrying('');
  };

  const typed = filter.trim();
  const found = (models || []).filter((m) => m.toLowerCase().includes(typed.toLowerCase()));
  return (
    <div className="mk-model">
      <button type="button" className="mk-model-now" onClick={toggle} aria-expanded={open}>
        <span>Model</span><b>{current || 'default'}</b><i>{open ? '▴' : '▾'}</i>
      </button>
      {open && (
        <div className="mk-model-list">
          <input
            autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false}
            aria-label="Find or type a model" placeholder={models?.length ? `Search ${models.length} models` : 'Type a model name'}
            onKeyDown={(e) => { if (e.key === 'Enter') pick(found.length === 1 ? found[0] : typed); }}
          />
          <div className="mk-model-scroll">
            {models === null && <p className="mk-quiet">Loading models…</p>}
            {found.slice(0, 80).map((m) => (
              <button type="button" key={m} className={m === current ? 'is-on' : ''} onClick={() => pick(m)} disabled={Boolean(trying)}>
                {trying === m ? `Testing ${m}…` : m}
              </button>
            ))}
            {models && typed && !found.includes(typed) && (
              <button type="button" onClick={() => pick(typed)} disabled={Boolean(trying)}>
                {trying === typed ? `Testing ${typed}…` : `Use “${typed}”`}
              </button>
            )}
          </div>
          {error && <p className="mk-error" role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
};

/**
 * @param {boolean} [forceVisible] open straight on the form
 * @param {() => void} [onActivated] called once a newly added key works, so the
 *   caller can carry on with whatever was waiting for it
 */
const AiKeySetupCard = ({ forceVisible = false, context = 'diagnosis', onActivated }) => {
  const [keys, setKeys] = useState(null);
  const [providers, setProviders] = useState([]);
  const [adding, setAdding] = useState(forceVisible);
  const [provider, setProvider] = useState('');
  const [key, setKey] = useState('');
  const [reveal, setReveal] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState('');       // 'test', or the id of a saved key
  const [removing, setRemoving] = useState('');
  const [error, setError] = useState('');
  const [manual, setManual] = useState(false); // provider list on show
  const field = useRef(null);

  const reload = useCallback(async () => {
    useMarioStore.getState().refreshAi();
    try { setKeys(await getAiKeys()); } catch { setKeys([]); }
  }, []);

  useEffect(() => {
    reload();
    getAiProviders().then((r) => setProviders(r.providers || [])).catch(() => setError('Causify’s own server is not answering.'));
  }, [reload]);

  const chosen = providers.find((p) => p.id === provider);
  const showForm = adding || keys?.length === 0;
  const active = keys?.find((k) => k.active);

  const reset = () => { setKey(''); setModel(''); setBaseUrl(''); setProvider(''); setManual(false); setError(''); };

  /* Find the provider, test the key, save it. Passed the values rather than
     reading state, because a paste runs this before React has stored them. */
  const save = async (typed = key, picked = provider) => {
    const value = tidyKey(typed);
    if (!value || busy) return;
    setBusy('test');
    setError('');
    try {
      let id = picked;
      if (!id) {
        id = (await detectAiProvider(value)).provider;
        if (!id) { setManual(true); setBusy(''); setError('I don’t recognise this key. Which provider is it from?'); return; }
        setProvider(id);
      }
      if (id === 'custom' && (!baseUrl.trim() || !model.trim())) { setBusy(''); setError('A custom server needs its address and a model name.'); return; }
      const res = await saveAiKey(value, { provider: id, model: model.trim(), baseUrl: baseUrl.trim() });
      if (!res.success) { setError(res.error || 'That key was rejected.'); setBusy(''); return; }
      // The desktop app hands this one back to the backend when it starts.
      try { await window.electronAPI?.setApiKey?.(value); } catch { /* the backend has its own copy */ }
      reset();
      setAdding(false);
      await reload();
      onActivated?.();
    } catch (err) { setError(reason(err, 'The key could not be tested.')); }
    setBusy('');
  };

  const onKeyChange = (e) => {
    setKey(e.target.value);
    setError('');
    if (!manual) setProvider(''); // a different key may be from somewhere else
  };
  const onPaste = (e) => {
    const value = tidyKey(e.clipboardData.getData('text'));
    if (!value || busy) return;
    e.preventDefault();
    setKey(value);
    if (provider === 'custom') return; // its address and model come first
    if (!manual) setProvider('');
    save(value, manual ? provider : '');
  };
  const pickProvider = (id) => {
    setProvider(id);
    setError('');
    if (id !== 'custom' && key.trim()) save(key, id);
    else field.current?.focus();
  };

  const change = async (id, action) => {
    setBusy(id);
    setError('');
    try { await action(id); await reload(); } catch (err) { setError(reason(err, 'That did not work.')); }
    setBusy('');
    setRemoving('');
  };
  const remove = (id) => change(id, async () => {
    await removeAiKey(id);
    // The desktop copy may be this very key; left alone it would come back at the next start.
    await window.electronAPI?.clearApiKey?.();
  });

  if (keys === null) return null;

  return (
    <div className="mk">
      {keys.length > 0 && (
        <section>
          <h4>Your keys</h4>
          {keys.map((k) => (
            <div key={k.id} className={`mk-key ${k.active ? 'is-on' : ''}`}>
              <button type="button" className="mk-key-main" disabled={k.active || Boolean(busy)} onClick={() => change(k.id, activateAiKey)}
                title={k.active ? 'In use' : 'Use this key'}>
                <span className="mk-badge">{badge(k.provider)}</span>
                <span className="mk-key-text"><b>{k.providerName}</b><small>{k.model}{k.ending && ` · key ends ${k.ending}`}</small></span>
                <span className="mk-key-state">{busy === k.id ? '…' : k.active ? 'In use' : 'Use'}</span>
              </button>
              {removing === k.id
                ? <button type="button" className="mk-remove is-sure" onClick={() => remove(k.id)} onBlur={() => setRemoving('')} autoFocus>Remove?</button>
                : <button type="button" className="mk-remove" onClick={() => setRemoving(k.id)} disabled={Boolean(busy)} aria-label={`Remove ${k.providerName} key`} title="Remove">✕</button>}
            </div>
          ))}
          {active && <ModelPicker key={active.id + active.model} current={active.model} onChanged={reload} />}
        </section>
      )}

      {!showForm && <button type="button" className="mk-add" onClick={() => setAdding(true)}>＋ Add another key</button>}

      {showForm && (
        <section>
          <h4>{keys.length ? 'Add a key' : context === 'diagnosis' ? 'Add an AI key for a deeper diagnosis' : 'Add an AI key'}</h4>
          <div className="mk-secret">
            <input
              ref={field} autoFocus={context === 'agent'} aria-label="API key"
              type={reveal ? 'text' : 'password'} value={key} autoComplete="off" spellCheck={false} disabled={busy === 'test'}
              placeholder="Paste your API key here"
              onChange={onKeyChange} onPaste={onPaste}
              onKeyDown={(e) => { if (e.key === 'Enter') save(); }}
            />
            <button type="button" onClick={() => setReveal(!reveal)}>{reveal ? 'Hide' : 'Show'}</button>
          </div>
          {busy === 'test' && <p className="mk-quiet" role="status">{chosen ? `${shortName(chosen)} key. Testing it…` : 'Checking the key…'}</p>}
          {error && <p className="mk-error" role="alert">{error}</p>}

          {manual && (
            <>
              <div className="mk-providers">
                {providers.map((p) => (
                  <button type="button" key={p.id} className={provider === p.id ? 'is-on' : ''} aria-pressed={provider === p.id}
                    disabled={busy === 'test'} onClick={() => pickProvider(p.id)}>
                    <span className="mk-badge">{badge(p.id)}</span>
                    <b>{shortName(p)}</b>
                    <small>{ABOUT[p.id]?.[1]}</small>
                  </button>
                ))}
              </div>
              {chosen?.needsBaseUrl && (
                <>
                  <label className="mk-field"><span>Server address</span>
                    <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.together.xyz/v1" spellCheck={false} />
                  </label>
                  <label className="mk-field"><span>Model</span>
                    <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="model name" spellCheck={false} />
                  </label>
                </>
              )}
            </>
          )}

          <div className="mk-actions">
            {key.trim() && (provider || !manual) && <button type="button" className="mk-save" onClick={() => save()} disabled={Boolean(busy)}>{busy === 'test' ? 'Testing…' : error ? 'Try again' : 'Save key'}</button>}
            {!manual && <button type="button" onClick={() => setManual(true)} disabled={busy === 'test'}>Choose provider myself</button>}
            {keys.length > 0 && !forceVisible && <button type="button" onClick={() => { reset(); setAdding(false); }}>Cancel</button>}
          </div>
          <p className="mk-quiet mk-get">Need a key? Get one from{' '}
            {providers.filter((p) => p.consoleUrl).map((p, i) => (
              <React.Fragment key={p.id}>{i > 0 && ', '}<a href={p.consoleUrl} target="_blank" rel="noreferrer">{shortName(p)}</a></React.Fragment>
            ))}.
          </p>
          <p className="mk-quiet">Saved on this computer. The code Mario reads is sent to the provider you pick.</p>
        </section>
      )}
      {!showForm && error && <p className="mk-error" role="alert">{error}</p>}
    </div>
  );
};

export default AiKeySetupCard;

/**
 * Which provider is live, always on screen, and the way in to change it. The
 * card itself sits in a report that is collapsed by default, which is no use at
 * the moment a key stops working.
 */
export const AiProviderChip = ({ onManage, refreshToken }) => {
  const [status, setStatus] = useState(null);

  // `refreshToken` changes when the settings close, so a new key shows at once.
  useEffect(() => {
    let cancelled = false;
    getAiStatus()
      .then((res) => { if (!cancelled) setStatus(res); })
      .catch(() => { /* backend unreachable — say nothing rather than guess */ });
    return () => { cancelled = true; };
  }, [refreshToken]);

  if (!status) return null;
  const configured = Boolean(status.configured);

  return (
    <button
      type="button"
      className={`rca2-provider-chip ${configured ? 'is-live' : ''}`}
      title={configured
        ? `${status.providerName || 'AI provider'} · ${status.model || 'default model'} — click to change or remove`
        : 'Add an AI provider key'}
      onClick={(e) => {
        // The chip lives inside the report's toggle row, which would otherwise
        // collapse the very panel the card is in.
        e.stopPropagation();
        onManage?.();
      }}
    >
      <span className="rca2-provider-dot" />
      {configured ? (status.providerName || 'AI connected') : 'Add AI key'}
    </button>
  );
};
