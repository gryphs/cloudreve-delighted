"""Integration tests for a locally built image, with fresh, test-only volumes."""

import argparse
import os
import secrets
import subprocess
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


def sqlite(image, previous=None, *, upstream=False):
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
            print("Testing upgrade from", previous)
            source = start(previous)
            admin = Client(source).login("upgrade")
            admin.upload("cloudreve://my/before.txt")
            member = Client(source).login("subscriber")
            link = admin.share("cloudreve://my/before.txt", price=0 if upstream else 3)
            if not upstream:
                profile = admin.call("/admin/user/2")
                profile["credits"] = 10
                admin.call("/admin/user/2", {"user": profile}, "PUT")
                member.call("/share/" + link + "/purchase", {"price": 3})
            paid_file = "cloudreve://" + link + "@share/before.txt"
            assert member.download(paid_file) == b"hello"
            docker("stop", name)
            docker("rm", name)
            admin.base = start(image)
            admin.relogin()
            member.base = admin.base
            member.relogin()
            assert admin.download("cloudreve://my/before.txt") == b"hello"
            assert member.download(paid_file) == b"hello"
            if upstream:
                assert admin.call("/site/config/basic")["abuse_captcha"]
                assert admin.call("/session/logins")
                assert not admin.call("/admin/user/1").get("credits")
                print("Upstream upgrade preserved users, file contents and share access.")
                return
            member.call("/share/" + link + "/purchase", {"price": 3})
            assert admin.call("/admin/user/1")["credits"] == 3
            assert admin.call("/admin/user/2")["credits"] == 7
            print("Upgrade preserved the database, file, access rights and existing purchase.")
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


def mariadb(image, database):
    print("Testing a new MariaDB deployment.")
    name = "delighted-" + secrets.token_hex(6)
    db = name + "-db"
    password = secrets.token_hex(18)
    docker("network", "create", name)
    try:
        docker("run", "-d", "--name", db, "--network", name,
               "-e", "MARIADB_DATABASE=cloudreve", "-e", "MARIADB_USER=cloudreve",
               "-e", "MARIADB_PASSWORD=" + password, "-e", "MARIADB_RANDOM_ROOT_PASSWORD=1", database)
        for _ in range(90):
            ready = subprocess.run(["docker", "exec", db, "healthcheck.sh", "--connect", "--innodb_initialized"],
                                   capture_output=True, timeout=15)
            if not ready.returncode:
                break
            time.sleep(1)
        else:
            raise AssertionError("MariaDB was not ready in time")
        docker("run", "-d", "--name", name, "--network", name, "-p", "127.0.0.1::5212",
               "-e", "CR_CONF_Database.Type=mariadb", "-e", "CR_CONF_Database.Host=" + db,
               "-e", "CR_CONF_Database.Port=3306", "-e", "CR_CONF_Database.User=cloudreve",
               "-e", "CR_CONF_Database.Password=" + password, "-e", "CR_CONF_Database.Name=cloudreve", image)
        def address():
            host = docker("port", name, "5212/tcp", output=True).strip()
            base = "http://" + host + "/api/v4"
            wait(base, name)
            return base
        state = verify(address())
        count = docker("exec", db, "sh", "-ec",
                       'MYSQL_PWD="$MARIADB_PASSWORD" mariadb -N -u cloudreve cloudreve -e "SELECT COUNT(*) FROM users"',
                       output=True).strip()
        assert count == "3"
        docker("restart", name)
        state[0].base = state[1].base = address()
        verify_restart(*state)
    finally:
        docker("rm", "-fv", name, db, check=False)
        docker("network", "rm", name, check=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image")
    parser.add_argument("previous", nargs="?", help="Previous Delighted image for an in-place upgrade")
    parser.add_argument("--upstream", help="Cloudreve image for an in-place upgrade")
    parser.add_argument("--mariadb", help="MariaDB image for additional database coverage")
    args = parser.parse_args()
    sqlite(args.image)
    postgres(args.image)
    if args.mariadb:
        mariadb(args.image, args.mariadb)
    if args.previous:
        sqlite(args.image, args.previous)
    if args.upstream:
        sqlite(args.image, args.upstream, upstream=True)
