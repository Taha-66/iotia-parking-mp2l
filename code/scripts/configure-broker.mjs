// Enter credentials from EMQX Authentication, not a Management API key.
import mqtt from 'mqtt';
import { text, secret, saveEnv } from './local-input.mjs';
const host = 'j94cd216.ala.eu-central-1.emqxsl.com';
console.log(`MQTT broker: ${host}:8883 (TLS)`);
console.log('Create backend and device-pc01 users in EMQX Access Control > Authentication first.');
const backendUser = (await text('Backend MQTT username [backend]: ')) || 'backend';
const backendPassword = await secret('Backend MQTT password (hidden): ');
const deviceUser = (await text('Device MQTT username [device-pc01]: ')) || 'device-pc01';
const devicePassword = await secret('Device MQTT password (hidden): ');
if (!backendPassword || !devicePassword) throw Error('Both MQTT passwords are required. No settings changed.');
saveEnv('.env.worker', { MQTT_HOST: host, MQTT_PORT: '8883', MQTT_USERNAME: backendUser,
  MQTT_PASSWORD: backendPassword, MQTT_DEVICE_USERNAME: deviceUser, MQTT_DEVICE_PASSWORD: devicePassword });
console.log('Saved credentials to ignored .env.worker. Passwords were not printed.');
const clients = [];
try {
  for (const [username, password] of [[backendUser, backendPassword], [deviceUser, devicePassword]]) {
    clients.push(await mqtt.connectAsync(`mqtts://${host}:8883`, { username, password,
      clientId: `iotia-setup-${crypto.randomUUID()}`, reconnectPeriod: 0, connectTimeout: 15_000, rejectUnauthorized: true }));
  }
  const [backend, device] = clients;
  for (const [publisher, subscriber, topic] of [[device, backend, 'iotia/pc-01/status'], [backend, device, 'iotia/pc-01/commands']]) {
    const grants = await subscriber.subscribeAsync(topic, { qos: 1 });
    if (grants.some(grant => grant.qos === 128)) throw Error('Topic subscription rejected.');
    const check_id = crypto.randomUUID();
    const received = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { subscriber.off('message', listener); reject(Error('Routing check timed out.')); }, 8000);
      function listener(actualTopic, body) {
        try {
          if (actualTopic === topic && JSON.parse(body.toString()).check_id === check_id) {
            clearTimeout(timeout); subscriber.off('message', listener); resolve();
          }
        } catch {}
      }
      subscriber.on('message', listener);
    });
    // This diagnostic has no action field and cannot open a barrier.
    await Promise.all([received, publisher.publishAsync(topic, JSON.stringify({ kind: 'connection_test', check_id, source: 'simulation' }), { qos: 1, retain: false })]);
  }
  console.log('Both MQTT accounts connected over TLS. Device-to-backend and backend-to-device routing passed.');
} catch {
  process.exitCode = 1;
  console.error('Credentials were saved, but connection/routing failed. Check both EMQX passwords and topic permissions.');
} finally {
  await Promise.all(clients.map(client => client.endAsync(true)));
}
