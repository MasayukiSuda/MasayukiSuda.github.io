// フィルタを取得して変換し、rules/ に書き出す。中身が変わっていなければ何も書かない。
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { convert, RULE_LIMIT } from './convert.mjs';

const SOURCES = {
  easylist: 'https://easylist.to/easylist/easylist.txt',
  easyprivacy: 'https://easylist.to/easylist/easyprivacy.txt',
};
// 取得先の不調で中身が減ったまま配らないための下限。
const MIN_SOURCE_LINES = 30_000;
const outDir = new URL('../rules/', import.meta.url);

async function fetchList(name, url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const text = await response.text();
  const lines = text.split('\n').length;
  if (!text.startsWith('[Adblock') || lines < MIN_SOURCE_LINES) {
    throw new Error(`${name}: 中身がおかしい (${lines} 行)`);
  }
  return text;
}

const easylist = await fetchList('easylist', SOURCES.easylist);
const easyprivacy = await fetchList('easyprivacy', SOURCES.easyprivacy);
const japan = await readFile(new URL('./japan.txt', import.meta.url), 'utf8');

const lists = {};
const files = {};
for (const [name, own, other] of [
  ['ads', [easylist, japan], [easyprivacy]],
  ['trackers', [easyprivacy], [easylist, japan]],
]) {
  const { rules, skipped } = convert(own, other);
  if (rules.length > RULE_LIMIT) throw new Error(`${name}: ${rules.length} 件で上限を超えた`);
  const body = `[\n${rules.map((r) => JSON.stringify(r)).join(',\n')}\n]\n`;
  files[`${name}.json`] = body;
  lists[name] = {
    path: `${name}.json`,
    sha256: createHash('sha256').update(body).digest('hex'),
    bytes: Buffer.byteLength(body),
    rules: rules.length,
  };
  console.log(name, lists[name], 'skipped', skipped);
}

await mkdir(outDir, { recursive: true });
const manifestUrl = new URL('manifest.json', outDir);
const previous = await readFile(manifestUrl, 'utf8').then(JSON.parse).catch(() => null);
if (previous && Object.keys(lists).every((n) => previous.lists[n]?.sha256 === lists[n].sha256)) {
  console.log('変更なし');
} else {
  for (const [name, body] of Object.entries(files)) await writeFile(new URL(name, outDir), body);
  // version は増える一方の整数。アプリは手元より大きいときだけ取得する。
  const version = Math.floor(Date.now() / 1000);
  const manifest = { schema: 1, version, generatedAt: new Date(version * 1000).toISOString(), lists };
  await writeFile(manifestUrl, `${JSON.stringify(manifest, null, 2)}\n`);
}
