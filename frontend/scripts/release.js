/* -------------------------------------------------------
 * scripts/release.js — cut a release users actually receive
 *
 * ── Why this exists ──
 *
 * Shipping an update is four steps, and three of them fail SILENTLY. You find
 * out weeks later, when nobody has the fix:
 *
 *   1. The version was not bumped. electron-updater compares the installed
 *      version with the one in latest.yml and updates only when the published
 *      one is HIGHER. Rebuilding 1.0.3 over 1.0.3 produces a perfectly good
 *      installer that reaches nobody, and reports no error doing it.
 *   2. The backend jar in resources/backend was stale. It is not built by
 *      electron-builder and nothing copied it, so the installer happily ships
 *      whatever jar happened to be sitting there — in one case a month old.
 *   3. The build was never published, or published without GH_TOKEN, so the
 *      release exists locally and the updater has nothing to find.
 *
 * Each of those is checked here BEFORE anything is built, because a 150 MB
 * build that was doomed from the start is ten minutes wasted.
 *
 * ── Using it ──
 *
 *   npm version patch      # 1.0.3 -> 1.0.4, commits and tags it
 *   npm run release        # everything else
 *
 * Add --dry-run to build without publishing.
 *
 * ── One thing package.json cannot say for itself ──
 *
 * extraResources is declared ONLY inside the per-platform blocks (win/mac/
 * linux), never at the top level. electron-builder CONCATENATES a top-level
 * extraResources with the platform one rather than letting the platform
 * override it, so having resources/backend and resources/jre in both made it
 * copy each of those trees twice, concurrently, into the same destination. The
 * second copy died with EBUSY on a file the first still had open — which reads
 * exactly like antivirus interference, and is not. The config is schema-
 * validated and rejects comment keys, so the warning lives here.
 * ------------------------------------------------------- */

const { execSync, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const REPO_ROOT = path.join(ROOT, '..');
const pkg = require(path.join(ROOT, 'package.json'));

const DRY_RUN = process.argv.includes('--dry-run');

const die = (msg) => {
  console.error(`\n✗ ${msg}\n`);
  process.exit(1);
};
const step = (n, total, msg) => console.log(`\n[${n}/${total}] ${msg}`);

/**
 * A JDK for Maven to run under.
 *
 * Maven refuses to start without JAVA_HOME, and "set JAVA_HOME first" is
 * exactly the kind of remembered step this script exists to delete. If the
 * variable is set we trust it; otherwise we look where JDKs actually land.
 * Returns null when there is genuinely nothing to find, so the caller can say
 * so rather than letting Maven fail with its own opaque message.
 */
function resolveJavaHome() {
  /* A JDK is a directory containing bin/java, and nothing less counts.
   *
   * Checking only that the folder exists is not enough — this machine had
   * JAVA_HOME pointing at a jdk-17 directory that has a bin/ but no java.exe
   * in it, a half-extracted runtime. Maven's answer to that is "JAVA_HOME is
   * not defined correctly", which sends you looking at your environment
   * variable rather than at the folder it names. */
  const usable = (dir) => dir && (
    fs.existsSync(path.join(dir, 'bin', 'java.exe'))
    || fs.existsSync(path.join(dir, 'bin', 'java'))
  );

  if (usable(process.env.JAVA_HOME)) return process.env.JAVA_HOME;
  if (process.env.JAVA_HOME) {
    console.log(`  · JAVA_HOME (${process.env.JAVA_HOME}) has no bin/java — looking elsewhere.`);
  }

  const roots = process.platform === 'win32'
    ? ['C:\\Program Files\\Java', 'C:\\Program Files\\Eclipse Adoptium',
       'C:\\Program Files\\Microsoft\\jdk', 'C:\\Program Files\\Amazon Corretto']
    : ['/usr/lib/jvm', '/Library/Java/JavaVirtualMachines'];

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    // Newest first: a machine with several JDKs usually wants the latest.
    const found = fs.readdirSync(root)
      .filter((d) => /jdk/i.test(d))
      .sort()
      .reverse()
      .map((d) => path.join(root, d))
      // macOS nests the real home inside the bundle.
      .map((d) => (fs.existsSync(path.join(d, 'Contents', 'Home'))
        ? path.join(d, 'Contents', 'Home')
        : d))
      .find(usable);
    if (found) return found;
  }
  return null;
}

/**
 * The version already on GitHub.
 *
 * Read from the API rather than from anything local: the local release/ folder
 * holds every build ever made and says nothing about what was actually
 * published, which is the only thing the updater looks at.
 */
async function publishedVersion() {
  const { owner, repo } = pkg.build.publish;
  try {
    const res = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/releases/latest`,
      { headers: { 'User-Agent': 'causify-release-script' } }
    );
    if (!res.ok) return null;            // no releases yet, or repo is private
    const data = await res.json();
    return (data.tag_name || '').replace(/^v/, '') || null;
  } catch {
    // Offline. Not a reason to block a --dry-run build.
    return null;
  }
}

/**
 * A value Vite will inline at build time.
 *
 * Read straight from the env files rather than through Vite, because the point
 * is to check it BEFORE spending ten minutes on a build — and because the
 * failure being guarded against is the value being absent, which every other
 * part of the pipeline treats as an ordinary empty string.
 *
 * Mirrors Vite's own precedence for a production build: a real environment
 * variable wins, then .env.production, then .env.
 */
const readEnvValue = (key) => {
  if (process.env[key]) return process.env[key].trim();

  for (const file of ['.env.production', '.env']) {
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) continue;
    const match = fs.readFileSync(full, 'utf8').match(new RegExp(`^\\s*${key}\\s*=\\s*(.+)$`, 'm'));
    if (match) {
      const value = match[1].trim().replace(/^["']|["']$/g, '');
      if (value) return value;
    }
  }
  return '';
};

/** a > b, comparing dotted numeric versions. */
const isNewer = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
};

async function main() {
  const total = 4;
  console.log(`\nCausify release — v${pkg.version}${DRY_RUN ? '  (dry run)' : ''}`);

  /* ── 1. Would anyone receive this? ── */
  step(1, total, 'Checking the version against what is published…');
  const live = await publishedVersion();

  if (live === null) {
    console.log('  · Could not read the published version (offline, or no releases yet).');
  } else if (!isNewer(pkg.version, live)) {
    die(
      `v${pkg.version} is not newer than the published v${live}.\n`
      + '  Existing installs would NOT update — electron-updater only moves forward.\n'
      + '  Run `npm version patch` (or minor/major) first.'
    );
  } else {
    console.log(`  ✓ v${pkg.version} is newer than the published v${live} — installs will update.`);
  }

  /* ── 2. Can it be published at all? ── */
  if (!DRY_RUN && !process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
    die(
      'GH_TOKEN is not set, so electron-builder cannot upload the release.\n'
      + '  Create a token with `repo` scope at https://github.com/settings/tokens, then:\n'
      + '    PowerShell:  $env:GH_TOKEN = "ghp_…"\n'
      + '    bash:        export GH_TOKEN=ghp_…\n'
      + '  Or run `npm run release -- --dry-run` to build without publishing.'
    );
  }

  /* ── 3. Will cross-machine joining work in this build? ──
   *
   * The fourth silent failure, and the most expensive one, because it only
   * shows up on somebody else's computer: VITE_RENDEZVOUS_URL is read at build
   * time and inlined. Unset, it compiles to an empty string, isRendezvousEnabled()
   * is false forever, and every join falls back to whatever address happened to
   * be baked into the shared code — nothing if the host copied it before their
   * tunnel came up. The build succeeds, the app looks fine, and joiners are told
   * the session does not exist. Every shipped release up to 1.0.4 was like this.
   *
   * A warning rather than a hard stop: a build for same-machine or LAN use is
   * legitimate. It just must not be the thing you get by forgetting. */
  const rendezvousUrl = readEnvValue('VITE_RENDEZVOUS_URL');
  if (rendezvousUrl) {
    console.log(`  ✓ Rendezvous configured — ${rendezvousUrl}`);
  } else {
    console.warn(
      '\n  ! VITE_RENDEZVOUS_URL is not set, so this build ships with the rendezvous DISABLED.\n'
      + '    Invitations will only work while the address inside the shared code is current,\n'
      + '    and a code copied before the host\'s tunnel opened will not work at all.\n'
      + '    Fix with: npx wrangler login && npm run rendezvous:deploy\n'
    );
  }

  /* ── 4. The backend the installer will carry ──
   *
   * electron-builder copies resources/backend verbatim; it has no idea the jar
   * is a build output. Rebuilt and re-staged every time, because "did I
   * remember to copy the jar" is not a question a release should depend on. */
  step(2, total, 'Building and staging the backend jar…');
  const mvn = process.platform === 'win32'
    ? path.join(REPO_ROOT, 'tools', 'apache-maven-3.9.6', 'bin', 'mvn.cmd')
    : path.join(REPO_ROOT, 'tools', 'apache-maven-3.9.6', 'bin', 'mvn');

  const javaHome = resolveJavaHome();
  if (!javaHome) {
    die('No JDK found. Install one, or set JAVA_HOME to point at it.');
  }
  if (!process.env.JAVA_HOME) console.log(`  · Using JDK at ${javaHome}`);

  execSync(`"${mvn}" -q package -DskipTests`, {
    cwd: path.join(REPO_ROOT, 'backend'),
    stdio: 'inherit',
    env: { ...process.env, JAVA_HOME: javaHome },
  });

  const built = path.join(REPO_ROOT, 'backend', 'target', 'debugsync-backend-1.0.0.jar');
  const staged = path.join(ROOT, 'resources', 'backend', 'causify-backend.jar');
  if (!fs.existsSync(built)) die(`Backend jar was not produced at ${built}`);
  fs.copyFileSync(built, staged);
  console.log(`  ✓ Staged ${(fs.statSync(staged).size / 1024 / 1024).toFixed(1)} MB jar`);

  /* ── 5. Frontend, then the installer ── */
  step(3, total, 'Building the frontend…');
  execSync('npx vite build', { cwd: ROOT, stdio: 'inherit' });

  step(4, total, DRY_RUN ? 'Packaging (no publish)…' : 'Packaging and publishing…');

  /* ── Retried, because Windows will lie to you once ──
   *
   * electron-builder copies ~150 MB of resources, and on Windows with
   * real-time antivirus enabled a file written moments earlier — the 48 MB
   * backend jar in particular — is still being scanned when the copy reaches
   * it. The copy fails with EBUSY, electron-builder aborts the whole build,
   * and the file is provably unlocked a second later.
   *
   * Only EBUSY is retried. A genuine failure — a missing icon, a bad config —
   * is reported immediately rather than three times slowly. */
  const packCmd = `npx electron-builder --win --publish ${DRY_RUN ? 'never' : 'always'}`;
  const ATTEMPTS = 3;

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    /* Captured rather than inherited. With stdio:'inherit' the child's output
       goes straight to the terminal and never reaches this process, so the
       EBUSY check below had nothing to match on and every failure looked
       fatal. Printed straight afterwards, so nothing is hidden. */
    const run = spawnSync(packCmd, {
      cwd: ROOT,
      shell: true,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    });
    const output = `${run.stdout || ''}${run.stderr || ''}`;
    process.stdout.write(output);

    if (run.status === 0) break;

    {
      const busy = /EBUSY|EPERM|resource busy or locked/i.test(output);
      if (!busy || attempt === ATTEMPTS) {
        die(`electron-builder failed${busy ? ' (file still locked after retries)' : ''}.`);
      }

      console.log(`\n  · A file was locked (antivirus, most likely). Retrying ${attempt}/${ATTEMPTS - 1}…`);
      // Long enough for a scan of the largest file we ship to finish.
      execSync(process.platform === 'win32' ? 'timeout /t 10 /nobreak >nul' : 'sleep 10',
        { stdio: 'ignore', shell: true });

      /* A half-copied win-unpacked will fail again on the next pass for a
         different reason. Start it clean. */
      const unpacked = path.join(ROOT, 'release', 'win-unpacked');
      if (fs.existsSync(unpacked)) fs.rmSync(unpacked, { recursive: true, force: true });
    }
  }

  console.log(
    DRY_RUN
      ? `\n✓ Built v${pkg.version} into release/ — nothing was published.\n`
      : `\n✓ Published v${pkg.version}. Installs on ${live || 'older versions'} will `
        + 'pick it up on their next launch.\n'
  );
}

main().catch((err) => die(err.message));
