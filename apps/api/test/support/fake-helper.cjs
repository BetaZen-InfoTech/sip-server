// Stand-in for /usr/lib/betazen-sip/helpers/bz-helper in agent tests: prints its argv and
// fails when a hostname starts with "fail-" (so the job failure path is exercised).
const args = process.argv.slice(2);
console.log(`helper ${args.join(' ')}`);
console.error('progress on stderr');
if (args.some((a) => a.startsWith('fail-'))) {
  console.error('ERROR: simulated failure');
  process.exit(3);
}
// "slow-" hostnames keep the helper running (busy and timeout tests).
if (args.some((a) => a.startsWith('slow-'))) setTimeout(() => process.exit(0), 3000);
else process.stdout.write('last line without newline');
