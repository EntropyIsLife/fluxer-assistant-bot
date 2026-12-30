#!/usr/bin/env python3
"""Update self-hosted Fluxer and announce it in a channel through a webhook.

  fluxer_update.py --check   show what would happen, change nothing
  fluxer_update.py --test    post a test message to the webhook
  fluxer_update.py --test-email  send a test failure email
  fluxer_update.py --rehearse    full routine with a REAL restart, on the current version
  fluxer_update.py           update if a release is old enough (what the timer runs)
  fluxer_update.py --now     same, but take the newest release whatever its age
"""
import argparse
import datetime as dt
import fcntl
import json
import os
import re
import shutil
import smtplib
import ssl
import subprocess
import sys
import time
from email.message import EmailMessage
from urllib.parse import urlsplit

HERE = os.path.dirname(os.path.abspath(__file__))
IMAGE = "ghcr.io/fluxerapp/fluxer"
# Time for a message to reach connected clients before Fluxer goes down
DELIVERY_SECONDS = 15
VERSION_RE = re.compile(r"\d{4}\.\d+\.\d+")


class UpdateError(Exception):
    pass


def log(msg):
    print(msg, flush=True)


def read_env(path):
    values = {}
    if os.path.exists(path):
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, value = line.split("=", 1)
                    if value.strip():
                        values[key.strip()] = value.strip()
    return values


def load_config(path):
    cfg = {
        "WEBHOOK_URL": "",
        "ALERT_EMAIL_TO": "",
        "RESOLVE_IP": "127.0.0.1",
        "FLUXER_DIR": os.path.expanduser("~/fluxer"),
        "BACKUP_DIR": os.path.expanduser("~/fluxer-backups"),
        "BACKUP_KEEP": "3",
        "WARN_MINUTES": "5",
        "MIN_AGE_HOURS": "24",
        "HEALTH_TIMEOUT_MINUTES": "15",
    }
    cfg.update(read_env(path))
    return cfg


def post(url, text, resolve_ip="", attempts=5, timeout=60, retry_wait=10):
    """Post through curl. The URL is a secret, so it goes in on stdin, not in argv.

    Never repeats a message that may already have been posted: a busy server can
    save it and still answer too late.
    """
    parts = urlsplit(url)
    if parts.scheme != "https" or not parts.hostname:
        raise UpdateError("webhook URL must start with https://")
    body = json.dumps({"content": text, "allowed_mentions": {"parse": []}})
    lines = [
        "url = " + json.dumps(url),
        'header = "Content-Type: application/json"',
        "data-raw = " + json.dumps(body),
    ]
    if resolve_ip:
        # This VM cannot reach its own public IP (no NAT reflection).
        lines.append(f'resolve = "{parts.hostname}:{parts.port or 443}:{resolve_ip}"')
    code = "000"
    for i in range(attempts):
        r = subprocess.run(
            ["curl", "-sS", "--connect-timeout", "15", "-m", str(timeout), "-o", "/dev/null",
             "-w", "%{http_code} %{time_pretransfer}", "-K", "-"],
            input="\n".join(lines), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            universal_newlines=True,
        )
        code, _, connected = r.stdout.strip().partition(" ")
        code = code or "000"
        # Connected but no answer (or the proxy gave up waiting for one)
        sent = float((connected or "0").replace(",", ".")) > 0
        if code == "504" or (code == "000" and sent):
            log("webhook: no answer in time; it was probably posted, so not repeating it")
            return
        if code.startswith("2"):
            return
        if code.startswith("4") and code != "429":
            break
        if i + 1 < attempts:
            time.sleep(retry_wait)
    raise UpdateError(f"webhook post failed (HTTP {code})")


def send_email(cfg, subject, text):
    """Send through the SMTP account Fluxer itself uses (fluxer.env)."""
    if not cfg["ALERT_EMAIL_TO"]:
        raise UpdateError("ALERT_EMAIL_TO is not set in config.env")
    env = read_env(os.path.join(cfg["FLUXER_DIR"], "fluxer.env"))
    try:
        host = env["FLUXER_EMAIL_SMTP_HOST"]
        port = int(env.get("FLUXER_EMAIL_SMTP_PORT", "465"))
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = env["FLUXER_EMAIL_FROM_EMAIL"]
        msg["To"] = cfg["ALERT_EMAIL_TO"]
        msg.set_content(text)
        ctx = ssl.create_default_context()
        if port == 465:
            server = smtplib.SMTP_SSL(host, port, timeout=30, context=ctx)
        else:
            server = smtplib.SMTP(host, port, timeout=30)
        with server:
            if port != 465:
                server.starttls(context=ctx)
            server.login(env["FLUXER_EMAIL_SMTP_USERNAME"], env["FLUXER_EMAIL_SMTP_PASSWORD"])
            server.send_message(msg)
    except KeyError as e:
        raise UpdateError(f"{e} is missing from fluxer.env")
    except (OSError, ValueError) as e:
        raise UpdateError(f"email failed: {e}")


class Updater:
    def __init__(self, cfg):
        self.cfg = cfg
        self.dir = cfg["FLUXER_DIR"]
        self.compose_file = os.path.join(self.dir, "compose.yaml")

    def run(self, *cmd, timeout=1800, **kw):
        try:
            return subprocess.run(cmd, cwd=self.dir, check=True, timeout=timeout, **kw)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
            raise UpdateError(f"command failed: {' '.join(cmd)}: {e}")

    def fluxerd(self, *args, timeout=120):
        r = self.run("docker", "compose", "exec", "-T", "fluxer", "fluxerd", *args,
                     timeout=timeout, stdout=subprocess.PIPE, universal_newlines=True)
        return r.stdout

    def announce(self, text):
        log("announce: " + text)
        post(self.cfg["WEBHOOK_URL"], text, self.cfg["RESOLVE_IP"])

    def find_target(self, ignore_age):
        """Return (running, target or None, reason)."""
        info = json.loads(self.fluxerd("version", "--check", "--json"))
        if info.get("error"):
            raise UpdateError(f"release check failed: {info['error']}")
        running = info["running"]
        key = lambda v: tuple(int(p) for p in v.split("."))
        newer = [r for r in info["releases"]
                 if VERSION_RE.fullmatch(r["version"]) and key(r["version"]) > key(running)]
        if not newer:
            return running, None, "already on the newest release"
        now = dt.datetime.now(dt.timezone.utc)
        min_age = dt.timedelta(hours=0 if ignore_age else float(self.cfg["MIN_AGE_HOURS"]))
        ready = [r for r in newer if now - dt.datetime.strptime(
            r["date"][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=dt.timezone.utc) >= min_age]
        if not ready:
            return running, None, (f"{len(newer)} newer release(s), none at least "
                                   f"{self.cfg['MIN_AGE_HOURS']}h old yet")
        return running, max((r["version"] for r in ready), key=key), "update available"

    def backup(self):
        folder = self.cfg["BACKUP_DIR"]
        os.makedirs(folder, mode=0o700, exist_ok=True)
        if shutil.disk_usage(folder).free < 5 * 1024 ** 3:
            raise UpdateError("less than 5 GB of disk free")
        name = f"fluxer-auto-{dt.datetime.now():%Y%m%d-%H%M%S}.tar.zst"
        path = os.path.join(folder, name)
        fd = os.open(path + ".part", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(fd, "wb") as out:
                self.run("docker", "compose", "exec", "-T", "fluxer", "fluxerd", "backup",
                         "--skip", "uploads,search", "--out", "-", stdout=out)
            if os.path.getsize(path + ".part") == 0:
                raise UpdateError("backup came out empty")
        except UpdateError:
            os.unlink(path + ".part")
            raise
        os.rename(path + ".part", path)
        log(f"backup: {path}")
        # Only ever prunes files this script made.
        mine = sorted(f for f in os.listdir(folder)
                      if re.fullmatch(r"fluxer-auto-\d{8}-\d{6}\.tar\.zst", f))
        for old in mine[:-max(1, int(self.cfg["BACKUP_KEEP"]))]:
            os.unlink(os.path.join(folder, old))

    def compose_with_tag(self, target):
        with open(self.compose_file) as f:
            text = f.read()
        new, n = re.subn(r"(?m)^(\s*image:\s*" + re.escape(IMAGE) + r":)[\w.-]+",
                         lambda m: m.group(1) + target, text)
        if n != 1:
            raise UpdateError(f"expected one {IMAGE} image line in compose.yaml, found {n}")
        return new

    def write_compose(self, text):
        shutil.copy2(self.compose_file, self.compose_file + ".bak")
        tmp = self.compose_file + ".tmp"
        with open(tmp, "w") as f:
            f.write(text)
        shutil.copymode(self.compose_file, tmp)
        os.replace(tmp, self.compose_file)

    def wait_healthy(self, target):
        deadline = time.monotonic() + float(self.cfg["HEALTH_TIMEOUT_MINUTES"]) * 60
        while time.monotonic() < deadline:
            try:
                self.fluxerd("health", timeout=30)
                if json.loads(self.fluxerd("version", "--json", timeout=30))["running"] == target:
                    return
            except (UpdateError, ValueError, KeyError):
                pass
            time.sleep(5)
        raise UpdateError(f"Fluxer was not healthy on {target} in time")

    def update(self, running, target):
        rehearsal = running == target
        log(f"rehearsing on {running}" if rehearsal else f"updating {running} -> {target}")
        new_compose = self.compose_with_tag(target)
        # Pull first: it is the slow part and Fluxer stays up during it.
        self.run("docker", "pull", "-q", f"{IMAGE}:{target}", timeout=3600)

        warn = float(self.cfg["WARN_MINUTES"])
        if rehearsal:
            self.announce(f"🧪 **THIS IS A TEST: Fluxer will restart in {warn:g} minutes.** We're testing "
                          "automatic updates. Nothing is wrong, but the restart is real, so you'll be "
                          "disconnected for a few minutes.")
        else:
            self.announce(f"🔧 **Fluxer update in {warn:g} minutes.** The server will restart to go from "
                          f"`{running}` to `{target}`. Expect a few minutes of downtime.")
        time.sleep(warn * 60)
        try:
            # Announce before the backup: the backup itself stops Fluxer's services
            # for a few seconds, which disconnects everyone.
            self.announce("🧪 **TEST: restarting now.** I'll post here when it's done." if rehearsal else
                          "🔄 **Restarting now for the update.** I'll post here when it's done.")
            time.sleep(DELIVERY_SECONDS)
            start = time.monotonic()
            self.backup()
        except UpdateError:
            try:
                self.announce("🧪 **TEST stopped early.** Fluxer was not restarted." if rehearsal else
                              "⚠️ **Update postponed.** Something failed before the restart, "
                              "so Fluxer stays on the current version.")
            except UpdateError as e:
                log(str(e))
            raise

        if rehearsal:
            self.run("docker", "compose", "up", "-d", "--force-recreate")
        else:
            self.write_compose(new_compose)
            self.run("docker", "compose", "up", "-d")
        self.wait_healthy(target)
        minutes = max(1, round((time.monotonic() - start) / 60))
        self.announce(("✅ **TEST complete, all clear!** Fluxer is back up. " if rehearsal else
                       f"✅ **All clear!** Fluxer is back up on `{target}`. ") +
                      f"The restart took about {minutes} minute{'s' if minutes != 1 else ''}.")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    g = p.add_mutually_exclusive_group()
    g.add_argument("--check", action="store_true")
    g.add_argument("--test", action="store_true")
    g.add_argument("--test-email", action="store_true")
    g.add_argument("--rehearse", action="store_true")
    g.add_argument("--now", action="store_true")
    p.add_argument("--config", default=os.path.join(HERE, "config.env"))
    args = p.parse_args()
    cfg = load_config(args.config)
    up = Updater(cfg)

    lock = open(os.path.join(HERE, ".lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        log("another run is in progress")
        return 1
    try:
        if args.test_email:
            send_email(cfg, "Fluxer updater: test email",
                       "This is what a failure alert will look like. Nothing is wrong.")
            log("test email accepted by the mail server")
            return 0
        if not args.check and not cfg["WEBHOOK_URL"]:
            raise UpdateError(f"set WEBHOOK_URL in {args.config} first")
        if args.test:
            up.announce("👋 Test message from the Fluxer updater. Nothing is restarting.")
            return 0
        if args.rehearse:
            running = json.loads(up.fluxerd("version", "--json"))["running"]
            up.update(running, running)
            return 0
        running, target, reason = up.find_target(args.now)
        log(f"running {running}: {reason}" + (f" ({target})" if target else ""))
        if target and not args.check:
            up.update(running, target)
        return 0
    except (UpdateError, ValueError, KeyError, OSError) as e:
        log(f"ERROR: {e}")
        if cfg["ALERT_EMAIL_TO"] and not (args.check or args.test_email):
            try:
                send_email(cfg, "Fluxer updater failed",
                           f"The Fluxer updater stopped with this error:\n\n{e}\n\n"
                           "Fluxer may be down. On the VM, check:\n\n"
                           "  cd ~/fluxer && docker compose ps\n"
                           "  docker compose logs fluxer --tail=100\n"
                           "  journalctl --user -u fluxer-updater -n 100\n")
            except UpdateError as e2:
                log(f"alert also failed: {e2}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
