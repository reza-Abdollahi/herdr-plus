import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { temp, put, run } from './fixtures/repo.mjs';

test('detects and masks generic and private matches, with safe exceptions and hash allowlist', () => {
  const root = temp();
  put(root, 'terms', 'ACME-SECRET\n# ignored\n');
  put(root, 'safe', 'name@example.com name@users.noreply.github.com /Users/test /home/runner unACME-SECRETsuffix');
  assert.equal(run('scrub.mjs', '--root', root, '--terms', `${root}/terms`).status, 0);
  const planted = ['ACME-SECRET', 'someone' + '@private.invalid', '/Users/' + 'alice/private', 'dev.' + 'azure.com', 'password=' + '"abcdefghi"', 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789', ''].join('\n');
  put(root, 'bad', planted);
  const result = run('scrub.mjs', '--root', root, '--terms', `${root}/terms`);
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /bad:1/);
  assert.doesNotMatch(result.stdout + result.stderr, /ACME-SECRET|abcdefghi|someone@private/);
  put(root, 'scrub-allow.json', { [crypto.createHash('sha256').update(planted).digest('hex')]: 'fixture' });
  assert.equal(run('scrub.mjs', '--root', root, '--terms', `${root}/terms`).status, 0);
  assert.ok(fs.existsSync(`${root}/bad`));
});

test('history scan sees secrets removed from working tree and masks them', () => {
  const root = temp();
  const git = (...args) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q');
  put(root, 'old', 'ACME-SECRET');
  git('add', 'old');
  const tree = git('write-tree');
  const commit = spawnSync('git', ['-c', 'user.name=Tester', '-c', 'user.email=test@example.com', 'commit-tree', tree, '-m', 'fixture'], { cwd: root, encoding: 'utf8' });
  assert.equal(commit.status, 0, commit.stderr);
  git('update-ref', 'refs/heads/main', commit.stdout.trim());
  put(root, 'old', 'safe');
  put(root, 'terms', 'ACME-SECRET');
  assert.equal(run('scrub.mjs', '--root', root, '--terms', `${root}/terms`).status, 0);
  const scan = run('scrub.mjs', '--root', root, '--history', '--terms', `${root}/terms`);
  assert.equal(scan.status, 1);
  assert.match(scan.stdout, /git-history:/);
  assert.doesNotMatch(scan.stdout, /ACME-SECRET/);
});

test('detects private keys and bearer credentials in text and binary data', () => {
  const root = temp();
  put(root, 'key', ['-----BEGIN ' + 'PRIVATE KEY-----', 'body', '-----END ' + 'PRIVATE KEY-----'].join('\n'));
  put(root, 'bearer', 'Bearer ' + 'a'.repeat(45));
  fs.writeFileSync(`${root}/binary`, Buffer.from([0, ...Buffer.from('ACME-SECRET')]));
  put(root, 'terms', 'ACME-SECRET');
  const result = run('scrub.mjs', '--root', root, '--terms', `${root}/terms`);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /key:1:/);
  assert.match(result.stdout, /bearer:1:/);
  assert.match(result.stdout, /binary:1:/);
  assert.doesNotMatch(result.stdout, /ACME-SECRET|a{10}/);
});

test('word terms use punctuation boundaries and binary runs are scanned', () => {
  const root = temp();
  put(root, 'terms', 'acme');
  put(root, 'words', 'acme-board Acme-Group acme.board AcmeBoard');
  fs.writeFileSync(`${root}/nul`, Buffer.from('\0acme-board\0'));
  fs.writeFileSync(`${root}/invalid`, Buffer.concat([Buffer.from([255]), Buffer.from('acme-board') ]));
  const result = run('scrub.mjs', '--root', root, '--terms', `${root}/terms`);
  assert.equal(result.status, 1);
  assert.equal((result.stdout.match(/words:1:/g) || []).length, 3);
  assert.match(result.stdout, /nul:1:/);
  assert.match(result.stdout, /invalid:1:/);
  assert.doesNotMatch(result.stdout, /acme-board/i);
});

test('binary generic secrets are masked and can be hash-allowlisted', () => {
  const root = temp();
  const data = Buffer.concat([Buffer.from([255]), Buffer.from('password=' + '"notasecret"')]);
  fs.writeFileSync(`${root}/binary`, data);
  const result = run('scrub.mjs', '--root', root);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /binary:1: pas\*\*\*/);
  assert.doesNotMatch(result.stdout, /notasecret/);
  put(root, 'scrub-allow.json', { [crypto.createHash('sha256').update(data).digest('hex')]: 'fixture' });
  assert.equal(run('scrub.mjs', '--root', root).status, 0);
});

test('history mode fails closed when there is no git repository', () => {
  assert.equal(run('scrub.mjs', '--root', temp(), '--history').status, 1);
});
