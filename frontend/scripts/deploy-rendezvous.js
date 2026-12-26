#!/usr/bin/env node
/* -------------------------------------------------------
 * deploy-rendezvous.js — stand up the phone book and wire the app to it
 *
 * ── Why this exists ──
 *
 * rendezvous/ has been in the repo, complete and correct, since the feature
 * landed — and every shipped build had it switched off. Not by a flag anyone
 * could see: BUILT_IN_URL was an empty string, VITE_RENDEZVOUS_URL was never
 * set, so isRendezvousEnabled() returned false and resolveSession() answered
 * {url: null, reason: 'disabled'} on every single join. Silently. Cross-machine
 * joining fell back entirely to the address baked into the shared code, and a
 * code copied one second too early carries no address at all — which is how a
 * working tunnel produced "SESSION NOT FOUND".
 *
 * The gap was that turning it on is four manual steps (login, make a KV
 * namespace, paste its id into wrangler.toml, deploy, then remember to put the
 * URL where the build can see it) and nothing failed if you skipped them. So
 * they are one command now, and release.js refuses to build quietly without it.
 *
 * ── Using it ──
 *
 *   npx wrangler login              # once, interactive — opens a browser
 *   npm run rendezvous:deploy
 *
 * Idempotent: re-running reuses the existing KV namespace and redeploys over
 * the same worker. Safe to run on every release.
 *
 * ── What it writes ──
 *
 *   rendezvous/wrangler.toml   the KV namespace id, replacing the placeholder
 *   frontend/.env.production   VITE_RENDEZVOUS_URL=<the deployed worker>
 *
 * .env.production is COMMITTED on purpose. The worker URL is a public address,
 * not a credential — it ends up in the shipped bundle either way — and keeping
 * it out of git is precisely what let a build go out with the feature dark.
 * (The repo ignores `.env`, which matches that exact filename and not this one.)
 * ------------------------------------------------------- */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const FRONTEND = path.join(__dirname, '..');
const REPO_ROOT = path.join(FRONTEND, '..');
const RENDEZVOUS = path.join(REPO_ROOT, 'rendezvous');
const WRANGLER_TOML = path.join(RENDEZVOUS, 'wrangler.toml');
const ENV_FILE = path.join(FRONTEND, '.env.production');

const PLACEHOLDER = 'REPLACE_WITH_YOUR_KV_NAMESPACE_ID';
const ENV_KEY = 'VITE_RENDEZVOUS_URL';

const die = (msg) => {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
};
const step = (n, total, msg) => console.log(`\n[${n}/${total}] ${msg}`);

/**
 * Run wrangler and hand back everything it said.
 *
 * stdout and stderr are merged because wrangler splits its output between them
 * unpredictably across versions — the deployed URL has arrived on both — and
 * every caller here is scraping for a string rather than piping anywhere.
 */
function wrangler(args, { cwd = RENDEZVOUS, quiet = false } = {}) {
  const res = spawnSync('npx', ['--yes', 'wrangler', ...args], {
    cwd,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });

  const output = `${res.stdout || ''}${res.stderr || ''}`;
  if (!quiet && output.trim()) console.log(output.trim());
  return { ok: res.status === 0, output };
}

/* ── 1. Authentication ──
 *
 * Checked first and separately: `wrangler login` is interactive and opens a
 * browser, so it cannot happen inside a build. Better to say so in one line
 * than to have a deploy fail three steps in with an OAuth error. */
function requireAuth() {
  const { ok, output } = wrangler(['whoami'], { quiet: true });
  if (!ok || /not authenticated/i.test(output)) {
    die('Not logged in to Cloudflare. Run "npx wrangler login" (it opens a browser), then run this again.');
  }
  const account = output.match(/^.*\b(?:account|email)\b.*$/im);
  console.log(`  Logged in${account ? ` — ${account[0].trim().replace(/\s+/g, ' ')}` : ''}`);
}

/* ── 2. The KV namespace ──
 *
 * The store the worker keeps its one line per session in. Created once per
 * account; the id is account-scoped and not a secret, which is why it lives in
 * a committed wrangler.toml rather than a secret store. */
function ensureKvNamespace() {
  const toml = fs.readFileSync(WRANGLER_TOML, 'utf8');

  if (!toml.includes(PLACEHOLDER)) {
    const existing = toml.match(/^id\s*=\s*"([^"]+)"/m);
    console.log(`  Reusing KV namespace ${existing ? existing[1] : '(already configured)'}`);
    return;
  }

  console.log('  No namespace configured yet — creating SESSIONS');
  const { ok, output } = wrangler(['kv', 'namespace', 'create', 'SESSIONS'], { quiet: true });

  /* Two shapes of success. A fresh create prints the id; a re-run against an
     account that already has the namespace errors with 10014, and the id is
     then read back from the list rather than making the user go and find it. */
  let id = output.match(/id\s*=\s*"([0-9a-f]{32})"/i)?.[1]
    || output.match(/"id":\s*"([0-9a-f]{32})"/i)?.[1];

  if (!id && /10014|already exists/i.test(output)) {
    const list = wrangler(['kv', 'namespace', 'list'], { quiet: true });
    try {
      const entry = JSON.parse(list.output.slice(list.output.indexOf('[')))
        .find((n) => /SESSIONS/.test(n.title));
      id = entry?.id;
    } catch { /* fall through to the error below */ }
  }

  if (!id) {
    console.error(output.trim());
    die('Could not determine the KV namespace id. Create it by hand with "npx wrangler kv namespace create SESSIONS" and paste the id into rendezvous/wrangler.toml.');
  }

  fs.writeFileSync(WRANGLER_TOML, toml.replace(PLACEHOLDER, id), 'utf8');
  console.log(`  Created KV namespace ${id} and wrote it into wrangler.toml`);
}

/* ── 3. Deploy, and find out where it landed ──
 *
 * The workers.dev URL is what the app has to be built against, and wrangler
 * only ever prints it. Scraped rather than assumed: it is
 * <name>.<subdomain>.workers.dev, and the subdomain is per-account. */
function deploy() {
  const { ok, output } = wrangler(['deploy']);

  /* One-time account setup, and the error wrangler gives for it reads like a
     configuration mistake in this repo rather than something missing from the
     account. A workers.dev subdomain is the address every worker on the account
     hangs off, the name is globally unique so it has to be chosen by hand, and
     wrangler cannot ask for one here — it prompts, finds no terminal attached,
     answers itself "no", and then fails for having nowhere to publish to. */
  if (!ok && /workers\.dev subdomain/i.test(output)) {
    /* wrangler points at /workers/onboarding, which the current dashboard 404s
       — the section moved under Compute. Only the account id in that link is
       still good, so it is reused to build a page that exists. */
    const account = output.match(/dash\.cloudflare\.com\/([0-9a-f]{32})/i)?.[1];
    const page = account
      ? `https://dash.cloudflare.com/${account}/workers-and-pages`
      : 'https://dash.cloudflare.com → Compute → Workers & Pages';

    die(
      'Your Cloudflare account has no workers.dev subdomain yet, so there is no address to deploy to.\n'
      + '  This is one-time account setup, not a problem with this repo, and it is free.\n\n'
      + `    1. Open ${page}\n`
      + '       (or: Compute in the left sidebar → Workers & Pages)\n'
      + '    2. Next to "Your subdomain", choose a name — it becomes\n'
      + '       causify-rendezvous.<that name>.workers.dev, so pick one you are happy\n'
      + '       for the app to talk to. It is globally unique and permanent.\n'
      + '    3. Run "npm run rendezvous:deploy" again\n\n'
      + '  The KV namespace from the previous step is already saved, so the re-run picks up\n'
      + '  where this left off. Note that wrangler\'s own error links to /workers/onboarding,\n'
      + '  which the current dashboard 404s — use the link above.'
    );
  }

  if (!ok) die('wrangler deploy failed — see its output above.');

  const url = output.match(/https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/i)?.[0]
    || output.match(/https:\/\/[^\s]+\.workers\.dev/i)?.[0];

  if (!url) {
    die('Deployed, but wrangler did not print a workers.dev URL. Copy it from the Cloudflare dashboard and set VITE_RENDEZVOUS_URL in frontend/.env.production by hand.');
  }
  return url.replace(/\/+$/, '');
}

/* ── 4. Point the build at it ──
 *
 * Rewrites only this one key, so anything else anyone keeps in .env.production
 * survives a redeploy. */
function writeEnv(url) {
  let contents = '';
  if (fs.existsSync(ENV_FILE)) contents = fs.readFileSync(ENV_FILE, 'utf8');

  const line = `${ENV_KEY}=${url}`;
  const re = new RegExp(`^${ENV_KEY}=.*$`, 'm');

  if (re.test(contents)) {
    contents = contents.replace(re, line);
  } else {
    const header = contents.trim()
      ? contents.replace(/\s*$/, '\n')
      : '# Build-time configuration for the packaged app. Committed on purpose —\n'
        + '# these are public addresses, and a missing one fails silently at runtime.\n'
        + '# Written by scripts/deploy-rendezvous.js; safe to edit by hand.\n\n';
    contents = `${header}${line}\n`;
  }

  fs.writeFileSync(ENV_FILE, contents, 'utf8');
}

/* ── 5. Prove it answers ──
 *
 * A deploy that reports success and then 500s on every request is the failure
 * mode this whole script exists to stop shipping, so the health endpoint is
 * called for real before anyone is told it worked.
 *
 * Retried, because the very first deploy to a newly registered workers.dev
 * subdomain answers 404 for a few seconds while the hostname propagates to the
 * edge — wrangler has already printed the URL by then. A single check turns
 * that into a scary failure at the end of a deploy that in fact went perfectly.
 */
const ATTEMPTS = 6;
const GAP_MS = 5000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function checkOnce(url) {
  try {
    const res = await fetch(`${url}/health`);
    if (!res.ok) return `responded ${res.status}`;
    const body = await res.json();
    return body?.ok ? null : `responded ${JSON.stringify(body)}`;
  } catch (err) {
    return err.message;
  }
}

async function verify(url) {
  let problem = null;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    problem = await checkOnce(url);
    if (!problem) return null;

    if (attempt < ATTEMPTS) {
      console.log(`  · ${problem} — the hostname may still be propagating, retrying (${attempt}/${ATTEMPTS - 1})`);
      await sleep(GAP_MS);
    }
  }
  return problem;
}

async function main() {
  if (!fs.existsSync(WRANGLER_TOML)) die(`No wrangler.toml at ${WRANGLER_TOML}`);

  console.log('\nCausify rendezvous — deploy\n───────────────────────────');

  step(1, 5, 'Checking Cloudflare login');
  requireAuth();

  step(2, 5, 'Checking the KV namespace');
  ensureKvNamespace();

  step(3, 5, 'Deploying the worker');
  const url = deploy();

  step(4, 5, 'Wiring the app to it');
  writeEnv(url);
  console.log(`  ${ENV_KEY}=${url}  →  frontend/.env.production`);

  step(5, 5, 'Checking it answers');
  const problem = await verify(url);
  if (problem) {
    die(
      `The worker deployed but /health never came back clean (${problem}).\n`
      + `  The deploy itself succeeded and ${ENV_KEY} is written, so this is worth re-checking by\n`
      + `  hand before assuming it is broken:  curl ${url}/health`
    );
  }
  console.log('  /health → ok');

  console.log(`\n✓ Rendezvous live at ${url}`);
  console.log('  Commit rendezvous/wrangler.toml and frontend/.env.production, then rebuild.');
  console.log('  Builds from now on can resolve a session id with no host address in it.\n');
}

main().catch((err) => die(err.stack || err.message));
