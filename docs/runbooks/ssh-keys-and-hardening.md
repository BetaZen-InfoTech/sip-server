# SSH keys and hardening

Status: IMPLEMENTED (documentation written). Steps that need a real server, provider or operator are checked only by the live checks in [TESTING.md](../TESTING.md).

## Purpose

Use key-only SSH and turn off password login safely. A timer restores the old settings unless you prove a new key login works.

## Prerequisites

- Your provider web console works (open it once now).
- An SSH key pair on your computer (`ssh-keygen -t ed25519`).

## Where it runs

Panel page: SSH & root. Some steps run on your computer.

## Steps

1. Keys tab: press **Refresh** (privileged), paste your public key (the .pub file, one line) and press **Add key**.
2. Hardening tab step 1: choose the user and key, press **Start verification**.
3. Where: your computer. Log in once with that key (the page shows the exact command). Press **I logged in: check now**. The server looks for the login in its own SSH log.
4. Step 2: tick that you know the provider console, type HARDEN SSH, confirm it is you. Password login is turned off; existing sessions stay open.
5. Where: your computer. Open a NEW terminal and log in with the key. Then press **Confirm** on the page before the countdown ends.

## Expected result

The page shows "SSH hardening is active". Password login is off; the key login works.

## Validation button

Try a password login from another computer: it must be refused.

## Common errors

| Error | What to do |
|---|---|
| "No login seen yet" | The log shows no key login for that user and key since you started. Log in again with that key and check again. |
| The rollback happened | You did not confirm in time or pressed roll back. The old settings are restored; nothing is lost. Start again. |
| The last key cannot be removed | While password login is off at least one key must remain. |

## Rollback

Roll back now (button, no extra confirmation) while pending; later use **Revert hardening** (typed phrase REVERT SSH HARDENING). The controller only writes its own file /etc/ssh/sshd_config.d/00-betazen-hardening.conf.

## Evidence to export

Audit entries ssh.* and the access log tab. Live use needs your SSH key and you at the keyboard: it stays BLOCKED until then.
