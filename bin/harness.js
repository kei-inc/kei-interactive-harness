#!/usr/bin/env node
/**
 * kei-interactive-harness
 *
 * One repository holds the harness. Every project depends on it. Updating the
 * harness and running `harness sync` updates every project.
 *
 * Three tiers of file, which is the whole design:
 *
 *   package-owned   Lives in node_modules and is never copied. All the check
 *                   logic, the SQL, the semgrep rules. Updated by npm.
 *   managed         Must exist at a fixed path because Cursor, husky, or
 *                   GitHub only look there. Regenerated on every sync, so
 *                   never edit these. Carries a header saying so.
 *   project-owned   Written once at init and yours forever. Invariants,
 *                   platform notes, the ratchet baseline, your own rules.
 *                   Sync never touches them.
 */

'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync, execSync } = require('child_process');

const LIB = path.join(__dirname, '..', 'lib');
const PKG = require(path.join(__dirname, '..', 'package.json'));
const CWD = process.cwd();

const c = {
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  d: (s) => `\x1b[2m${s}\x1b[0m`,
  b: (s) => `\x1b[1m${s}\x1b[0m`,
};

// ------------------------------------------------------------------- stack --

/**
 * Does this project use Supabase? Re-evaluated on every sync, so a project that
 * adds Supabase later gets the Supabase rule on its next sync, and one that
 * never does is never told that the database is its security perimeter.
 *
 * HARNESS_SUPABASE in .harness/config.sh overrides detection: on, off, or auto.
 */
function readConfigVar(name) {
  try {
    const cfg = fs.readFileSync(path.join(CWD, '.harness', 'config.sh'), 'utf8');
    const m = cfg.match(new RegExp('^\\s*' + name + '=["\']?([^"\'\\n#]*)', 'm'));
    return m ? m[1].trim() : '';
  } catch { return ''; }
}

function usesSupabase() {
  const forced = readConfigVar('HARNESS_SUPABASE').toLowerCase();
  if (forced === 'on') return true;
  if (forced === 'off') return false;
  if (fs.existsSync(path.join(CWD, 'supabase'))) return true;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(CWD, 'package.json'), 'utf8'));
    const deps = { ...(j.dependencies || {}), ...(j.devDependencies || {}) };
    return Object.keys(deps).some((d) => d.startsWith('@supabase/') || d === 'supabase');
  } catch { return false; }
}

// --------------------------------------------------------- package manager --

/** npm or pnpm, from the lockfile. Other managers fall back to npm commands. */
function packageManager() {
  if (fs.existsSync(path.join(CWD, 'pnpm-lock.yaml'))) return 'pnpm';
  return 'npm';
}
const isPnpmWorkspace = () => fs.existsSync(path.join(CWD, 'pnpm-workspace.yaml'));

/** The install command to show people, matching this project. */
function installHint(tag) {
  const spec = `github:kei-inc/kei-interactive-harness#${tag}`;
  if (packageManager() === 'pnpm') return `pnpm add -D${isPnpmWorkspace() ? ' -w' : ''} ${spec}`;
  return `npm i -D ${spec}`;
}

function readPackageJson() {
  try { return JSON.parse(fs.readFileSync(path.join(CWD, 'package.json'), 'utf8')); } catch { return {}; }
}

/** The pnpm version CI should install: the project's own, never a guess. */
function pnpmVersionLine() {
  const pm = readPackageJson().packageManager || '';
  if (pm.startsWith('pnpm@')) return null;   // pnpm/action-setup reads packageManager itself
  try {
    const v = execSync('pnpm --version', { cwd: CWD, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (/^\d+/.test(v)) return v.split('.')[0];
  } catch {}
  return '12';
}

function nodeVersionYaml() {
  for (const f of ['.nvmrc', '.node-version']) {
    if (fs.existsSync(path.join(CWD, f))) return `          node-version-file: ${f}`;
  }
  return '          node-version: 24';
}

function workflowVars() {
  const pm = packageManager();
  const setupNode = (cache) => [
    '      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020  # v7.0.0',
    '        with:',
    nodeVersionYaml(),
    `          cache: ${cache}`,
  ];
  if (pm === 'pnpm') {
    const v = pnpmVersionLine();
    return {
      NODE_SETUP: [
        '      - uses: pnpm/action-setup@ea17c68df8912ef543352723c149a84f56e3d413  # v6.1.0',
        ...(v ? ['        with:', `          version: ${v}   # set "packageManager" in package.json to control this`] : []),
        ...setupNode('pnpm'),
        '      - run: pnpm install --frozen-lockfile',
      ].join('\n'),
      H: 'pnpm exec harness', EXEC: 'pnpm exec',
      DLX: 'pnpm dlx', OUTDATED: 'pnpm outdated --format json',
    };
  }
  return {
    NODE_SETUP: [...setupNode('npm'), '      - run: npm ci --prefer-offline --no-audit'].join('\n'),
    H: 'npx harness', EXEC: 'npx',
    DLX: 'npx --yes', OUTDATED: 'npm outdated --json',
  };
}

/** Fill a workflow template for this project: package manager, Supabase. */
function renderWorkflow(src) {
  const keepSupabase = usesSupabase();
  src = src.replace(/\n# \{\{IF_SUPABASE\}\}\n([\s\S]*?)\n# \{\{END_IF_SUPABASE\}\}\n?/g,
    (_, body) => (keepSupabase ? '\n' + body + '\n' : '\n'));
  const vars = workflowVars();
  return src.replace(/\{\{([A-Z_]+)\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

/** What a managed file should contain in this project, header included. */
function render(m) {
  let src = fs.readFileSync(path.join(LIB, m.from), 'utf8');
  if (m.to.startsWith('.github/workflows/')) src = renderWorkflow(src);
  if (m.transform) src = m.transform(src);
  return stamp(src, m.comment);
}

// ------------------------------------------------------------ claude code --

/**
 * Cursor rule frontmatter (globs, alwaysApply) to Claude Code's (paths). A rule
 * that always applies has no paths, which Claude Code loads at launch.
 */
function toClaudeRule(src) {
  const m = src.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) return src;
  const body = src.slice(m[0].length).replace(/^\n+/, '');
  const globs = (m[1].match(/^globs:\s*(.+)$/m) || [])[1];
  const always = /^alwaysApply:\s*true/m.test(m[1]);
  if (!globs || always) return body;
  const paths = globs.split(',').map((g) => g.trim()).filter(Boolean);
  return '---\npaths:\n' + paths.map((p) => `  - "${p}"`).join('\n') + '\n---\n\n' + body;
}

/**
 * A ritual as a Claude Code command. The description comes from the command's
 * own first sentence. Model invocation is off: the rituals run when I invoke
 * them, never because the agent decided to.
 */
function toClaudeCommand(src) {
  return `---\ndescription: "${commandSummary(src)}"\ndisable-model-invocation: true\n---\n\n` + src;
}

/** A command's first sentence, quoted-string safe, for frontmatter. */
function commandSummary(src) {
  const lines = src.split('\n');
  const first = lines.find((l) => l.trim() && !l.startsWith('#')) || '';
  let para = '';
  for (let i = lines.indexOf(first); i >= 0 && i < lines.length && lines[i].trim(); i++) para += ' ' + lines[i].trim();
  const sentence = (para.trim().match(/^.*?[.?!](\s|$)/) || [para.trim()])[0].trim();
  return sentence.replace(/`/g, '').replace(/"/g, '\\"');
}

// ------------------------------------------------------------- antigravity --

/**
 * Antigravity reads AGENTS.md itself and loads .agents/rules/*.md as plain
 * markdown, so the Cursor frontmatter (globs, alwaysApply) is dropped.
 */
function toAntigravityRule(src) {
  const m = src.match(/^---\n[\s\S]*?\n---\n/);
  return m ? src.slice(m[0].length).replace(/^\n+/, '') : src;
}

/**
 * A ritual as an Antigravity workspace skill. Skills need a name and a
 * description saying when to activate; the rituals still run only when asked.
 */
const toAntigravitySkill = (name) => (src) =>
  `---\nname: ${name}\ndescription: "${commandSummary(src)} Use only when the user invokes /${name} or explicitly asks for the ${name} ritual."\n---\n\n` + src;

/**
 * Which coding agents this project writes files for. All of them by default:
 * the contract (AGENTS.md) is shared, and each agent reads its rules, commands
 * and hooks from its own fixed paths. HARNESS_AGENTS in .harness/config.sh
 * narrows it, and sync then removes the files it wrote for the others.
 */
function agents() {
  const v = readConfigVar('HARNESS_AGENTS');
  return v ? v.toLowerCase().split(/[\s,]+/).filter(Boolean) : ['cursor', 'claude', 'antigravity'];
}
const forAgent = (a) => () => agents().includes(a);

/** Managed files that only make sense for some stacks or some agents. */
function conditionFor(to) {
  const conds = [];
  if (/15-supabase\.mdc?$/.test(to)) conds.push(usesSupabase);
  if (to.startsWith('.cursor/')) conds.push(forAgent('cursor'));
  if (to.startsWith('.claude/agents/')) conds.push(() => agents().length > 0);
  else if (to.startsWith('.claude/')) conds.push(forAgent('claude'));
  if (to.startsWith('.agents/')) conds.push(forAgent('antigravity'));
  return conds.length ? () => conds.every((f) => f()) : null;
}

// ---------------------------------------------------------------- manifest --

/**
 * Files regenerated on every sync. Source in the package, destination in the
 * project, and a comment syntax so each can carry a do-not-edit header.
 */
const MANAGED = [
  ...fs.readdirSync(path.join(LIB, 'rules')).map((f) => ({
    from: `rules/${f}`, to: `.cursor/rules/${f}`, comment: 'mdc',
  })),
  ...fs.readdirSync(path.join(LIB, 'commands')).map((f) => ({
    from: `commands/${f}`, to: `.cursor/commands/${f}`, comment: 'md',
  })),
  // Claude Code reads AGENTS.md on its own; these give it the same rules and
  // the same slash commands Cursor has, from the same sources.
  ...fs.readdirSync(path.join(LIB, 'rules')).map((f) => ({
    from: `rules/${f}`, to: `.claude/rules/${f.replace(/\.mdc$/, '.md')}`, comment: 'claude',
    transform: toClaudeRule,
  })),
  ...fs.readdirSync(path.join(LIB, 'commands')).map((f) => ({
    from: `commands/${f}`, to: `.claude/commands/${f}`, comment: 'claude',
    transform: toClaudeCommand,
  })),
  // Subagents for the rituals that need a fresh context. Cursor reads
  // .claude/agents/ as well as its own folder, so one copy serves both.
  ...fs.readdirSync(path.join(LIB, 'agents')).map((f) => ({
    from: `agents/${f}`, to: `.claude/agents/${f}`, comment: 'claude',
  })),
  // Antigravity reads AGENTS.md too; rules and rituals go where it discovers them.
  ...fs.readdirSync(path.join(LIB, 'rules')).map((f) => ({
    from: `rules/${f}`, to: `.agents/rules/${f.replace(/\.mdc$/, '.md')}`, comment: 'agents',
    transform: toAntigravityRule,
  })),
  ...fs.readdirSync(path.join(LIB, 'commands')).map((f) => {
    const name = f.replace(/\.md$/, '');
    return {
      from: `commands/${f}`, to: `.agents/skills/${name}/SKILL.md`, comment: 'agents',
      transform: toAntigravitySkill(name),
    };
  }),
  ...fs.readdirSync(path.join(LIB, 'generated/husky')).map((f) => ({
    from: `generated/husky/${f}`, to: `.husky/${f}`, comment: 'hash', exec: true,
  })),
  ...fs.readdirSync(path.join(LIB, 'generated/workflows')).map((f) => ({
    from: `generated/workflows/${f}`, to: `.github/workflows/${f}`, comment: 'hash',
  })),
  // A stable path gives semgrep stable rule IDs (harness.<rule>). Under
  // node_modules, and under pnpm especially, the ID embeds the whole path.
  { from: 'semgrep.yml', to: '.harness/semgrep.yml', comment: 'hash' },
];

/** Written once at init. Sync never touches these again. */
const TEMPLATES = [
  { from: 'templates/AGENTS.md', to: 'AGENTS.md' },
  { from: 'templates/CONTEXT.md', to: 'docs/CONTEXT.md' },
  { from: 'templates/WORKFLOW.md', to: 'docs/WORKFLOW.md' },
  { from: 'templates/INVARIANTS.md', to: 'docs/INVARIANTS.md' },
  { from: 'templates/PLATFORM.md', to: 'docs/PLATFORM.md' },
  { from: 'templates/REPAIR-QUEUE.md', to: 'docs/REPAIR-QUEUE.md' },
  { from: 'templates/BUGS.md', to: 'docs/BUGS.md' },
  { from: 'templates/ROADMAP.md', to: 'docs/ROADMAP.md' },
  { from: 'templates/allow-public-env.txt', to: '.harness/allow-public-env.txt' },
  { from: 'templates/rls-allow.txt', to: '.harness/rls-allow.txt' },
  { from: 'templates/gitleaksignore', to: '.gitleaksignore' },
  { from: 'templates/next.config.headers.mjs', to: 'docs/next.config.headers.mjs' },
];

// No version number in the header. It would change every release and make
// every file look modified on every sync, drowning the one file that actually
// changed. The version lives in .harness/manifest.json instead.
const HEADERS = {
  hash:
    `# Generated by kei-interactive-harness. Do not edit; run: npx harness sync\n` +
    `# Project-specific settings belong in .harness/config.sh\n`,
  md:
    `<!-- Generated by kei-interactive-harness. Do not edit; run: npx harness sync.\n` +
    `     Project rules go in .cursor/rules/90-*.mdc, which sync never touches. -->\n\n`,
  get mdc() { return this.md; }, // placed after the frontmatter, not before
  claude:
    `<!-- Generated by kei-interactive-harness. Do not edit; run: npx harness sync.\n` +
    `     Your own rules go in .cursor/rules/90-*.mdc; sync mirrors them here. -->\n\n`,
  agents:
    `<!-- Generated by kei-interactive-harness. Do not edit; run: npx harness sync.\n` +
    `     Your own rules go in .cursor/rules/90-*.mdc; sync mirrors them here. -->\n\n`,
};

// ----------------------------------------------------------------- mirrors --

/**
 * The project's own rules and commands, written once in Cursor's format under
 * .cursor/, mirrored into the other agents' folders with the same transforms
 * the harness uses for its own. The source stays the project's; the mirrors
 * are generated, carry a header naming their source, and are refreshed by
 * sync and at every commit.
 */
const MIRROR_MARK = 'Generated by kei-interactive-harness from ';
const mirrorHeader = (src) =>
  `<!-- ${MIRROR_MARK}${src}. Do not edit here;\n` +
  `     edit ${src}, and sync or the next commit refreshes this copy. -->\n\n`;
const isHarnessFile = (p) => {
  try { return fs.readFileSync(p, 'utf8').includes('Generated by kei-interactive-harness'); } catch { return false; }
};

function projectMirrors() {
  const managed = new Set(MANAGED.map((m) => m.to));
  const own = (dir, ext) => safeReaddir(path.join(CWD, dir))
    .filter((f) => f.endsWith(ext) && !isHarnessFile(path.join(CWD, dir, f)));
  const out = [];
  const add = (agent, src, to, transform) => {
    if (agents().includes(agent) && !managed.has(to)) out.push({ src, to, transform });
  };
  for (const f of own('.cursor/rules', '.mdc')) {
    const src = `.cursor/rules/${f}`, md = f.replace(/\.mdc$/, '.md');
    add('claude', src, `.claude/rules/${md}`, toClaudeRule);
    add('antigravity', src, `.agents/rules/${md}`, toAntigravityRule);
  }
  for (const f of own('.cursor/commands', '.md')) {
    const src = `.cursor/commands/${f}`, name = f.replace(/\.md$/, '');
    add('claude', src, `.claude/commands/${f}`, toClaudeCommand);
    add('antigravity', src, `.agents/skills/${name}/SKILL.md`, toAntigravitySkill(name));
  }
  return out;
}

const renderMirror = (m) =>
  stamp(m.transform(fs.readFileSync(path.join(CWD, m.src), 'utf8')), 'claude', mirrorHeader(m.src));

/** Mirrors already in the project, found by their header. */
function existingMirrors() {
  const found = [];
  const look = (rel) => {
    const p = path.join(CWD, rel);
    try { if (fs.readFileSync(p, 'utf8').includes(MIRROR_MARK)) found.push(rel); } catch {}
  };
  for (const d of ['.claude/rules', '.claude/commands', '.agents/rules']) {
    for (const f of safeReaddir(path.join(CWD, d))) look(`${d}/${f}`);
  }
  for (const s of safeReaddir(path.join(CWD, '.agents/skills'))) look(`.agents/skills/${s}/SKILL.md`);
  return found;
}

/**
 * Write every mirror, remove the ones whose source is gone, and return what
 * changed. A hand-written file already at a mirror's path is the project's and
 * is left alone.
 */
function syncMirrors(quiet, keepEdited) {
  const want = projectMirrors();
  const changed = [], kept = [], edited = [];
  for (const m of want) {
    const dest = path.join(CWD, m.to);
    const out = renderMirror(m);
    const current = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
    if (current !== null && !current.includes(MIRROR_MARK)) {
      if (!quiet) console.log(`  ${c.y('yours   ')} ${m.to}  ${c.d('(hand-written, so ' + m.src + ' is not mirrored over it)')}`);
      continue;
    }
    kept.push(m.to);
    if (current === out) continue;
    if (current !== null && keepEdited && keepEdited(m.to)) { edited.push(m); continue; }
    write(m.to, out);
    changed.push({ to: m.to, src: m.src });
    if (!quiet) console.log(`  ${c.g(current === null ? 'mirrored' : 'updated ')} ${m.to} ${c.d('(from ' + m.src + ')')}`);
  }
  for (const rel of existingMirrors()) {
    if (kept.includes(rel)) continue;
    fs.unlinkSync(path.join(CWD, rel));
    if (rel.startsWith('.agents/skills/')) { try { fs.rmdirSync(path.dirname(path.join(CWD, rel))); } catch {} }
    changed.push({ to: rel, src: null });
    if (!quiet) console.log(`  ${c.d('removed ')} ${rel} ${c.d('(its source is gone)')}`);
  }
  return { mirrored: kept.sort(), changed, edited };
}

/**
 * The pre-commit step: refresh the mirrors and stage each one whose source has
 * no unstaged edits, so a changed rule and its copies land in the same commit.
 */
function mirrorCommand(args) {
  const git = (...a) => spawnSync('git', a, { cwd: CWD, stdio: 'pipe' });
  const stage = args.includes('--stage');
  // At commit time, a copy with unstaged edits of its own was edited by hand
  // (an agent that only sees the copy, say). Keep it and say so; sync, run
  // deliberately, still overwrites.
  const handEdited = stage ? (to) => git('diff', '--quiet', '--', to).status !== 0 : null;
  const { mirrored, changed, edited } = syncMirrors(true, handEdited);
  for (const m of edited) {
    console.log(c.y(`  ${m.to} was edited directly; move the edit to ${m.src}, then run npx harness sync`));
  }
  if (!stage) {
    for (const ch of changed) console.log(`  ${ch.src ? 'mirrored' : 'removed '} ${ch.to}`);
    return;
  }
  if (!changed.length) { if (!edited.length) console.log(c.d(`  ${mirrored.length} in step`)); return; }
  for (const ch of changed) {
    if (ch.src && git('diff', '--quiet', '--', ch.src).status !== 0) {
      console.log(c.y(`  ${ch.to} refreshed but not staged: ${ch.src} has unstaged edits`));
      continue;
    }
    git('add', '-A', '--', ch.to);
    console.log(c.g(`  ok: ${ch.src ? 'mirrored ' + ch.src + ' to ' + ch.to : 'removed ' + ch.to} (staged)`));
  }
}

function stamp(content, kind, header = HEADERS[kind]) {
  if (kind !== 'mdc' && kind !== 'claude' && kind !== 'agents') return header + content;
  // Cursor requires the frontmatter to be the very first thing in the file.
  const m = content.match(/^---\n[\s\S]*?\n---\n/);
  if (!m) return header + content;
  let rest = content.slice(m[0].length);
  if (kind !== 'mdc') rest = rest.replace(/^\n+/, '');   // the header already ends with a blank line
  return m[0] + '\n' + header + rest;
}

const manifestPath = () => path.join(CWD, '.harness', 'manifest.json');
function readManifest() {
  try { return JSON.parse(fs.readFileSync(manifestPath(), 'utf8')); }
  catch { return null; }
}
function writeManifest(m) {
  fs.mkdirSync(path.dirname(manifestPath()), { recursive: true });
  fs.writeFileSync(manifestPath(), JSON.stringify(m, null, 2) + '\n');
}

function write(rel, content, exec) {
  const dest = path.join(CWD, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
  if (exec) fs.chmodSync(dest, 0o755);
}

// -------------------------------------------------------------------- init --

function init() {
  if (!fs.existsSync(path.join(CWD, '.git'))) {
    console.error('Not a git repository. The harness needs git.');
    process.exit(1);
  }
  console.log(c.b(`kei-interactive-harness v${PKG.version} -> ${CWD}`) + '\n');

  syncManaged();

  console.log('\n' + c.b('Project files') + c.d(' (written once, then yours)'));
  for (const t of TEMPLATES) {
    const dest = path.join(CWD, t.to);
    if (fs.existsSync(dest)) { console.log(`  ${c.d('kept')}    ${t.to}`); continue; }
    write(t.to, fs.readFileSync(path.join(LIB, t.from), 'utf8'));
    console.log(`  ${c.g('added')}   ${t.to}`);
  }

  // A config file the project owns, which every check script sources.
  const cfg = path.join(CWD, '.harness', 'config.sh');
  if (!fs.existsSync(cfg)) {
    write('.harness/config.sh',
`# Per-project harness settings. This file is yours; sync never overwrites it.
# Everything is optional.

# Supabase features (the Supabase Cursor rule, the RLS audit) switch on when
# the project depends on @supabase/* or has a supabase/ folder. Override: on | off
# HARNESS_SUPABASE=auto

# Which coding agents get rules, commands and the end-of-turn hook. All three
# by default; sync removes what it wrote for an agent you take out.
# HARNESS_AGENTS="cursor claude antigravity"

# Branch on which spike markers are rejected.
# HARNESS_DEFAULT_BRANCH=main

# Days before a dated SPIKE() starts nagging.
# HARNESS_SPIKE_MAX_DAYS=30

# Skip specific checks in this project, space separated. "turn" switches off
# the end-of-turn check and removes its hook entries on the next sync.
# HARNESS_DISABLE="getsession cache-review"

# When pre-push finds the LOCAL database behind your migration files, report it
# (default) or apply them with 'supabase migration up'. Never touches any
# database other than the local stack.
# HARNESS_MIGRATE_LOCAL=report

# Semgrep rules to silence in this project, by short id, space separated.
# HARNESS_SEMGREP_EXCLUDE="missing-timeout-on-outbound-fetch"

# In CI, a Supabase project with no SUPABASE_DB_URL secret FAILS the database
# job rather than passing while auditing nothing. Set 0 to opt out on purpose.
# HARNESS_REQUIRE_DB_AUDIT=1

# A site with no user accounts at all (marketing, docs, a portfolio) has no
# identity to check. Mark each route or action // @public-route with a reason,
# or turn the checks off for the whole project:
# HARNESS_DISABLE="route-handlers server-actions"

# Every Next.js app without Sentry or Speed Insights is flagged (never blocked).
# Leave out apps that deliberately have neither, as dirs, space separated, or
# turn the flag off with HARNESS_DISABLE="observability".
# HARNESS_OBSERVABILITY_SKIP="apps/internal-tool"

# Extra names that count as "this handler establishes identity", as a regex
# alternation. The default already accepts requireUser, requireAuth, getUser,
# getCurrentUser, authorize and verifyWebhook. Add your auth library's here.
# HARNESS_AUTH_PATTERN='auth\\(|getServerSession|currentUser'


# Extra ratchet metrics, one "label|regex" per line. Use this instead of
# forking when a mistake is specific to this codebase.
# HARNESS_EXTRA_METRICS='legacy-api|from-old-api
# inline-styles|style=\\{\\{'
`);
    console.log(`  ${c.g('added')}   .harness/config.sh`);
  }

  addPackageScripts();
  ensureGitignore();

  // Wire git to .husky/ without letting `husky init` write its own hook file.
  const huskyBin = path.join(CWD, 'node_modules', '.bin', 'husky');
  if (fs.existsSync(huskyBin)) {
    const r = spawnSync(huskyBin, [], { cwd: CWD, stdio: 'pipe' });
    console.log(r.status === 0
      ? `  ${c.g('wired')}   git hooks -> .husky/`
      : `  ${c.y('note')}    could not run husky; run: npx husky`);
  }

  console.log('\n' + c.b('Next:'));
  console.log('  1. npx harness ratchet          record today as the baseline');
  console.log('  2. Fill in docs/CONTEXT.md, then docs/INVARIANTS.md and docs/PLATFORM.md.');
  console.log('     Partial is fine; doctor will remind you what is still blank.');
  console.log('  3. git add -A && git commit -m "add kei-interactive-harness"');
  console.log('  4. SUPABASE_DB_URL=... npx harness rls    audit the real perimeter');
  console.log('  5. Open in Cursor, Claude Code or Antigravity, check the rules loaded, try /repair');
  console.log('\n' + c.d('  Do not run `npx husky init`; it writes a competing pre-commit hook.'));
}

/**
 * Entries the project should never commit. Appended once, in a marked block,
 * and only the lines not already present, so an existing .gitignore is never
 * reordered or duplicated.
 */
function ensureGitignore() {
  const gi = path.join(CWD, '.gitignore');
  const existing = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  const lines = existing.split('\n').map((l) => l.trim());
  const want = [
    'node_modules/',
    '.env',
    '.env.local',
    '.env.*.local',
    '.env.production',
    '.env.development',
    '*.harness-new',
    'semgrep-nightly.json',
    'outdated.json',
    'knip.json',
    'ratchet-trend.txt',
    '.claude/settings.local.json',
    '.harness/shots/',
  ];
  // Treat "node_modules" and "/node_modules" as covering node_modules/.
  const has = (w) => lines.includes(w) || lines.includes(w.replace(/\/$/, '')) || lines.includes('/' + w.replace(/\/$/, ''));
  const missing = want.filter((w) => !has(w));
  if (!missing.length) return;
  const block = (existing && !existing.endsWith('\n') ? '\n' : '') +
    '\n# kei-interactive-harness: never commit these\n' + missing.join('\n') + '\n';
  fs.writeFileSync(gi, existing + block);
  console.log(`  ${c.g('added')}   .gitignore entries (${missing.length})`);
}

function addPackageScripts() {
  const pj = path.join(CWD, 'package.json');
  if (!fs.existsSync(pj)) return;
  const j = JSON.parse(fs.readFileSync(pj, 'utf8'));
  j.scripts = j.scripts || {};
  const deps = { ...(j.dependencies || {}), ...(j.devDependencies || {}) };
  const want = {
    harness: 'harness check',
    'harness:full': 'harness full',
    ratchet: 'harness ratchet',
  };
  // "prepare": "husky" runs on every npm install. Adding it when husky is not a
  // dependency makes every install fail with "husky: command not found".
  if (deps.husky) want.prepare = 'husky';
  else console.log(`  ${c.y('note')}    husky is not installed. npm i -D husky && npx husky init`);
  let changed = false;
  for (const [k, v] of Object.entries(want)) {
    if (!j.scripts[k]) { j.scripts[k] = v; changed = true; }
  }
  if (changed) {
    fs.writeFileSync(pj, JSON.stringify(j, null, 2) + '\n');
    console.log(`  ${c.g('added')}   package.json scripts`);
  }
}

// -------------------------------------------------------------- turn hooks --

/**
 * The end-of-turn check is wired into each agent's own settings file. Those
 * files belong to the project too (permissions, other hooks), so they are not
 * regenerated whole. Sync owns exactly one entry in each, recognised by its
 * command, and leaves everything else alone.
 */
const TURN = {
  cursor: {
    file: '.cursor/hooks.json',
    command: 'node_modules/.bin/harness turn --agent cursor',
    ejected: 'bash harness/run.sh turn --agent cursor',
  },
  claude: {
    file: '.claude/settings.json',
    command: '"$CLAUDE_PROJECT_DIR"/node_modules/.bin/harness turn --agent claude',
    ejected: 'bash "$CLAUDE_PROJECT_DIR"/harness/run.sh turn --agent claude',
  },
  // Antigravity runs hook commands from the folder holding hooks.json.
  antigravity: {
    file: '.agents/hooks.json',
    command: '../node_modules/.bin/harness turn --agent antigravity',
    ejected: 'bash ../harness/run.sh turn --agent antigravity',
  },
};
// Antigravity hooks are named; the harness owns exactly this one.
const ANTIGRAVITY_HOOK = 'harness-turn';
const isTurnCommand = (cmd) => typeof cmd === 'string' && /harness(\/run\.sh)? turn\b/.test(cmd);

function readJson(rel) {
  const p = path.join(CWD, rel);
  if (!fs.existsSync(p)) return { exists: false, data: {} };
  try { return { exists: true, data: JSON.parse(fs.readFileSync(p, 'utf8')) }; }
  catch { return { exists: true, data: null }; }   // unparseable: never touch it
}

/** Put the harness entry into (want) or out of (!want) one agent's hook file. */
function setTurnHook(agent, want, command) {
  const t = TURN[agent];
  const { exists, data } = readJson(t.file);
  if (data === null) return { state: 'unreadable' };
  if (!exists && !want) return { state: 'absent' };
  const before = JSON.stringify(data);

  if (agent === 'antigravity') {
    if (want) data[ANTIGRAVITY_HOOK] = { Stop: [{ type: 'command', command }] };
    else delete data[ANTIGRAVITY_HOOK];
    if (JSON.stringify(data) === before) return { state: want ? 'present' : 'absent' };
    if (!Object.keys(data).length) {
      fs.unlinkSync(path.join(CWD, t.file));
      return { state: 'removed', changed: true };
    }
    write(t.file, JSON.stringify(data, null, 2) + '\n');
    return { state: want ? 'added' : 'removed', changed: true };
  }

  data.hooks = data.hooks || {};
  if (agent === 'cursor') {
    data.version = data.version || 1;
    const list = (data.hooks.stop || []).filter((h) => !isTurnCommand(h.command));
    // One automatic follow-up per turn, enforced by Cursor as well as by turn.js.
    if (want) list.push({ command, loop_limit: 1 });
    if (list.length) data.hooks.stop = list; else delete data.hooks.stop;
  } else {
    const groups = (data.hooks.Stop || [])
      .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isTurnCommand(h.command)) }))
      .filter((g) => g.hooks.length);
    if (want) groups.push({ hooks: [{ type: 'command', command }] });
    if (groups.length) data.hooks.Stop = groups; else delete data.hooks.Stop;
  }
  if (!Object.keys(data.hooks).length) delete data.hooks;

  const after = JSON.stringify(data);
  if (after === before) return { state: want ? 'present' : 'absent' };
  write(t.file, JSON.stringify(data, null, 2) + '\n');
  return { state: want ? 'added' : 'removed', changed: true };
}

function hasTurnHook(agent, data) {
  if (agent === 'cursor') return (data.hooks?.stop || []).some((h) => isTurnCommand(h.command));
  if (agent === 'claude') return (data.hooks?.Stop || []).some((g) => (g.hooks || []).some((h) => isTurnCommand(h.command)));
  return (data[ANTIGRAVITY_HOOK]?.Stop || []).some((h) => isTurnCommand(h.command));
}

function turnEnabled() {
  return !readConfigVar('HARNESS_DISABLE').split(/\s+/).includes('turn');
}

function syncTurnHooks(quiet) {
  const entries = [];
  let changed = false;
  for (const agent of Object.keys(TURN)) {
    const want = turnEnabled() && agents().includes(agent);
    const r = setTurnHook(agent, want, TURN[agent].command);
    if (r.state === 'unreadable') {
      if (!quiet) console.log(`  ${c.y('skipped')} ${TURN[agent].file} ${c.d('(not valid JSON; add the end-of-turn hook by hand, see docs/SETUP.md)')}`);
      continue;
    }
    if (r.changed) changed = true;
    if (want) entries.push(TURN[agent].file);
    if (!quiet && r.changed) console.log(`  ${r.state === 'added' ? c.g('hooked ') : c.d('unhooked')} ${TURN[agent].file} ${c.d('(end-of-turn check)')}`);
  }
  return { entries, changed };
}

// -------------------------------------------------------------------- sync --

/** Numeric compare of x.y.z strings: negative when a is older than b. */
function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

function syncManaged(quiet) {
  const prev = readManifest();
  // An old tag re-run from shell history installs cleanly and would quietly
  // rewrite every managed file backwards. Refuse unless it is deliberate.
  if (prev && cmpVersion(PKG.version, prev.version) < 0 && !process.argv.includes('--allow-downgrade')) {
    console.error(c.r(`This project is on v${prev.version}, but the installed harness is v${PKG.version}.`));
    console.error('Syncing would downgrade it. Install the newer tag first:');
    console.error(`  ${installHint('v' + prev.version)}`);
    console.error(c.d('To roll back on purpose: npx harness sync --allow-downgrade'));
    process.exit(1);
  }
  if (!quiet) {
    const from = prev ? `v${prev.version}` : 'nothing';
    console.log(c.b(`Managed files`) + c.d(` (${from} -> v${PKG.version}, regenerated every sync; ${packageManager()}${usesSupabase() ? ', supabase' : ''})`));
  }
  const files = {};
  let changed = 0;
  for (const m of MANAGED) {
    const cond = conditionFor(m.to);
    if (cond && !cond()) {
      const dest = path.join(CWD, m.to);
      // Remove it only if the harness wrote it. A hand-written file stays.
      if (fs.existsSync(dest) && fs.readFileSync(dest, 'utf8').includes('Generated by kei-interactive-harness')) {
        fs.unlinkSync(dest);
        if (m.to.startsWith('.agents/skills/')) {
          try { fs.rmdirSync(path.dirname(dest)); } catch {}   // only if empty
        }
        const why = /15-supabase/.test(m.to) && !usesSupabase() ? 'no Supabase in this project' : 'agent not in HARNESS_AGENTS';
        if (!quiet) console.log(`  ${c.d('removed')} ${m.to} ${c.d('(' + why + ')')}`);
      }
      continue;
    }
    const out = render(m);
    const dest = path.join(CWD, m.to);
    const existed = fs.existsSync(dest);
    const current = existed ? fs.readFileSync(dest, 'utf8') : '';
    const same = existed && current === out;
    // A file at a managed path that does not carry the harness header is one
    // the project wrote itself, before the harness arrived. Never clobber it:
    // leave it, put the harness version beside it, and say so.
    const foreign = existed && !same && !current.includes('Generated by kei-interactive-harness');
    if (foreign) {
      write(m.to + '.harness-new', out, m.exec);
      if (!quiet) console.log(`  ${c.y('yours   ')} ${m.to}  ${c.d('(harness version written to ' + m.to + '.harness-new; merge, then delete it)')}`);
      continue;
    }
    if (!same) { write(m.to, out, m.exec); changed++; }
    files[m.to] = 'managed';
    if (!quiet && !same) console.log(`  ${existed ? c.g('updated') : c.g('added  ')} ${m.to}`);
  }
  const hooks = syncTurnHooks(quiet);
  const mirrors = syncMirrors(quiet);
  if (!quiet && changed === 0 && !hooks.changed && !mirrors.changed.length) console.log(c.d('  already in step, nothing to write'));
  writeManifest({
    version: PKG.version,
    syncedAt: new Date().toISOString(),
    managed: Object.keys(files).sort(),
    mirrored: mirrors.mirrored,
    hookEntries: hooks.entries,
  });
  return Object.keys(files).length;
}

function sync() {
  const n = syncManaged();
  console.log('\n' + c.d(`${n} managed files at v${PKG.version}.`));
  console.log(c.d('Your rules in .cursor/rules/90-*.mdc, docs/, and .harness/ were untouched.'));
  const stale = TEMPLATES.filter((t) => !fs.existsSync(path.join(CWD, t.to)));
  if (stale.length) {
    console.log('\n' + c.y('New project templates available since your last version:'));
    for (const t of stale) console.log(`  ${t.to}   ${c.d('npx harness adopt ' + t.to)}`);
  }
}

function adopt(rel) {
  const t = TEMPLATES.find((x) => x.to === rel);
  if (!t) { console.error(`Not a template: ${rel}`); process.exit(1); }
  if (fs.existsSync(path.join(CWD, rel))) { console.error(`${rel} already exists.`); process.exit(1); }
  write(rel, fs.readFileSync(path.join(LIB, t.from), 'utf8'));
  console.log(c.g(`added ${rel}`));
}

// ------------------------------------------------------------------ doctor --

function doctor() {
  const m = readManifest();
  console.log(c.b('kei-interactive-harness doctor') + '\n');
  console.log(`  package version   ${PKG.version}`);
  console.log(`  project synced at ${m ? m.version : c.r('never — run: npx harness init')}`);
  if (m && cmpVersion(m.version, PKG.version) < 0) {
    console.log(`  ${c.y(`behind: run npx harness sync to move ${m.version} -> ${PKG.version}`)}`);
  } else if (m && cmpVersion(m.version, PKG.version) > 0) {
    console.log(`  ${c.r(`installed package is older than this project; reinstall: ${installHint('v' + m.version)}`)}`);
  }

  console.log(`  package manager   ${packageManager()}${isPnpmWorkspace() ? ' (workspace)' : ''}`);
  console.log(`  update command    ${installHint('<tag>')} && npx harness sync`);
  console.log(`  supabase          ${usesSupabase() ? 'yes' : c.d('no  (Supabase rule and database audit are off; they switch on at the next sync once it is added)')}`);

  console.log('\n' + c.b('  Managed') + c.d(' (regenerated on sync)'));
  let drifted = 0;
  for (const mf of MANAGED) {
    const cond = conditionFor(mf.to);
    if (cond && !cond()) continue;
    const dest = path.join(CWD, mf.to);
    if (!fs.existsSync(dest)) { console.log(`    ${c.r('missing')} ${mf.to}`); drifted++; continue; }
    const want = render(mf);
    if (fs.readFileSync(dest, 'utf8') !== want) {
      console.log(`    ${c.y('edited ')} ${mf.to} ${c.d('(sync will overwrite)')}`);
      drifted++;
    }
  }
  if (!drifted) console.log(c.d('    all in step with the package'));

  console.log('\n' + c.b('  End-of-turn check') + c.d(' (one entry in each agent\'s settings; the rest of the file is yours)'));
  for (const agent of Object.keys(TURN)) {
    const want = turnEnabled() && agents().includes(agent);
    const { exists, data } = readJson(TURN[agent].file);
    const has = !!data && hasTurnHook(agent, data);
    if (data === null) console.log(`    ${c.r('invalid')} ${TURN[agent].file} ${c.d('(not valid JSON)')}`);
    else if (want && !has) console.log(`    ${c.r('missing')} ${TURN[agent].file} ${c.d('(run: npx harness sync)')}`);
    else if (want) console.log(`    ${c.g('hooked ')} ${TURN[agent].file}`);
    else console.log(`    ${c.d('off    ')} ${TURN[agent].file}${exists ? '' : c.d(' (absent)')}`);
  }
  // Claude Code reads AGENTS.md only when there is no CLAUDE.md. A CLAUDE.md
  // without the import would quietly drop the whole contract.
  for (const f of ['CLAUDE.md', '.claude/CLAUDE.md']) {
    const p = path.join(CWD, f);
    if (agents().includes('claude') && fs.existsSync(p) && !/^@AGENTS\.md\s*$/m.test(fs.readFileSync(p, 'utf8'))) {
      console.log('\n  ' + c.y(`${f} exists without importing AGENTS.md, so Claude Code will not read the contract.`));
      console.log('  ' + c.d('Add a line with just: @AGENTS.md'));
    }
  }

  console.log('\n' + c.b('  Yours') + c.d(' (sync never touches)'));
  const mine = [
    ...TEMPLATES.map((t) => t.to),
    '.harness/config.sh', '.harness/ratchet.txt', '.harness/goals.txt',
  ];
  for (const f of mine) {
    const ok = fs.existsSync(path.join(CWD, f));
    console.log(`    ${ok ? c.g('present') : c.d('absent ')} ${f}`);
  }
  const overrides = [
    ...safeReaddir(path.join(CWD, '.cursor/rules')).filter((f) => /^9\d/.test(f)).map((f) => `.cursor/rules/${f}`),
    ...safeReaddir(path.join(CWD, '.claude/rules')).filter((f) => /^9\d/.test(f)).map((f) => `.claude/rules/${f}`),
    ...safeReaddir(path.join(CWD, '.agents/rules')).filter((f) => /^9\d/.test(f)).map((f) => `.agents/rules/${f}`),
  ].filter((f) => !isHarnessFile(path.join(CWD, f)));
  for (const h of safeReaddir(path.join(CWD, '.husky')).filter((f) => f.endsWith('.local'))) {
    console.log(`    ${c.g('present')} .husky/${h} ${c.d('(project hook)')}`);
  }
  for (const f of overrides) console.log(`    ${c.g('present')} ${f} ${c.d('(project rule)')}`);

  const mirrors = projectMirrors();
  if (mirrors.length || existingMirrors().length) {
    console.log('\n' + c.b('  Your rules and commands, mirrored') + c.d(' (from .cursor/ to the other agents)'));
    const wanted = new Set(mirrors.map((m) => m.to));
    for (const m of mirrors) {
      const dest = path.join(CWD, m.to);
      const current = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : null;
      if (current !== null && !current.includes(MIRROR_MARK)) console.log(`    ${c.d('yours  ')} ${m.to} ${c.d('(hand-written; not mirrored over)')}`);
      else if (current !== renderMirror(m)) console.log(`    ${c.y('stale  ')} ${m.to} ${c.d('(run: npx harness sync)')}`);
      else console.log(`    ${c.g('in step')} ${m.to}`);
    }
    for (const rel of existingMirrors().filter((r) => !wanted.has(r))) {
      console.log(`    ${c.y('orphan ')} ${rel} ${c.d('(its source is gone; run: npx harness sync)')}`);
    }
  }

  console.log('\n' + c.b('  package.json scripts the checks call') + c.d(' (absent ones are skipped)'));
  let scripts = {};
  try { scripts = JSON.parse(fs.readFileSync(path.join(CWD, 'package.json'), 'utf8')).scripts || {}; } catch {}
  for (const k of ['typecheck', 'lint', 'test:unit', 'test:e2e', 'build', 'size']) {
    console.log(`    ${scripts[k] ? c.g('present') : c.d('absent ')} ${k}`);
  }

  const strays = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    for (const e of safeReaddir(d)) {
      if (e === 'node_modules' || e === '.git') continue;
      const p = path.join(d, e);
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (e.endsWith('.harness-new')) strays.push(path.relative(CWD, p));
    }
  };
  walk(CWD, 0);
  if (strays.length) {
    console.log('\n  ' + c.y('Unmerged .harness-new files (git ignores these, so they are easy to forget):'));
    for (const f of strays) console.log(`    ${f}`);
  }

  const inv = path.join(CWD, 'docs/INVARIANTS.md');
  if (fs.existsSync(inv) && fs.readFileSync(inv, 'utf8').includes('`______`')) {
    console.log('\n  ' + c.y('docs/INVARIANTS.md still has unfilled blanks.'));
    console.log('  ' + c.d('That file is what makes the harness know your system.'));
  }
}

function safeReaddir(p) { try { return fs.readdirSync(p); } catch { return []; } }

// ------------------------------------------------------------------- fleet --

/** Which of my projects are on which version. */
function fleet(dir) {
  const root = path.resolve(dir || path.join(os.homedir(), 'code'));
  console.log(c.b(`kei-interactive-harness across ${root}`) + c.d(`  (package here: v${PKG.version})`) + '\n');
  let found = 0;
  for (const name of safeReaddir(root)) {
    const mp = path.join(root, name, '.harness', 'manifest.json');
    if (!fs.existsSync(mp)) continue;
    found++;
    let v = '?';
    try { v = JSON.parse(fs.readFileSync(mp, 'utf8')).version; } catch {}
    const mark = v === PKG.version ? c.g('current') : c.y('behind ');
    console.log(`  ${mark}  ${v.padEnd(10)} ${name}`);
  }
  if (!found) console.log(c.d('  No harness projects found. Pass a directory: npx harness fleet ~/work'));
  else console.log('\n' + c.d('  Update one:  cd <project> && <npm i -D | pnpm add -D -w> github:kei-inc/kei-interactive-harness#<tag> && npx harness sync'));
}

// ------------------------------------------------------------------- eject --

/** The one-way door. Copy everything in, drop the dependency, own it forever. */
function eject() {
  console.log(c.b('Ejecting kei-interactive-harness into this project.') + '\n');
  const copyTree = (src, dst) => {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src, { withFileTypes: true })) {
      const s = path.join(src, e.name), d = path.join(dst, e.name);
      if (e.isDirectory()) copyTree(s, d);
      else { fs.copyFileSync(s, d); if (s.endsWith('.sh')) fs.chmodSync(d, 0o755); }
    }
  };
  copyTree(path.join(LIB, 'scripts'), path.join(CWD, 'harness/scripts'));
  copyTree(path.join(LIB, 'sql'), path.join(CWD, 'harness/sql'));
  fs.copyFileSync(path.join(LIB, 'semgrep.yml'), path.join(CWD, 'harness/semgrep.yml'));

  // Managed files lose their do-not-edit header, because now you may.
  for (const m of MANAGED) {
    const dest = path.join(CWD, m.to);
    if (fs.existsSync(dest)) {
      let s = fs.readFileSync(dest, 'utf8');
      s = s.replace(/^# Generated by kei-interactive-harness[^\n]*\n# Project-specific[^\n]*\n/m, '');
      s = s.replace(/<!-- Generated by kei-interactive-harness[\s\S]*?-->\n\n?/m, '');
      fs.writeFileSync(dest, s);
    }
  }
  // The hooks and workflows called the CLI. Point them at the ejected copy.
  const rewire = (rel, pairs) => {
    const f = path.join(CWD, rel);
    if (!fs.existsSync(f)) return;
    let t = fs.readFileSync(f, 'utf8');
    for (const [a, b] of pairs) t = t.split(a).join(b);
    fs.writeFileSync(f, t);
  };
  // A small dispatcher stands in for the CLI, so every call site keeps its shape.
  write('harness/run.sh', `#!/usr/bin/env bash
# Stands in for the harness CLI after eject.
export HARNESS_LIB="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
cmd="\$1"; shift || true
# Antigravity runs hooks from .agents/; turn.js takes the root from its payload.
case "\$cmd \$*" in
  "turn "*"--agent antigravity"*) ;;
  *) export HARNESS_PROJECT_ROOT="\${HARNESS_PROJECT_ROOT:-$(pwd)}" ;;
esac
case "\$cmd" in
  quick|check|full) exec bash "\$HARNESS_LIB/scripts/harness.sh" "\$cmd" ;;
  boundaries) exec bash "\$HARNESS_LIB/scripts/check-boundaries.sh" "\$@" ;;
  stack)      exec bash "\$HARNESS_LIB/scripts/check-stack.sh" "\$@" ;;
  rls)        exec bash "\$HARNESS_LIB/scripts/check-rls.sh" "\$@" ;;
  grants)     exec bash "\$HARNESS_LIB/scripts/grants.sh" "\$@" ;;
  migrations) exec bash "\$HARNESS_LIB/scripts/check-migrations.sh" "\$@" ;;
  semgrep)    exec bash "\$HARNESS_LIB/scripts/semgrep.sh" "\$@" ;;
  spikes)     exec bash "\$HARNESS_LIB/scripts/spikes.sh" "\$@" ;;
  turn)       exec node "\$HARNESS_LIB/scripts/turn.js" "\$@" ;;
  shot)       exec node "\$HARNESS_LIB/scripts/shot.js" "\$@" ;;
  ratchet)    exec bash "\$HARNESS_LIB/scripts/ratchet.sh" "\$@" ;;
  *) echo "usage: harness/run.sh <quick|check|full|boundaries|stack|rls|grants|migrations|semgrep|spikes|turn|shot|ratchet>"; exit 2 ;;
esac
`, true);
  const pairs = [
    ['./node_modules/.bin/harness', 'bash harness/run.sh'],
    ['pnpm exec harness', 'bash harness/run.sh'],
    ['npx harness', 'bash harness/run.sh'],
  ];
  for (const f of ['.husky/pre-commit', '.husky/pre-push', '.github/workflows/ci.yml', '.github/workflows/nightly.yml']) {
    rewire(f, pairs);
  }
  for (const agent of Object.keys(TURN)) {
    const { data } = readJson(TURN[agent].file);
    if (data && hasTurnHook(agent, data)) setTurnHook(agent, true, TURN[agent].ejected);
  }
  console.log(c.g('  Hooks and workflows rewired to ./harness/'));

  write('.harness/EJECTED', `Ejected from kei-interactive-harness v${PKG.version} on ${new Date().toISOString()}\n` +
    `The check logic now lives in ./harness/. Set HARNESS_LIB=./harness when running it.\n` +
    `This project no longer receives harness updates.\n`);
  console.log(c.g('  Logic copied to ./harness/'));
  console.log(c.g('  Managed headers removed; every file is yours now.'));
  console.log('\n' + c.y('  This project will no longer receive updates.'));
  console.log(c.d('  Remove the dependency: npm uninstall kei-interactive-harness'));
  console.log(c.d('  Then run checks with:  bash harness/run.sh check'));
}

// ------------------------------------------------------------------- checks --

/**
 * Run a package.json script, or say plainly that nothing ran. A CI step that
 * skipped everything must not look the same as one that tested something, so
 * in GitHub Actions a missing script leaves a warning on the run and a line in
 * the job summary. It still passes: absence is a gap to see, not a failure.
 */
function runScript(name) {
  if (!name) { console.error('usage: harness run <script>'); process.exit(2); }
  if (!(readPackageJson().scripts || {})[name]) {
    const msg = `No "${name}" script in package.json, so nothing ran.`;
    if (process.env.GITHUB_ACTIONS) {
      console.log(`::warning title=Nothing ran: ${name}::${msg} This step passed without checking anything.`);
      if (process.env.GITHUB_STEP_SUMMARY) {
        fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
          `- :warning: **${name}**: nothing ran (no \`${name}\` script in package.json)\n`);
      }
    }
    console.log(c.y(`skipped: ${msg}`));
    process.exit(0);
  }
  const r = spawnSync(packageManager(), ['run', name], { stdio: 'inherit', cwd: CWD });
  process.exit(r.status === null ? 1 : r.status);
}

function run(script, args) {
  const r = spawnSync('bash', [path.join(LIB, 'scripts', script), ...args], {
    stdio: 'inherit',
    env: { ...process.env, HARNESS_PROJECT_ROOT: CWD, HARNESS_LIB: LIB },
  });
  process.exit(r.status === null ? 1 : r.status);
}

// --------------------------------------------------------------------- main --

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'init': init(); break;
  case 'sync': sync(); break;
  case 'adopt': adopt(rest[0]); break;
  case 'mirror': mirrorCommand(rest); break;
  case 'doctor': doctor(); break;
  case 'fleet': fleet(rest[0]); break;
  case 'eject': eject(); break;

  case 'quick': case 'check': case 'full': run('harness.sh', [cmd]); break;
  case 'ratchet': run('ratchet.sh', rest); break;
  case 'boundaries': run('check-boundaries.sh', rest); break;
  case 'stack': run('check-stack.sh', rest); break;
  case 'rls': run('check-rls.sh', rest); break;
  case 'grants': run('grants.sh', rest); break;
  case 'migrations': run('check-migrations.sh', rest); break;
  case 'semgrep': run('semgrep.sh', rest); break;
  case 'spikes': run('spikes.sh', rest); break;
  case 'shot': {
    const r = spawnSync('node', [path.join(LIB, 'scripts', 'shot.js'), ...rest], {
      stdio: 'inherit', env: { ...process.env, HARNESS_PROJECT_ROOT: CWD, HARNESS_LIB: LIB },
    });
    process.exit(r.status === null ? 1 : r.status);
  }
  case 'turn': {
    // Antigravity calls this from .agents/; turn.js takes the root from its payload.
    const env = { ...process.env, HARNESS_LIB: LIB };
    if (!(rest.includes('antigravity') && !process.env.HARNESS_PROJECT_ROOT)) env.HARNESS_PROJECT_ROOT = CWD;
    const r = spawnSync('node', [path.join(LIB, 'scripts', 'turn.js'), ...rest], { stdio: 'inherit', env });
    process.exit(r.status === null ? 1 : r.status);
  }
  case 'run': runScript(rest[0]); break;

  case 'lib': console.log(LIB); break;
  case 'version': case '--version': console.log(PKG.version); break;
  default:
    console.log(`kei-interactive-harness v${PKG.version}

  Setting up
    init            install into this project
    sync            regenerate managed files from the installed version
                    (refuses to downgrade; --allow-downgrade to roll back)
    adopt <file>    take a project template added since you installed
    mirror          copy your own .cursor/ rules and commands to the other
                    agents (--stage: and stage them; pre-commit runs this)
    eject           copy everything in and stop receiving updates

  Looking around
    doctor          version, drift, and what is yours versus managed
    fleet [dir]     which of your projects are on which version

  Running checks
    quick           pre-commit set, seconds
    check           pre-push set, under a minute
    full            everything, including security scans
    ratchet         debt against the baseline
    ratchet --new   only what this branch added
    ratchet --goals distance to your targets
    boundaries      the non-negotiables
    spikes          every SPIKE marker, oldest first (--strict fails if any)
    turn            what the agent's end-of-turn hook runs: blocks in changed files
    shot <url>      render at a design's frame width; --reference to compare,
                    --styles to measure (needs the project's Playwright)
    lib             print the package lib path (for CI)
    stack           Next.js, Supabase, Cloudflare specifics
    rls             audit the live database perimeter
    grants          print today's Data API grants as a migration
    migrations      migration order, drift, and local database state
    semgrep         static analysis: new findings only (--pr, --push, --sweep)
    run <script>    run a package.json script; flags it in CI when there is none
`);
}
