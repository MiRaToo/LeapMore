// Exercise upgrade, automatic same-VIN history and source removal in a disposable browser.
import assert from 'node:assert/strict';
import { browser } from './cdp.mjs';
import { openPhoneRecords, shows, until } from './backend-integration.mjs';

const app = new URL(process.env.LEAPMORE_DEMO_ORIGIN);
assert.equal(app.hostname, '127.0.0.1');
assert.equal(new URL(process.env.LEAPMORE_CDP_ORIGIN).hostname, '127.0.0.1');
const tab = await browser('about:blank', 375, 812);
const clear = () => tab.send('Storage.clearDataForOrigin', {origin:app.origin,storageTypes:'all'});
const vin = 'TEST0000000000001';
try {
  await clear();
  await tab.send('Network.enable');
  await tab.send('Network.setBlockedURLs', {urls:['https://*','http://*.leapmotor.com/*','http://*.leapmotor.cn/*']});
  await tab.navigate(app.origin + '/#/login');
  const result = await tab.run(`(async () => {
    const {loadVehicleHistory} = await import('/src/data/vinHistory.ts');
    const {readVehicleArchive, storeVehicleRows} = await import('/src/data/vehicleHistory.ts');
    const {saveDataset,readDataset,deleteDataset} = await import('/src/data/localDatabase.ts');
    const check = (ok, label) => { if (!ok) throw new Error(label); return label; };
    const rejects = fn => Promise.resolve().then(fn).then(()=>false,()=>true);
    const vin = '${vin}', other = 'TEST0000000000002';
    const settings = {capacityKwh:60,acEfficiency:90,dcEfficiency:90};
    const signal = new AbortController().signal;
    const load = (owner,location=true) => loadVehicleHistory(vin,{owner},location,settings,signal);
    const end = Date.now()-60000;
    const point = {lat:30,lon:120,at:end-500,coordinate:'wgs84'};
    const source = 'ha-saved-records:'+JSON.stringify(['old','https://old.invalid',vin]);
    const account = 'old-account';
    await saveDataset('vin-history-sources:'+vin,[{owner:account,ledger:source}]);
    await saveDataset(source, {trips:[{id:'ha-trip-old',source:'ha',startedAt:end-3600000,endedAt:end-2400000,route:[],speeds:[],distanceKm:8}],
      charges:[{id:'ha-charge-old',source:'ha',startedAt:end-1800000,endedAt:end,position:point,powers:[],type:'ac',kwh:4,gridKwh:5,partial:false}]});
    await saveDataset('charge-fees:'+account,[{ids:['ha-charge-old'],amount:23.45}]);
    await saveDataset('charge-rates:'+account,[{ids:['ha-charge-old'],amount:0}]);
    const tests=[];
    const aborted = new AbortController();
    aborted.abort();
    tests.push(check(await rejects(()=>loadVehicleHistory(vin,{owner:'new'},true,settings,aborted.signal)) &&
      !!await readDataset(source),'cancelled upgrade retains the source'));
    const rows = await load('new');
    tests.push(check(rows.charges.length===1 && !!rows.charges[0].position && rows.trips.length===1,'automatic import after switch'));
    tests.push(check(await rejects(()=>storeVehicleRows(other,rows,true,signal,rows)) &&
      (await readVehicleArchive(other,true,signal)).charges.length===0,'another VIN remains isolated'));
    const limited = await load('limited',false);
    tests.push(check(!limited.charges[0].position && !limited.tracks.size,'current location restriction'));
    await Promise.all([load('new'),load('another')]);
    tests.push(check(!!await readDataset(source),'repeated reads preserve old source'));
    await deleteDataset(source);
    await deleteDataset('charge-fees:'+account);
    await deleteDataset('charge-rates:'+account);
    const saved = await load('independent');
    tests.push(check(saved.charges.length===1 && saved.trips.length===1 && saved.charges[0].position.lat===30 &&
      saved.fees.get(saved.charges[0].id)===23.45 && saved.rates.get(saved.charges[0].id)===0,
      'VIN archive survives loss of the account cache with prices and location intact'));
    return tests;
  })()`);
  for (const label of result) console.log('PASS',label);
  await openPhoneRecords(tab, app.origin, vin);
  await tab.run('location.hash="/data-management?open=transfer"');
  await shows(tab,'导出本机记录 CSV');
  assert.equal(await tab.run('!!document.querySelector("dialog[open], [aria-label=合并本机历史]")'),false);
  await tab.run('location.hash="/records?tab=charges"');
  await shows(tab,'23.45');
  await until(tab,'document.querySelectorAll(".trip-row").length===1','single charge');
  console.log('PASS upgraded UI shows the charge once with no manual merge flow');
  assert.deepEqual(tab.errors, []);
} finally {
  await tab.navigate('about:blank').catch(()=>{});
  await clear().catch(()=>{});
  await tab.close();
}
