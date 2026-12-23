// Run the actual 0.2.0 update check against the public mirror with GitHub unavailable.
// Only replace its network adapter. Use the original commit even if a tag is moved.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const released = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const listing = JSON.parse(readFileSync(process.argv[3], 'utf8'));
const source = execFileSync('git', ['show', 'c950ee268d8f2fcbb73fb353be84dc1629a13d8b:app/src/data/releases.ts'], { encoding: 'utf8' });
const endpoint = 'https://api.gitcode.com/api/v5/repos/MiraRato/LeapMore/releases?direction=desc&per_page=30';
const stub = `const request = globalThis.request; class NetworkError extends Error {}`;
const legacy = source.replace("import { NetworkError, request } from '../platform/network.ts';", stub);
assert.notEqual(legacy, source);
const js = stripTypeScriptTypes(legacy);
let available = false;
globalThis.request = async url => {
  if (url === endpoint) return listing;
  if (url === 'https://api.github.com/repos/MiRaToo/LeapMore/releases?per_page=30' && available) return [released];
  throw new Error('HTTP 403');
};
const api = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
const repos = { github: api.githubRepository, gitcode: api.gitcodeRepository };
for (available of [false, true]) {
  for (const [platform, suffix] of Object.entries({ android: '.apk', ios: '.ipa', openharmony: '.hap' })) {
    const result = await api.checkUpdates('github', repos, platform);
    console.log(available ? 'GitHub available' : 'GitHub 403', platform, result?.source, result?.tag);
    assert.equal(result?.tag, released.tag_name);
    assert.ok(api.compareVersions(result.tag, '0.2.0') > 0);
    assert.equal(result.prerelease, false);
    assert.equal(result.source, available ? 'github' : 'gitcode');
    assert.ok(result.downloadUrl?.endsWith(suffix));
    assert.equal(result.mirrorTag, released.tag_name);
  }
}
