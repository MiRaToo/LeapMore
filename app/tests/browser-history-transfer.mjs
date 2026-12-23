// Uses a disposable Chromium profile and the IndexedDB implementation in the app.
import assert from 'node:assert/strict';
import { browser } from './cdp.mjs';

const app = new URL(process.env.LEAPMORE_DEMO_ORIGIN);
assert.equal(app.hostname, '127.0.0.1');
assert.equal(new URL(process.env.LEAPMORE_CDP_ORIGIN).hostname, '127.0.0.1');
const tab = await browser('about:blank', 375, 812);
const clear = () => tab.send('Storage.clearDataForOrigin', {origin:app.origin,storageTypes:'all'});
try {
  await clear();
  await tab.send('Network.enable');
  await tab.send('Network.setBlockedURLs', {urls:['https://*','http://*.leapmotor.com/*','http://*.leapmotor.cn/*']});
  await tab.navigate(app.origin + '/#/login');
  const result = await tab.run(`(async () => {
    const {mergeLocalHistory,copyKey} = await import('/src/data/historyTransfer.ts');
    const {updateDatasets,saveDataset,readDataset} = await import('/src/data/localDatabase.ts');
    const {copyHistory} = await import('/src/data/historyCopy.ts');
    const check = (ok, label) => { if (!ok) throw new Error(label); return label; };
    const rejects = fn => Promise.resolve().then(fn).then(()=>false,()=>true);
    const origin = {vin:'TEST0000000000001',scope:'phone',location:true};
    const destination = {...origin,scope:'paired',location:false};
    const isolated = {...destination,vin:'TEST0000000000002'};
    const signal = new AbortController().signal;
    const point = {lat:30,lon:120,at:900,coordinate:'wgs84'};
    const data = copyHistory({trips:[{id:'private',source:'ha',startedAt:900,endedAt:2300,route:[point],speeds:[],distanceKm:8}],
      charges:[{id:'private',source:'ha',startedAt:4000,endedAt:5000,position:point,powers:[],kwh:4}]}, true,
      {get:()=>10.5,rate:{get:()=>1.5}});
    const merge = (target=destination, abort=signal) => mergeLocalHistory(target,{...data,vin:origin.vin},abort);
    const tests = [];
    tests.push(check(await rejects(()=>merge(isolated)) && !await readDataset(copyKey(isolated)),'another VIN cannot receive the copy'));
    tests.push(check(await rejects(()=>merge({...destination,scope:''})),'no account scope'));
    const aborted = new AbortController();
    aborted.abort();
    tests.push(check(await rejects(()=>merge(destination,aborted.signal)) && !await readDataset(copyKey(destination)),
      'cancelled operation creates no copy'));
    await Promise.all([merge(), merge()]);
    const saved = await readDataset(copyKey(destination));
    tests.push(check(saved.trips.length===1 && saved.charges.length===1, 'concurrent merges are idempotent'));
    tests.push(check(saved.trips[0].route.length===0 && !saved.charges[0].position && saved.trips[0].id!=='private',
      'receiving with no location grant discards coordinates and source ids'));
    tests.push(check((await readDataset('charge-fees:paired'))[0].amount===10.5 && (await readDataset('charge-rates:paired'))[0].amount===1.5,
      'manual charge fees and unit prices commit together'));
    const full = {...origin,scope:'full'};
    await merge(full);
    tests.push(check((await readDataset(copyKey(full))).trips[0].route.length===1, 'authorized copy retains a deliberately included route'));
    await saveDataset('source','intact');
    await saveDataset('prior',77);
    const failed = await rejects(()=>updateDatasets(['prior','later'],()=>[42,()=>{}],signal));
    tests.push(check(failed && (await readDataset('source'))==='intact' && (await readDataset('prior'))===77 &&
      await readDataset('later')===undefined,'write failure rolls back every record, keeping the source intact'));
    return tests;
  })()`);
  assert.equal(result.length, 8);
  for (const label of result) console.log('PASS', label);
  assert.deepEqual(tab.errors, []);
} finally {
  await tab.navigate('about:blank').catch(()=>{});
  await clear().catch(()=>{});
  await tab.close();
}
