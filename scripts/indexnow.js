// Tells the search engines that support IndexNow, such as Bing, which pages changed.
// Usage: node scripts/indexnow.js <commit that was live before>. Without one, it reports every page.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { SITE } from './pages.js';

const KEY = '50b3c99aadae2dbeaf7f74e984d52040'; // not a secret: site/<key>.txt shows that we own the site
const live = process.argv[2];
const { recipes } = JSON.parse(readFileSync(new URL('../dist/recipes.json', import.meta.url)));

function changed() {
  if (!live) return recipes;
  const files = execFileSync('git', ['diff', '--name-only', live, 'HEAD'], { encoding: 'utf8' }).split('\n');
  return recipes.filter((r) => files.includes(`recipes/${r.id}.yaml`));
}

const urlList = changed().map((r) => `${SITE}${r.id}/`);
if (urlList.length) {
  const body = JSON.stringify({ host: new URL(SITE).host, key: KEY, keyLocation: `${SITE}${KEY}.txt`, urlList: [SITE, ...urlList] });
  const res = await fetch('https://api.indexnow.org/indexnow', { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body });
  console.log(`Told IndexNow about ${urlList.length} pages: ${res.status}`);
  if (!res.ok) process.exitCode = 1;
} else console.log('No page changed.');
