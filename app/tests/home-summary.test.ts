import assert from 'node:assert/strict';
import test from 'node:test';
import { homePlace, isToday, pressureBar } from '../src/features/vehicle/homeSummary.ts';
import { tireSummary } from '../src/data/tirePressure.ts';

test('header shows the lowest real pressure in bar and still warns for any wheel in kPa', () => {
  const range = { min: 210, max: 270 };
  const mixed = tireSummary([242, null, 251, 289], range);
  assert.equal(pressureBar(mixed.lowest), '2.42');
  assert.equal(mixed.alert, true);
  assert.equal(pressureBar(tireSummary([null, 0, 242, 248], range).lowest), '0.00');
  assert.equal(pressureBar(tireSummary([NaN, -1, null, Infinity], range).lowest), '—');
  assert.equal(pressureBar(230), '2.30');
});

test('map titles keep the local street or place and leave ellipsis to the card', () => {
  assert.equal(homePlace('北京市东城区东华门路'), '东华门路');
  assert.equal(homePlace('中国浙江省杭州市西湖区龙井路1号'), '龙井路1号');
  assert.equal(homePlace('上海市温馨小区南门'), '温馨小区南门');
  assert.equal(homePlace('  阳光花园小区东门停车位  '), '阳光花园小区东门停车位');
  assert.equal(homePlace('世纪公园'), '世纪公园');
  assert.equal(homePlace('   '), '车辆位置');
});

test('the home update time may omit the date only for the same local day', () => {
  const midnight = new Date(2026, 0, 1).getTime();
  assert.equal(isToday(midnight - 1, midnight), false);
  assert.equal(isToday(midnight, midnight + 120_000), true);
  assert.equal(isToday(undefined, midnight), false);
});
