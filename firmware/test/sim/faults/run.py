#!/usr/bin/env python3
"""The whole firmware in the simulator, with a network and a server that fail.

    python3 run.py prepare DIR          keys and a cloud_config.public.h for the build
    python3 run.py run DIR QEMU FLASH [NAME ...]

README.md in the folder above says how to build FLASH. Each test has a board,
a server and a network of its own (Linux, root: `unshare --net`), and leaves
the board's lines in DIR/NAME.log.
"""

import fcntl
import os
import random
import socket
import struct
import subprocess
import sys
import tempfile
import time

from board import Board
from server import HTTPS_PORT, MQTT_PORT, TOPIC, Server

SESSION = "11111111-2222-3333-4444-555555555555"
OFF = {"000000"}


class World:
    """One board, set up in an account, with its server."""

    def __init__(self, folder, qemu, flash):
        self.server = Server(folder)
        self.board = Board(qemu, flash, tempfile.mkdtemp(prefix="board-"))
        self.board.power_on()
        self.done = False

    def set_up(self):
        self.board.wait("Setup: |SIM hotspot|setup", 60)
        time.sleep(3)
        self.board.setup("setup_provision", schema_version=1, claim_token="simulated-claim-token",
                         onboarding_session_id=SESSION, wifi_ssid="SimHome", wifi_password="simulated")
        self.arrives(lambda body: True, 240)

    def fault(self, **faults):
        print(f"    {faults}", flush=True)
        self.server.faults.update(faults)

    def today(self, snapshot):
        body = snapshot[2]
        days = body.get("p_board_days", body.get("board_days"))
        return days[0][body.get("p_today_row", body.get("today_row"))]

    def arrives(self, want, seconds, since=0):
        end = time.time() + seconds
        while time.time() < end:
            for snapshot in self.server.snapshots[since:]:
                if want(snapshot):
                    return snapshot
            time.sleep(0.2)
        raise AssertionError(f"the board's state did not reach the server within {seconds} s")

    def press(self):
        """A press the board has shown; it may not have reached the server."""
        mark = len(self.board.log)
        states = [line for _, line in self.board.log if line.startswith("State -> ")]
        self.board.press()
        if states[-1] == "State -> Reward":  # this one only ended the picture
            self.board.wait("State -> Tracking", 40, mark)
            self.board.press()
        self.done = not self.done
        self.board.wait(f"Local toggle for .* -> {'done' if self.done else 'not_done'}", 40, mark)

    def press_arrives(self, seconds=60):
        since = len(self.server.snapshots)
        self.press()
        return self.arrives(lambda s: self.today(s) is self.done, seconds, since)


def longest_silence(world, since):
    """How long the network task made no call, in seconds."""
    times = [since] + [t for t, _, _ in world.server.calls if t >= since] + [time.time()]
    return max(b - a for a, b in zip(times, times[1:]))


def answers(world, *faults):
    for fault in faults:
        world.fault(http=fault)
        since = len(world.server.snapshots)
        world.press()
        time.sleep(20)
        assert len(world.board.lit()) == 168, "the lights stand still"
        world.fault(http="ok")
        begin = time.time()
        world.arrives(lambda s: world.today(s) is world.done, 150, since)
        print(f"      state arrived {time.time() - begin:.0f} s after the server was well", flush=True)


def test_good_day(world):
    world.set_up()
    world.press_arrives()
    world.press_arrives()


def test_half_answers(world):
    world.set_up()
    answers(world, "half", "halfheader", "chunkhalf")


def test_dripping_answer(world):
    world.set_up()
    answers(world, "slow", "silent")


def test_wrong_answers(world):
    world.set_up()
    answers(world, 500, 503, 401, "garbage", "empty")
    world.fault(http="page")
    time.sleep(30)
    world.fault(http="ok")
    world.press_arrives(150)


def test_secure_connection(world):
    world.set_up()
    for name in ("stranger", "silent"):
        world.fault(tls=name, http="empty")  # empty: the kept connection ends too
        since = len(world.server.snapshots)
        world.press()
        time.sleep(30)
        world.fault(tls="server", http="ok")
        world.arrives(lambda s: world.today(s) is world.done, 200, since)


def test_names(world):
    world.set_up()
    for fault in ("silent", "error"):
        world.fault(dns=fault, http="empty")
        since = len(world.server.snapshots)
        world.press()
        time.sleep(45)
        world.fault(dns="ok", http="ok")
        world.arrives(lambda s: world.today(s) is world.done, 200, since)


def test_silent_wifi(world):
    world.set_up()
    since, mark = len(world.server.snapshots), len(world.board.log)
    world.board.send({"bench": "silent"})
    world.press()
    world.board.wait("joined but nothing answers", 200, mark)
    world.arrives(lambda s: world.today(s) is world.done, 60, since)


def test_dead_internet(world):
    """Joined, no internet for long: the board counts, and joins again rarely."""
    world.set_up()
    mark = len(world.board.log)
    world.fault(dns="silent", http="empty")
    end = time.time() + 240
    while time.time() < end:
        world.press()
        time.sleep(10)
    again = sum("joined but nothing answers" in line for _, line in world.board.log[mark:])
    print(f"      joined again {again} times in 240 s (shortened times)", flush=True)
    assert 1 <= again <= 3
    since = len(world.server.snapshots)
    world.fault(dns="ok", http="ok")
    world.arrives(lambda s: world.today(s) is world.done, 150, since)


def arrives_live(world):
    """The board closes the live connection for a call now and then, and sends that one's state with it."""
    assert "mqtt" in (world.press_arrives()[1] for _ in range(6)), "nothing came over the live connection"


def test_live_connection(world):
    world.server.faults["mqtt"] = "ok"
    world.set_up()
    world.board.wait("MQTT connected", 60)
    arrives_live(world)
    for fault in ("silent", "badlogin"):
        world.fault(mqtt=fault)
        before = len(world.server.snapshots)
        world.press()
        if fault == "badlogin":
            world.server.mqtt_client.shutdown(socket.SHUT_RDWR)
        world.arrives(lambda s: world.today(s) is world.done, 150, before)
        since = len(world.board.log)
        world.fault(mqtt="ok")
        world.board.wait("MQTT connected", 400, since)
        arrives_live(world)


def hang(world, what):
    world.set_up()
    world.press_arrives()
    mark = len(world.board.log)
    world.board.send({"bench": "hang", "ms": what})
    world.board.wait("Restarting: ", 320, mark)
    time.sleep(2)
    world.board.reset()
    since = len(world.server.snapshots)
    world.arrives(lambda s: world.today(s) is world.done, 200, since)


def test_loop_hangs(world):
    hang(world, 1)


def test_network_task_hangs(world):
    hang(world, 2)


def test_both_hang(world):
    hang(world, 3)


def test_wrong_time_once(world):
    """A time server that is 200 days off, then another that is right."""
    world.set_up()
    days = world.press_arrives()[2]
    world.fault(ntp=200 * 86400)
    # From the reset on: a board that kept its time reports before the wrong answer comes.
    asked, since = world.server.ntp, len(world.server.snapshots)
    world.board.send({"bench": "drop"})
    time.sleep(1)
    world.board.reset()
    while world.server.ntp == asked:
        time.sleep(0.05)
    world.fault(ntp="ok")
    world.arrives(lambda s: s[2].get("p_current_week_start") == days.get("p_current_week_start")
                  and world.today(s) is world.done, 200, since)


def test_power_cuts(world, cuts=25):
    """The plug is pulled within a moment of a press, again and again."""
    world.set_up()
    chance, shown_presses = random.Random(7), 0
    for _ in range(cuts):
        before, mark = world.done, len(world.board.log)
        world.board.press()
        end = time.time() + chance.choice([1, 2, 3, 40])
        while time.time() < end and not any("Local toggle" in line for _, line in world.board.log[mark:]):
            time.sleep(0.01)
        time.sleep(chance.random() * 0.3)
        world.board.power_off()
        shown = any("Local toggle" in line for _, line in world.board.log[mark:])
        since = len(world.server.snapshots)
        world.board.power_on()
        now = world.today(world.arrives(lambda s: True, 120, since))
        assert now is (not before) or not shown, "a press that was shown is gone"
        shown_presses += shown
        world.done = now
        time.sleep(1)
    print(f"      {cuts} cuts, {shown_presses} of them after the press was shown", flush=True)


TESTS = {name[5:]: run for name, run in list(globals().items()) if name.startswith("test_")}


def prepare(folder):
    import certificates
    os.makedirs(folder, exist_ok=True)
    root = certificates.make(folder)
    quoted = f'R"PEM(\n{root})PEM"'
    with open(os.path.join(folder, "cloud_config.public.h"), "w") as out:
        out.write(f"""#pragma once
// Written by test/sim/faults/run.py: a build that knows only the test server.
#define ADDONE_MQTT_BROKER_TLS_SERVER_NAME "sim.test"
namespace CloudConfig {{
constexpr const char* kSupabaseAnonKey = "eyJ-simulated";
constexpr const char* kSupabaseProjectUrl = "https://sim.test:{HTTPS_PORT}";
constexpr const char* kSupabaseRootCaPem = {quoted} ADDONE_TLS_CLOUD_ROOTS_PEM;
constexpr const char* kMqttBrokerHost = "sim.test";
constexpr uint16_t kMqttBrokerPort = {MQTT_PORT};
constexpr const char* kMqttBrokerUsername = "";
constexpr const char* kMqttBrokerPassword = "";
constexpr const char* kMqttBrokerCaPem = {quoted} ADDONE_TLS_BROKER_NEXT_ROOTS_PEM;
constexpr const char* kMqttTopicPrefix = "{TOPIC}";
constexpr bool kMqttUseTls = true;
constexpr bool kMqttAllowInsecureTls = false;
constexpr const char* kBootstrapWifiSsid = "";
constexpr const char* kBootstrapWifiPassword = "";
}} // namespace CloudConfig
""")


def loopback_up():
    request = struct.pack("16sh14x", b"lo", 0x41)  # up, running
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        fcntl.ioctl(sock, 0x8914, request)


def run_one(folder, qemu, flash, name):
    loopback_up()
    world = World(folder, qemu, flash)
    try:
        TESTS[name](world)
        print(f"  ok   {name}", flush=True)
        return 0
    except AssertionError as error:
        print(f"  FAIL {name}: {error}", flush=True)
        return 1
    finally:
        world.board.power_off()
        with open(os.path.join(folder, name + ".log"), "w") as out:
            for at, line in world.board.log:
                out.write(f"{time.strftime('%H:%M:%S', time.localtime(at))} {line}\n")


def main():
    if len(sys.argv) > 2 and sys.argv[1] == "prepare":
        prepare(sys.argv[2])
    elif len(sys.argv) > 5 and sys.argv[1] == "one":
        sys.exit(run_one(*sys.argv[2:6]))
    elif len(sys.argv) > 4 and sys.argv[1] == "run":
        waiting, running, failed = list(sys.argv[5:] or TESTS), [], 0
        while waiting or running:
            while waiting and len(running) < int(os.environ.get("BOARDS", "3")):
                name = waiting.pop(0)
                out = tempfile.TemporaryFile("w+")
                command = ["unshare", "--net", sys.executable, os.path.abspath(__file__), "one", *sys.argv[2:5], name]
                running.append((out, subprocess.Popen(command, stdout=out, stderr=subprocess.STDOUT)))
            for entry in [e for e in running if e[1].poll() is not None]:
                running.remove(entry)
                entry[0].seek(0)
                print(entry[0].read(), end="", flush=True)
                failed += entry[1].returncode != 0
            time.sleep(0.5)
        print(f"{failed} failed" if failed else "all passed")
        sys.exit(1 if failed else 0)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
