/* -------------------------------------------------------
 * errors.js — a failure in plain words
 *
 * Providers write their errors for programmers. This says what happened, what
 * to do, and which button does it. The original stays available as the detail.
 * ------------------------------------------------------- */

const PROVIDER = /^(Groq|OpenAI|OpenRouter|Gemini|Google|Bedrock)\b/i;

/** Seconds in "14m24s", "1h2m3.5s" or "820ms", or 0. */
function waitIn(text) {
  const said = /try again in ((?:[\d.]+(?:ms|[dhms]))+)/i.exec(text)?.[1] || '';
  const unit = { d: 86400, h: 3600, m: 60, s: 1, ms: 0.001 };
  return [...said.matchAll(/([\d.]+)(ms|[dhms])/gi)].reduce((n, [, amount, u]) => n + Number(amount) * unit[u.toLowerCase()], 0);
}

function whenReady(seconds, from) {
  if (seconds < 90) return 'in about a minute';
  const at = new Date(from + seconds * 1000);
  const clock = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return at.toDateString() === new Date(from).toDateString() ? `after ${clock}` : `after ${clock} on ${at.toLocaleDateString([], { weekday: 'long' })}`;
}

/**
 * @param {string} text  the error as it arrived
 * @param {number} at    when it did
 * @returns {{title: string, text: string, detail: string, fix: 'retry'|'model'|'key'}}
 *          `fix` is the button most likely to help; detail is empty when `text` already says it all
 */
export function explainError(text, at = Date.now()) {
  const raw = String(text || '').trim();
  const who = PROVIDER.exec(raw)?.[1] || 'Your AI provider';
  const say = (title, message, fix) => ({ title, text: message, detail: raw, fix });

  if (/rate.?limit|quota|status 429/i.test(raw)) {
    const seconds = waitIn(raw);
    const daily = /per day|\b[RT]PD\b|daily/i.test(raw);
    if (daily || seconds > 600) {
      return say(daily ? 'Daily limit reached' : 'Limit reached',
        `You’ve reached ${who}’s limit for this model${daily ? ' today' : ''}. Pick another model to carry on now, or try again ${seconds ? whenReady(seconds, at) : 'later'}.`, 'model');
    }
    if (seconds || /per minute|rate.?limit/i.test(raw)) {
      return say('Too many requests', `${who} needs a short break. Try again ${seconds ? whenReady(seconds, at) : 'in a minute'}, or pick another model.`, 'retry');
    }
    return say('Limit reached', 'This key has no requests left for this model. Pick another model or key.', 'model');
  }
  if (/insufficient credit|insufficient_quota|not enabled for billable/i.test(raw)) return say('Out of credit', `${who} says this account has no credit left. Add credit there, or use another key.`, 'key');
  if (/rejected this key|incorrect api key|invalid api key/i.test(raw)) return say('Key not accepted', `${who} did not accept your API key. Paste it again or use another one.`, 'key');
  if (/refused the request|\(403\)/i.test(raw)) return say('No access to this model', 'Your key can’t use this model. Pick another one.', 'model');
  if (/^no (such )?(gemini )?model|has no model|retired|not a valid bedrock model/i.test(raw)) return say('Model not available', 'This model can’t be used any more. Pick another one.', 'model');
  if (/too large|too long|context.length|maximum context/i.test(raw) && !/took too long/i.test(raw)) return say('Too much at once', 'That was more than this model can read in one go. Ask about fewer files, or pick a bigger model.', 'model');
  if (/took too long|could not reach|status 5\d\d/i.test(raw)) return say('No answer', `${who} isn’t answering right now. Check your internet connection, then try again.`, 'retry');
  if (/empty answer/i.test(raw)) return say('Empty answer', 'The model didn’t say anything. Try again, or pick another model.', 'retry');
  if (/^I stopped after/i.test(raw)) return { title: 'That was a long one', text: raw, detail: '', fix: 'retry' };
  if (/own server is not answering/i.test(raw)) return { title: 'Causify isn’t responding', text: 'Restart the app, then try again.', detail: '', fix: 'retry' };
  return say('Something went wrong', 'I couldn’t finish that. Try again, or pick another model.', 'retry');
}
