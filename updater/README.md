# Fluxer updater

Updates a self-hosted, single-container Fluxer (Docker Compose) every night and announces the restart in a channel. It runs on the Fluxer host as a systemd timer and posts through a channel webhook. It is separate from the bot because the bot is offline whenever Fluxer is.

## What it does

1. Looks for a release newer than the running one and at least `MIN_AGE_HOURS` old. If there is none, it stops and posts nothing.
2. Pulls the image while Fluxer is still up.
3. Posts a warning and waits `WARN_MINUTES`.
4. Posts "restarting now" and waits 15 seconds for it to reach everyone.
5. Takes a backup without uploads or search, which briefly stops Fluxer's services.
6. Changes the image tag in `compose.yaml` and restarts.
7. Posts the all-clear once Fluxer is healthy on the new version.

If something fails, it sends an email using the SMTP settings in `fluxer.env`. It never rolls back by itself, because undoing a database upgrade can lose messages.

## Install

Needs Docker Compose, Python 3.8+, curl, and Fluxer in `~/fluxer`. To keep it running while you are logged out, run `loginctl enable-linger` once.

```bash
./updater/install.sh
nano ~/fluxer-updater/config.env    # set WEBHOOK_URL
python3 ~/fluxer-updater/fluxer_update.py --test
systemctl --user enable --now fluxer-updater.timer
```

After changing the script here, run `install.sh` again. It keeps your `config.env`.

## Commands

| Option | Effect |
|---|---|
| `--check` | Show what would happen, change nothing |
| `--test` | Post a test message |
| `--test-email` | Send a test failure email |
| `--rehearse` | Full routine with a **real restart**, on the current version |
| `--now` | Update to the newest release without the age wait |

Start the last two with `systemd-run`, so a dropped SSH session doesn't interrupt them:

```bash
systemd-run --user --collect --unit=fluxer-manual python3 ~/fluxer-updater/fluxer_update.py --rehearse
journalctl --user -u fluxer-manual -f
```

## Secrets

`~/fluxer-updater/config.env` holds the webhook URL and must never be committed. Backups in `~/fluxer-backups` contain every Fluxer password and key, unencrypted.
