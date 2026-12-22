// Only these vehicle signals and clock fields can cross the no-location boundary.
export const anonymousSignals = new Set([
  'minSingleTemp', 'minBatteryTemp', '1182', '100003', '1204', '1318', '1319', '1010', '1944', '1258',
  '1149', '1197', '47', '1177', '1178', 'bcmKeyPositionOn3', 'soc', 'totalMileage', 'speed', 'gearStatus',
  'batteryVoltage', 'batteryCurrent', 'chargeState', 'vehicleState', 'plugStatus', 'dcInputFastCharge', 'acInputSlowCharge', 'socPrecise',
  'legacy_speed_kmh', 'legacy_soc_percent', 'collectTime', 'collectTimeMs', 'sts', 'signalMap.sts',
]);
export const timestampField = /^(?:(?:signalMap\.|source\.|data\.)?(?:collectTime|collectTimeMs|sts)|legacy_ha_sample_time_seconds)$/;
