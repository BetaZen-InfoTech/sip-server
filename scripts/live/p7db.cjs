// Database helper for the Phase 7 live test. Reads the admin URI from the root-only env file; prints no secret.
// usage: node p7db.cjs <cmd> [args]
const fs = require('fs');
const { createRequire } = require('module');
const req = createRequire('/opt/betazen-sip/current/apps/api/package.json');
const { MongoClient } = req('mongodb');
const line = fs.readFileSync('/etc/betazen-sip/mongodb-admin.env', 'utf8').split('\n').find((l) => l.startsWith('MONGODB_ADMIN_URI='));
const uri = line.slice('MONGODB_ADMIN_URI='.length).trim().replace(/^['"]|['"]$/g, '');
const EPS = [
  { username: 'bztesta', extension: '1091' },
  { username: 'bztestb', extension: '1092' },
];

(async () => {
  const c = await MongoClient.connect(uri, { serverSelectionTimeoutMS: 8000 });
  const db = c.db();
  const [cmd, a1] = process.argv.slice(2);
  try {
    if (cmd === 'insert-eps') {
      for (const e of EPS) {
        const clash = await db.collection('sip_endpoints').findOne({ $or: [{ username: e.username }, { extension: e.extension }] });
        if (clash) throw new Error(`endpoint ${e.username}/${e.extension} already exists`);
      }
      const now = new Date();
      await db.collection('sip_endpoints').insertMany(EPS.map((e) => ({
        _id: `livetest-${e.username}`, username: e.username, extension: e.extension, display_name: 'Live test',
        codecs: ['alaw', 'ulaw'], max_contacts: 1, enabled: true, secret_id: 'livetest-none',
        outbound_trunk_id: null, outbound_did: null, allowed_prefixes: [], secret_rotated_at: null, created_at: now, updated_at: now,
      })));
      console.log('inserted');
    } else if (cmd === 'remove-eps') {
      const r = await db.collection('sip_endpoints').deleteMany({ _id: { $in: EPS.map((e) => `livetest-${e.username}`) } });
      console.log('removed', r.deletedCount);
    } else if (cmd === 'session') {
      // newest session since <ms epoch> involving the test endpoints
      const s = await db.collection('call_sessions').find({ created_at: { $gte: new Date(Number(a1)) } }).sort({ created_at: -1 }).limit(1).next();
      if (!s) { console.log('{}'); return; }
      console.log(JSON.stringify({
        id: s._id, state: s.state, direction: s.direction, end_reason: s.end_reason, cause: s.hangup_cause, text: s.hangup_text,
        bridge: s.bridge_id, legs: s.legs.map((l) => `${l.role}:${l.state}`).join(','), users: s.endpoint_usernames,
      }));
    } else if (cmd === 'cdr') {
      const n = await db.collection('cdr_records').countDocuments({ start: { $gte: new Date(Number(a1) - 5000) } });
      const linked = await db.collection('cdr_records').countDocuments({ start: { $gte: new Date(Number(a1) - 5000) }, session_id: { $ne: null } });
      console.log(JSON.stringify({ rows: n, linked }));
    } else if (cmd === 'setting') {
      const s = await db.collection('server_settings').findOne({ _id: a1 });
      console.log(JSON.stringify(s ? s.value : null));
    } else if (cmd === 'audit') {
      const n = await db.collection('audit_logs').countDocuments({ action: a1, occurred_at: { $gte: new Date(Number(process.argv[4])) } });
      console.log(n);
    } else if (cmd === 'cleanup') {
      const since = new Date(Number(a1));
      const ids = (await db.collection('call_sessions').find({ created_at: { $gte: since }, endpoint_usernames: { $in: EPS.map((e) => e.username) } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id);
      const a = await db.collection('call_events').deleteMany({ session_id: { $in: ids } });
      const b = await db.collection('call_sessions').deleteMany({ _id: { $in: ids } });
      const d = await db.collection('cdr_records').deleteMany({ start: { $gte: new Date(since.getTime() - 5000) }, $or: [{ src: { $in: ['1091', '1092', 'bztesta', 'bztestb'] } }, { dst: { $in: ['1091', '1092'] } }, { channel: /bztest/ }] });
      console.log(`cleanup sessions=${b.deletedCount} events=${a.deletedCount} cdr=${d.deletedCount}`);
    } else throw new Error('unknown command');
  } finally {
    await c.close();
  }
})().catch((e) => { console.error('db error:', e.message); process.exit(1); });
