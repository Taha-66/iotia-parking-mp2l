import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDetection, plateKey, commandIsFresh } from '../lib/protocol.mjs';
import { PLATE_TYPES, buildPlateKey, parsePlateKey } from '../lib/plates.mjs';
const now = Date.parse('2026-11-10T12:00:00Z');
const event = { device_id: 'pc-01', event_id: '6b38e005-72ec-48d6-a0e8-a3ebd532c712',
  plaque: '133:9789', confiance: .91, heure: new Date(now).toISOString(), source: 'replay' };
test('reader category prefix maps civilian and all special Tunisian plate keys safely', () => {
  assert.equal(plateKey('تونس|133:9789'), '133:9789');
  assert.equal(plateKey('RS|305653'), 'RS|305653');
  assert.equal(plateKey('SOUS_DOUANE|25:31-21580:76'), 'SOUS_DOUANE|25:31-21580:76');
  assert.equal(plateKey('CUSTOMS_FLEET|76-1280'), 'CUSTOMS_FLEET|76-1280');
  assert.equal(plateKey('MINISTERIAL|20-13048'), 'MINISTERIAL|20-13048');
  assert.equal(plateKey('CD|46:02'), 'CD|46:02');
  assert.equal(plateKey('TRIAL|125:2026'), 'TRIAL|125:2026');
  assert.equal(plateKey('UNKNOWN|133:9789'), null);
  assert.equal(plateKey('SOUS_DOUANE|bad'), null);
  assert.equal(plateKey('133:9789<script>'), null);
});
test('valid replay keeps provenance and ignores device-supplied authorization', () => {
  const value = parseDetection({ ...event, autorisee: true }, now);
  assert.equal(value.source, 'replay'); assert.equal(value.plate_key, '133:9789');
  assert.equal('authorized' in value, false);
});
test('reject unknown devices, missing source, stale events and invalid confidence', () => {
  for (const patch of [{ device_id: 'pc-02' }, { source: undefined }, { heure: new Date(now - 400_000).toISOString() }, { confiance: 1.5 }, { confiance: NaN }, { event_id: 'fake' }])
    assert.throws(() => parseDetection({ ...event, ...patch }, now));
});
test('unreadable plate is preserved without inventing an identity', () => {
  assert.equal(parseDetection({ ...event, plaque: null }, now).plate_key, null);
});
test('commands require target, UUID, action and bounded lifetime', () => {
  const command = { id: event.event_id, command: 'OPEN_BARRIER', device_id: 'pc-01', expires_at: new Date(now + 90_000).toISOString() };
  assert.equal(commandIsFresh(command, now), true);
  for (const patch of [{ device_id: 'other' }, { command: 'EXECUTE' }, { expires_at: new Date(now - 1).toISOString() }, { expires_at: new Date(now + 600_000).toISOString() }])
    assert.equal(commandIsFresh({ ...command, ...patch }, now), false);
});
test('all 22 Tunisian plate types build and parse round-trip', () => {
  assert.equal(PLATE_TYPES.length, 22);
  const sousDouane = buildPlateKey('SOUS_DOUANE', { year: '25', office: '31', serial: '21580' });
  assert.equal(sousDouane.key, 'SOUS_DOUANE|25:31-21580:76');
  assert.equal(parsePlateKey(sousDouane.key).fields.office, '31');
  const trial = buildPlateKey('TRIAL', { number: '125', year: '2026' });
  assert.equal(trial.key, 'TRIAL|125:2026');
  const invalid = buildPlateKey('SOUS_DOUANE', { year: '2', office: '31', serial: '21580' });
  assert.ok(invalid.error);
});
