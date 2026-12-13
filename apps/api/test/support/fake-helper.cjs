// Stand-in for /usr/lib/betazen-sip/helpers/bz-helper in agent tests: prints its argv and
// fails when a hostname starts with "fail-" (so the job failure path is exercised).
const { createHash } = require('node:crypto');
const args = process.argv.slice(2);
console.log(`helper ${args.join(' ')}`);
console.error('progress on stderr');
if (args.some((a) => a.startsWith('fail-'))) {
  console.error('ERROR: simulated failure');
  process.exit(3);
}
// asterisk-apply receives its files on stdin: report what arrived so tests can check the piping.
if (args[0] === 'asterisk-apply') {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => {
    const all = Buffer.concat(chunks);
    console.log(`stdin bytes=${all.length} sha256=${createHash('sha256').update(all).digest('hex')}`);
    process.exit(0);
  });
} else if (args[0] === 'asterisk-validate') {
  process.stdin.resume();
  process.stdin.on('end', () => process.exit(0));
} else if (args.some((a) => a.startsWith('slow-'))) {
  // "slow-" hostnames keep the helper running (busy and timeout tests).
  setTimeout(() => process.exit(0), 3000);
} else {
  process.stdout.write('last line without newline');
}
