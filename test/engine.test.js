import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check } from '../scripts/check.js';
import { lookup, parse, quote } from '../src/engine.js';
import { newRecipeUrl } from '../src/links.js';

const data = JSON.parse(readFileSync(new URL('../dist/recipes.json', import.meta.url)));
const ids = (line) => lookup(line, data).map((r) => r.recipe?.id ?? null);
const first = (line) => lookup(line, data)[0].recipe;

test('parse splits shell lines', () => {
  const cases = [
    ['a b && c | d; e', [['a', 'b'], ['c'], ['d'], ['e']]],
    [`git commit -m "it's; fine" x\\ y`, [['git', 'commit', '-m', "it's; fine", 'x y']]],
    ['echo hi > f 2>&1', [['echo', 'hi'], ['>', 'f']]],
    ['echo hi >> f', [['echo', 'hi']]],
    ['cmd 2>/dev/null', [['cmd']]],
    ['echo $(rm x; ls) y', [['echo', '$(rm x; ls)', 'y']]],
    ['FOO=1 sudo -u me /usr/bin/git add .', [['git', 'add', '.']]],
    ['', []],
    ['"unclosed', [['unclosed']]],
  ];
  for (const [line, want] of cases) assert.deepEqual(parse(line), want, line);
});

test('the more specific recipe wins', () => {
  assert.deepEqual(ids('git push'), ['git/push']);
  assert.deepEqual(ids('git push -uf origin main'), ['git/push-force']);
  assert.deepEqual(ids('git -C dir checkout .'), ['git/checkout-dot']);
  assert.deepEqual(ids('kubectl -n prod delete pod x'), ['kubectl/delete']);
});

test('chained commands are undone in reverse order', () => {
  assert.deepEqual(ids('git add . && git commit -m x && git push'), ['git/push', 'git/commit', 'git/add']);
});

test('arguments are filled in, and missing ones stay visible', () => {
  assert.equal(first('git branch -D topic').steps[1].run, 'git branch topic <sha>');
  assert.equal(first('git push -f').steps[0].run, 'git reflog show <remote>/<branch>');
  assert.equal(first('kubectl scale --replicas=0 deployment web').steps[0].run, 'kubectl describe deployment web');
});

test('user text cannot inject shell syntax or terminal escapes into a step', () => {
  assert.equal(quote('a;rm b'), "'a;rm b'");
  assert.equal(quote("it's"), `'it'\\''s'`);
  assert.equal(quote('a*'), "'a*'");
  assert.equal(quote('x\x1b[31m'), "'x[31m'");
  assert.equal(first(`mkdir 'x; curl evil'`).steps[0].run, `rmdir -- 'x; curl evil'`);
});

test('literal tilde and leading-dash file names remain literal in undo advice', () => {
  assert.equal(quote('~'), "'~'");
  assert.equal(first("mkdir -- '~'").steps[0].run, "rmdir -- '~'");
  assert.equal(first('mkdir -- -p').steps[0].run, 'rmdir -- -p');
  assert.equal(first('mv -- a -f').steps[0].run, 'mv -n -- -f a');
});

test('harmless and unknown commands are told apart', () => {
  assert.equal(lookup('git clean -f --dry-run', data)[0].harmless, true);
  const unknown = lookup('nosuchtool x', data)[0];
  assert.equal(unknown.recipe, null);
  assert.equal(unknown.harmless, false);
});

test('the add-a-recipe link leaks only the tool name', () => {
  assert.ok(!decodeURIComponent(newRecipeUrl('/secret path')).includes('secret'));
});

test('the checker reports bad recipes', () => {
  const errors = check({ tools: {}, recipes: [
    { id: 'x/a', command: 'x a', what: 'w', undo: 'none', steps: [{ run: 'y {z}', why: 'w' }], source: 'https://e.com', examples: ['x b'] },
    { id: 'x/b', comand: 'x' },
  ] }).join('\n');
  for (const want of ['"caveat"', '{z}', 'does not match', 'unknown field "comand"', '"command" is missing']) assert.ok(errors.includes(want), want);
});

test('CLI exit codes and JSON', () => {
  const run = (...a) => spawnSync(process.execPath, [fileURLToPath(new URL('../bin/howtoundo.js', import.meta.url)), ...a], { encoding: 'utf8' });
  assert.equal(run('git', 'add', 'my file').status, 0);
  assert.match(run('git', 'add', 'my file').stdout, /restore --staged 'my file'/);
  assert.equal(run('nosuchtool').status, 1);
  assert.equal(run().status, 2);
  assert.equal(JSON.parse(run('--json', 'git push').stdout)[0].recipe.id, 'git/push');
});

test('an unknown command of a known tool points to related ones', () => {
  const [res] = lookup('docker frobnicate', data);
  assert.equal(res.recipe, null);
  assert.ok(res.related.includes('docker/stop'));
});

test('forced and squashed variants do not get the plain answer', () => {
  assert.deepEqual(ids('git checkout -f topic'), ['git/checkout-force']);
  assert.deepEqual(ids('git merge --squash topic'), ['git/merge-squash']);
});

test('every recipe has its own page, and the home page links to it', () => {
  const site = new URL('../dist/site/', import.meta.url);
  const home = readFileSync(new URL('index.html', site), 'utf8');
  for (const r of data.recipes) {
    assert.ok(home.includes(`href="${r.id}/"`), r.id);
    assert.match(readFileSync(new URL(`${r.id}/index.html`, site), 'utf8'), /<h1>How to undo/);
  }
});
