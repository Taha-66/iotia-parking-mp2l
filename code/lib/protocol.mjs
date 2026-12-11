import { normalizePlateKey } from './plates.mjs';

// Validate broker input before storing it or using it for access decisions.
export const DEVICE = 'pc-01';
export const BASE = 'iotia/pc-01';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function plateKey(value) {
  return normalizePlateKey(value);
}
export function parseDetection(input, now = Date.now()) {
  const data = typeof input === 'string' ? JSON.parse(input) : input;
  if (!data || data.device_id !== DEVICE || !uuid.test(data.event_id || '')) throw Error('Invalid device or event ID');
  const time = Date.parse(data.heure);
  if (!Number.isFinite(time) || Math.abs(now - time) > 300_000) throw Error('Stale or invalid event time');
  if (!['inference', 'replay', 'simulation'].includes(data.source)) throw Error('Event source must be explicit');
  if (typeof data.confiance !== 'number' || !Number.isFinite(data.confiance) || data.confiance < 0 || data.confiance > 1) throw Error('Invalid confidence');
  const plate = plateKey(data.plaque);
  if (data.plaque != null && !plate) throw Error('Invalid civilian plate format');
  return { event_id: data.event_id, device_id: DEVICE, plate_key: plate, confidence: data.confiance,
    occurred_at: new Date(time).toISOString(), source: data.source };
}
export function commandIsFresh(command, now = Date.now()) {
  return command?.command === 'OPEN_BARRIER' && command.device_id === DEVICE &&
    uuid.test(command.id || '') && Number.isFinite(Date.parse(command.expires_at)) &&
    Date.parse(command.expires_at) > now && Date.parse(command.expires_at) - now <= 120_000;
}
