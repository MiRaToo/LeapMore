// Identify the exact web build and native sources. No timestamps or local paths.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const read = name => readFileSync(resolve(root, name));
const digest = data => createHash('sha256').update(data).digest('hex');
const commit = git('rev-parse', 'HEAD');
const { version, buildNumber } = JSON.parse(read('package.json'));
if (!/^\d+\.\d+\.\d+$/.test(version) || !Number.isSafeInteger(buildNumber) || buildNumber < 1) {
  throw Error('Expected a semantic version and a positive integer buildNumber');
}
if (git('status', '--porcelain', '--', '.', '../LICENSE', '../icons', '../docs/wechat-reward.png')) {
  throw Error('Commit build inputs before identifying a build');
}
if (git('rev-parse', '--is-shallow-repository') === 'true') throw Error('Fetch history and tags to check build numbers');
if (process.env.GITHUB_SHA && process.env.GITHUB_SHA !== commit) throw Error('Checkout differs from the requested commit');
const release = 'v' + version;
const buildTag = release + '-build' + buildNumber;
if (process.env.GITHUB_REF_TYPE === 'tag' && ![release, buildTag].includes(process.env.GITHUB_REF_NAME)) {
  throw Error('Expected ' + release + ' or ' + buildTag);
}
for (const tag of git('tag', '--list', 'v*').split('\n').filter(s => /^v\d+\.\d+\.\d+(?:-build\d+)?$/.test(s))) {
  if (git('rev-parse', tag + '^{commit}') === commit) continue;
  if (tag === buildTag) throw Error(tag + ' already identifies different source');
  if (!git('ls-tree', '--name-only', tag, '--', 'package.json')) continue;
  const prior = JSON.parse(git('show', tag + ':app/package.json'));
  if (prior.buildNumber >= buildNumber) throw Error('buildNumber must exceed ' + tag + ' (' + prior.buildNumber + ')');
}

const files = readdirSync(resolve(root, 'dist'), { recursive: true })
  .filter(p => statSync(resolve(root, 'dist', p)).isFile()).sort()
  .map(p => [p.replaceAll('\\', '/'), digest(read('dist/' + p))]);
if (!files.some(([name]) => name === 'index.html') || !files.some(([name]) => name === 'ha-callback.html')) {
  throw Error('Build both web entry points first');
}
const trees = ['src', 'scripts', 'native/ios', 'native/android', 'native/harmony', 'native/quick'];
const inputs = ['pnpm-lock.yaml', 'src/data/backend/protocol.ts', 'src/data/ha/archive.ts'];
console.log(JSON.stringify({
  version, buildNumber, commit,
  trees: Object.fromEntries(trees.map(path => [path, git('rev-parse', 'HEAD:app/' + path)])),
  sha256: Object.fromEntries(inputs.map(path => [path, digest(read(path))])),
  web: { files: files.length, sha256: digest(JSON.stringify(files)) },
}, null, 2));
