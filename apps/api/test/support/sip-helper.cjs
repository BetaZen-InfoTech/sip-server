// Stand-in for bz-helper in SIP tests: reports what asterisk-apply received on stdin (sizes and hashes only)
// and fails the firewall step when asked to open 198.51.100.99.
const { createHash } = require('node:crypto');
const args = process.argv.slice(2);
console.log(`helper ${args.join(' ')}`);
if (args[0] === 'asterisk-apply') {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    const all = Buffer.concat(chunks);
    const pj = Number(args[2]);
    const pjsip = all.subarray(0, pj);
    const dialplan = all.subarray(pj);
    console.log(`stdin bytes=${all.length}`);
    console.log(`pjsip sha256=${createHash('sha256').update(pjsip).digest('hex')} matches=${createHash('sha256').update(pjsip).digest('hex') === args[3]}`);
    console.log(`dialplan sha256=${createHash('sha256').update(dialplan).digest('hex')} matches=${createHash('sha256').update(dialplan).digest('hex') === args[5]}`);
    console.log(`plaintext-credentials-in-stdin=${/password = /.test(pjsip.toString())}`);
  });
} else if (args[0] === 'firewall-sip' && args.includes('198.51.100.99')) {
  console.error('ERROR: simulated firewall failure');
  process.exit(3);
}
