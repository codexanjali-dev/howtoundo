import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { lookup } from '../src/engine.js';

const data = JSON.parse(readFileSync(new URL('../dist/recipes.json', import.meta.url)));
const find = (line) => lookup(line, data)[0];

test('S3 recovery inspection preserves explicit profile and region', () => {
  const cases = [
    ['aws --profile work --region us-east-1 s3 rm s3://demo/key', 'aws --profile work --region us-east-1 '],
    ['aws s3 rm s3://demo/key --profile work', 'aws --profile work '],
    ['aws --profile=work s3 sync dist s3://demo --delete', 'aws --profile=work '],
    ['aws s3 sync dist s3://demo --delete --profile work --region=us-east-1', 'aws --profile work --region=us-east-1 '],
  ];
  for (const [line, prefix] of cases) {
    const { recipe } = find(line);
    assert.equal(recipe.undo, 'partial', line);
    assert.deepEqual(recipe.steps.map((step) => step.run), [
      prefix + 'sts get-caller-identity',
      prefix + 's3api list-object-versions --bucket <bucket> --prefix <key>',
    ], line);
  }
});

test('S3 recovery is limited to inspection and unsupported contexts decline', () => {
  for (const line of [
    'aws s3 rm',
    'aws s3 sync --delete',
    'aws --endpoint-url https://example.invalid s3 rm s3://demo/key',
    'aws s3 sync dist s3://demo --delete --endpoint-url=https://example.invalid',
    'aws s3 rm s3://demo/key --request-payer requester',
    'aws s3 sync dist s3://demo --delete --no-sign-request',
    'aws s3 rm s3://demo/key --no-verify-ssl',
    'aws s3 sync dist s3://demo --delete --ca-bundle fake',
  ]) assert.equal(find(line).recipe, null, line);
  for (const line of ['aws s3 rm s3://demo/key --dryrun', 'aws s3 sync dist s3://demo --delete --dryrun']) {
    assert.equal(find(line).recipe, null, line);
    assert.equal(find(line).harmless, true, line);
  }
  const local = find('aws s3 sync s3://demo dist --delete').recipe;
  assert.match(local.caveat, /local folder, skip the AWS steps/);
});
