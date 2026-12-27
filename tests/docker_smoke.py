"""Integration tests for a locally built image, with fresh, test-only volumes."""

import os
import secrets
import subprocess
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen

from smoke import Client, verify, verify_restart


def docker(*args, output=False, check=True):
    return subprocess.run(
        ["docker", *args], check=check, text=True, capture_output=output, timeout=300
    ).stdout


def wait(base, container, *, legacy=False):
    for _ in range(120):
        try:
            Client(base).call("/site/ping")
            with urlopen(base.removesuffix("/api/v4") + "/", timeout=10) as page:
                assert b'<div id="root"' in page.read(), "Missing application bundle"
            break
        except OSError:
            time.sleep(0.5)
    else:
        raise AssertionError("Container did not become ready")
    logs = subprocess.run(["docker", "logs", container], text=True, capture_output=True, check=True)
    checks = ["panic:", "fatal error:"]
    if not legacy:
        checks.append("Static resource version mismatch")
    for problem in checks:
        assert problem not in logs.stdout + logs.stderr, problem


def sqlite(image, previous=None):
    name = "delighted-" + secrets.token_hex(6)
    volume = name + "-data"
    docker("volume", "create", volume)

    def start(tag):
        docker("run", "-d", "--name", name, "-p", "127.0.0.1::5212",
               "-v", volume + ":/cloudreve/data", tag)
        host = docker("port", name, "5212/tcp", output=True).strip()
        base = "http://" + host + "/api/v4"
        wait(base, name, legacy=tag == previous)
        return base

    try:
        if previous:
            print("Testing the upgrade from the original Delighted release.")
            source = start(previous)
            admin = Client(source).login("upgrade")
            admin.upload("cloudreve://my/before.txt")
            docker("stop", name)
            docker("rm", name)
            admin.base = start(image)
            admin.relogin()
            assert admin.info("cloudreve://my/before.txt")["size"] == 5
            print("Upgrade preserved the database and existing file.")
            return
        print("Testing a new SQLite deployment.")
        base = start(image)
        docker("exec", name, "sh", "-ec",
               'test -s /cloudreve/data/cloudreve.db && test -s /cloudreve/data/conf.ini && '
               'command -v ffmpeg && command -v vips && command -v aria2c')
        state = verify(base)
        docker("restart", name)
        # Randomly published ports can change on restart.
        host = docker("port", name, "5212/tcp", output=True).strip()
        base = "http://" + host + "/api/v4"
        wait(base, name)
        state[0].base = state[1].base = base
        verify_restart(*state)
    finally:
        docker("rm", "-f", name, check=False)
        docker("volume", "rm", volume, check=False)


def postgres(image):
    print("Testing the Compose deployment with PostgreSQL and Redis.")
    os.environ["CLOUDREVE_IMAGE"] = image
    project = "delighted-" + secrets.token_hex(6)
    directory = TemporaryDirectory()
    override = Path(directory.name) / "test.yml"
    override.write_text(f"""services:
  cloudreve:
    container_name: {project}-app
    ports: !override
      - "127.0.0.1::5212"
  postgresql:
    container_name: {project}-postgres
  redis:
    container_name: {project}-redis
""")
    compose = ["compose", "--project-name", project, "--file", "docker-compose.yml", "--file", str(override)]
    try:
        docker(*compose, "up", "-d")
        container = docker(*compose, "ps", "-aq", "cloudreve", output=True).strip()
        host = docker("port", container, "5212/tcp", output=True).strip()
        base = "http://" + host + "/api/v4"
        wait(base, container)
        state = verify(base)
        assert docker(*compose, "exec", "-T", "postgresql", "psql", "-U", "cloudreve",
                      "-Atc", "SELECT COUNT(*) FROM users", output=True).strip() == "3"
        assert docker(*compose, "exec", "-T", "redis", "redis-cli", "PING", output=True).strip() == "PONG"
        docker(*compose, "restart", "cloudreve")
        host = docker("port", container, "5212/tcp", output=True).strip()
        base = "http://" + host + "/api/v4"
        wait(base, container)
        state[0].base = state[1].base = base
        verify_restart(*state)
    finally:
        docker(*compose, "down", "-v", check=False)
        directory.cleanup()


if __name__ == "__main__":
    tag = sys.argv[1]
    sqlite(tag)
    postgres(tag)
    if len(sys.argv) > 2:
        sqlite(tag, sys.argv[2])
