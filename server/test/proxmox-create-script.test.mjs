// Script de creation du conteneur (deploy/lxc/proxmox-create-lxc.sh), lance pour
// de vrai avec de fausses commandes Proxmox (pct, pvesm, pveam, pvesh) et un vrai
// depot git local a la place de GitHub. Verifie QUELLE version part dans le
// conteneur : la derniere stable par defaut, jamais une preversion ni `main`.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, '..', '..', 'deploy', 'lxc', 'proxmox-create-lxc.sh');
const PUBLIC_URL = 'https://github.com/PrudhommeWTF/OsteoSoft.git';
const TEMPLATE = 'debian-13-standard_13.1-1_amd64.tar.zst';

const FAKES = {
  id: 'echo 0',
  pvesh: 'echo 100',
  pvesm: "printf 'Name Type Status\\nlocal-lvm lvmthin active\\n'",
  pveam: `echo "local:vztmpl/${TEMPLATE} 120MB"`,
  // `pct status` echoue : le conteneur n'existe pas encore.
  pct: 'echo "$*" >> "$FAKE_LOG"\n[ "$1" != status ]',
};

let root;
let bin;

function makeRepo(name, tags) {
  const dir = path.join(root, name);
  const git = (...args) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
  fs.mkdirSync(dir);
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  // Tags annotes : ls-remote ajoute alors des lignes « ^{} », a ignorer.
  for (const tag of tags) git('tag', '-a', tag, '-m', tag);
  return dir;
}

function run(repo, env = {}) {
  const log = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'pct.log');
  const result = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      FAKE_LOG: log,
      // L'adresse publique mene au depot local : aucun acces reseau.
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`,
      GIT_CONFIG_VALUE_0: PUBLIC_URL,
      ...env,
    },
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
  return {
    ...result,
    calls,
    install: calls.split('\n').find((l) => l.includes(' env ') && l.endsWith('install.sh')) ?? '',
  };
}

describe('proxmox-create-lxc.sh : version installee', () => {
  let repo;

  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'osteo-proxmox-'));
    bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    for (const [name, body] of Object.entries(FAKES)) {
      fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    }
    repo = makeRepo('depot', ['v0.4.1-rc.64', 'v1.9.0', 'v1.10.0', 'v1.11.0-rc.3']);
  });
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  test('sans reglage : derniere stable, ni preversion ni main ni code local', () => {
    const r = run(repo);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.install, / BRANCH=v1\.10\.0 /);
    assert.ok(r.install.includes(`REPO_URL=${PUBLIC_URL} `));
    assert.doesNotMatch(r.calls, /osteosoft-src\.tgz/);
  });

  test('BRANCH seul : version demandee', () => {
    const r = run(repo, { BRANCH: 'v1.9.0' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.install, / BRANCH=v1\.9\.0 /);
  });

  test('ancienne commande avec REPO_URL et BRANCH : inchangee', () => {
    const r = run(repo, { REPO_URL: PUBLIC_URL, BRANCH: 'v1.9.0' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.install, / BRANCH=v1\.9\.0 /);
  });

  test('LOCAL_SOURCE=true : code du dossier, sans clone', () => {
    const r = run(repo, { LOCAL_SOURCE: 'true' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.calls, /osteosoft-src\.tgz/);
    assert.doesNotMatch(r.install, /BRANCH=/);
  });

  test('aucune stable, ou depot injoignable : arret avant de creer le conteneur', () => {
    const rcOnly = makeRepo('rc-seules', ['v1.0.0-rc.1']);
    for (const source of [rcOnly, path.join(root, 'absent')]) {
      const r = run(source);
      assert.equal(r.status, 1);
      assert.match(r.stderr, /BRANCH=/);
      assert.doesNotMatch(r.calls, /^create /m);
    }
  });
});
