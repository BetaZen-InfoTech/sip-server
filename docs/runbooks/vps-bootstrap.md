# Fresh VPS bootstrap

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Install the controller on a new Ubuntu server and reach the browser setup.

## Prerequisites

- An Ubuntu 24.04 VPS with at least 2 CPU cores, 4 GiB memory and 10 GiB free disk.
- Your provider web console (a way in that does not need SSH).
- The release bundle and its checksum or signature from the release host.

## Where it runs

Your computer, then VPS SSH (root).

## Steps

1. Where: provider panel. Create the server, note the public IPv4 address, and open the provider firewall or security group for TCP 22, 80 and 443. SIP ports are opened later by the controller.
2. Where: your computer. Connect with SSH. With a published release, download `bootstrap.sh`, check its SHA-256 against the value printed when you published, and run `sudo bash bootstrap.sh --base <your https address> --version <v> --key-sha256 <key fingerprint>`; it verifies the signed manifest and the archive, then runs the installer ([INSTALLATION.md](../INSTALLATION.md) section 2a; the address is yours to host, the signing key is yours). Without a published release, copy the bundle and check its SHA-256 by hand.
3. Where: VPS SSH (root). Run the installer as described in [INSTALLATION.md](../INSTALLATION.md). It prints the panel address and the one-time enrollment code.
4. Where: your computer. Open the address in a browser and complete the enrollment (see [owner enrollment](owner-enrollment.md)).

## Expected result

The installer prints "BZ-INSTALL-RESULT ok" and the panel opens.

## Validation button

In the panel open Setup Center and press Check all: step 1 (Server readiness) shows its evidence.

## Common errors

| Error | What to do |
|---|---|
| The installer stops at a stage | Fix the cause shown, then run the same command again. The installer is idempotent and resumes. |
| The panel is not reachable | Check the provider firewall for TCP 80 and 443, then see [Troubleshooting](../TROUBLESHOOTING.md). |

## Rollback

Running the installer again never overwrites existing data. To remove the controller see [uninstall](uninstall.md).

## Evidence to export

The installer log in /var/log/betazen-sip and the readiness report.
