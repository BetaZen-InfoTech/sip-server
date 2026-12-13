# Updates and rollback

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Check, apply and roll back signed releases.

## Prerequisites

- A pinned release key and a release location (console-only setup).

Publishing a release (your computer, not the panel): `scripts/build-release.sh`, `scripts/sign-release.sh`, `scripts/publish-release.sh`; the layout it writes is the one the Update Center and the helper read. See [DEPLOYMENT.md](../DEPLOYMENT.md) sections 1 to 3.

## Where it runs

Panel page: Update Center.

## Steps

1. Check for a release and read the notes.
2. Apply with drain; the health check decides success.
3. Roll back if needed.

## Expected result

The new version runs and health is green.

## Validation button

Update Center status and Diagnostics. See [DEPLOYMENT.md](../DEPLOYMENT.md).

## Common errors

| Error | What to do |
|---|---|
| BLOCKED: no release key | Pin the release key from the console (Where: VPS SSH (root)). |

## Rollback

Update Center rollback, or `sudo bash install.sh --rollback` (Where: VPS SSH (root)).

## Evidence to export

The update history.

## Notes from the release pipeline work

- The signed manifest may carry `bundleManifestSha256` (the SHA-256 of `release/MANIFEST`). It is optional so that 0.7.0 manifests stay valid; when present the helper checks it against the staged release before applying.
- Publishing an older version does not move the channel pointer back unless `publish-release.sh --allow-downgrade` is used, so "Check" never offers a downgrade by accident.
- Details and the first-install bootstrap: [DEPLOYMENT.md](../DEPLOYMENT.md) sections 3 and 10.
