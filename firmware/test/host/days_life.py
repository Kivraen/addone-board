#!/usr/bin/env python3
"""Lives with a board for years in a few seconds and checks every day of it.

days_life.py <days_driver> [years (up to 10)] [lives] [seed]

The board is the real firmware code behind days_driver. What it must show is
worked out here from Python's own calendar and time zones, never from the
firmware: each press flips the day the wall clock says (minus the reset time),
and the lights follow from the set of done days. Now and then the I2C bus fails
or a time server says something absurd: nothing of that may show.
"""

import datetime
import random
import subprocess
import sys
import zoneinfo

EPOCH = datetime.date(1970, 1, 1).toordinal()
STEP = 300  # the board runs its loop this often while time passes
# Rules that have been the same for years, so that an older tz package on the
# computer cannot fail the short run. A long run takes every zone the board knows.
STEADY = [
    "America/New_York", "America/Los_Angeles", "America/St_Johns", "Asia/Beirut", "Europe/Berlin", "Europe/London",
    "Atlantic/Azores", "Asia/Kathmandu", "Asia/Kolkata", "Asia/Tokyo", "Australia/Lord_Howe", "Australia/Adelaide",
    "Pacific/Auckland", "Pacific/Chatham", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Pacific/Honolulu", "America/Santiago",
]
# tzdata 2026f gives these some years of their own, which the board's one-line
# rules cannot say: Cuba stays on summer time in the winter of 2026, and Gaza's
# clocks follow Ramadan in October 2036 and 2037.
OWN_YEARS = {"America/Havana", "Cuba", "Asia/Gaza", "Asia/Hebron"}
FIRST_DAY = (2026, 10, 1)  # the last rules that changed in 2026 hold from here


def utc(year, month, day):
    return int(datetime.datetime(year, month, day, tzinfo=datetime.timezone.utc).timestamp())


def habit_day(zone, reset, moment):
    wall = datetime.datetime.fromtimestamp(moment, zone).replace(tzinfo=None) - datetime.timedelta(minutes=reset)
    return wall.date().toordinal() - EPOCH


class Driver:
    def __init__(self, path):
        self.pipe = subprocess.Popen([path], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def tell(self, line):
        self.pipe.stdin.write(line + "\n")

    def ask(self, line):
        self.tell(line)
        self.pipe.stdin.flush()
        answer = self.pipe.stdout.readline()
        if not answer:
            sys.exit(f"the board stopped at: {line}")
        return answer.split()


class Life:
    """The board and what it must show."""

    def __init__(self, driver, rnd, zone, reset, start, simple, target, alone):
        self.board, self.rnd = driver, rnd
        self.now = start
        self.story = [f"zone {zone} reset {reset} simple {simple} target {target} start {start}"]
        self.zone_name = zone
        self.zone, self.reset = zoneinfo.ZoneInfo(zone), reset
        self.simple, self.target = simple, target
        self.done = set()
        self.start = self.newest = habit_day(self.zone, reset, start)
        self.presses = 0
        driver.tell(f"at {start}")
        driver.tell("chip 0 0")
        driver.tell("wifi 0")
        driver.tell(f"alone {int(alone)}")
        driver.tell(f"zone {zone} {reset}")
        driver.tell("on")
        if driver.ask(f"recipe {'simple' if simple else 'goal'} {self.start} {target}") != ["1"]:
            sys.exit("the recipe was refused")

    def today(self, moment=None):
        return habit_day(self.zone, self.reset, self.now if moment is None else moment)

    def note(self, text):
        self.story.append(f"{self.now} {text}")

    def passes(self, seconds, runs=True, step=STEP):
        self.board.tell(f"pass {seconds} {step}")
        begin, self.now = self.now, self.now + seconds
        if runs:
            # Only an hour lived twice can hide a newer day than the last one.
            moments = [self.now]
            zone = self.zone
            before, after = (datetime.datetime.fromtimestamp(t, zone).utcoffset() for t in (begin, self.now))
            if after < before:
                moments += range(begin + step, self.now, step)
            self.newest = max([self.newest] + [self.today(t) for t in moments])

    def press(self, counts=True):
        today = self.today()
        self.note(f"press for {today}")
        if self.board.ask("press") != [str(int(counts))]:
            self.fail(f"the press was {'not ' if counts else ''}counted")
        if counts:
            self.presses += 1
            self.done ^= {today}

    def move(self, zone, reset):
        self.zone_name, self.zone, self.reset = zone, zoneinfo.ZoneInfo(zone), reset
        self.note(f"zone {zone} reset {reset}")
        self.board.tell(f"zone {zone} {reset}")
        self.passes(1)

    def power_cut(self, seconds, chip_dead=False):
        self.note(f"no power for {seconds} s, chip {'dead' if chip_dead else 'fine'}")
        self.board.tell("off")
        self.board.tell("wrong 0")
        self.passes(seconds, runs=False)
        self.board.tell(f"chip 0 {int(chip_dead)}")
        self.board.tell("on")
        if chip_dead:
            self.press(counts=False)  # without the time a press means nothing
            self.board.tell("wifi 1")
            self.passes(60, step=5)
        else:
            self.passes(1)

    def fault(self):
        good, bad, bit = self.rnd.randint(0, 9), self.rnd.randint(0, 3), self.rnd.randint(-1, 127)
        off = self.rnd.choice([-1, 1]) * self.rnd.choice([7200, 86400, 259200, 864000, 8640000, 86400000])
        self.note(f"after {good} transfers {bad} fail, bit {bit} is wrong, a time server is {off} s off")
        self.board.tell(f"bus {good} {bad} {bit}")
        self.board.tell(f"wrong {off}")

    def lights(self):
        cells = [["0"] * 21 for _ in range(8)]
        for day in self.done:
            if self.simple:
                if day < self.start:
                    continue
                column = (self.newest - self.start) // 8 - (day - self.start) // 8
                row = (day - self.start) % 8
            else:
                row = datetime.date.fromordinal(day + EPOCH).weekday()
                monday = self.newest - datetime.date.fromordinal(self.newest + EPOCH).weekday()
                column = (monday - (day - row)) // 7
            if 0 <= column < 21:
                cells[row][column] = "1"
        if not self.simple:
            monday = self.newest - datetime.date.fromordinal(self.newest + EPOCH).weekday()
            for column in range(21):
                week = [d for d in range(monday - 7 * column, monday - 7 * column + 7) if d >= self.start]
                met = sum(d in self.done and d <= self.newest for d in week) >= self.target
                if met:
                    cells[7][column] = "2"
                elif column > 0 and len(week) >= self.target:
                    cells[7][column] = "3"
        return "".join("".join(row) for row in cells)

    def check(self):
        knows, today, board_today, end, days, lights = self.board.ask("state")
        if knows != "1" or int(today) != self.today():
            self.fail(f"the board says day {today} (knows {knows}), it is {self.today()}")
        if int(board_today) != self.newest or int(end) != self.newest:
            self.fail(f"the board draws day {board_today} (days up to {end}), not {self.newest}")
        for back, bit in enumerate(days):
            if (bit == "1") != (self.newest - back in self.done):
                self.fail(f"day {self.newest - back} is {bit} on the board")
        if lights != self.lights():
            self.fail(f"the lights differ:\n  board {lights}\n  model {self.lights()}")

    def fail(self, what):
        print(f"FAIL {what}, at {self.now}")
        print("\n".join(self.story[:1] + self.story[-12:]))
        sys.exit(1)

    def next_change(self):
        """The first second of the next day by the wall clock."""
        today, low, high = self.today(), self.now, self.now + 3600
        while self.today(high) <= today:
            low, high = high, high + 3600
        while high - low > 1:
            middle = (low + high) // 2
            low, high = (middle, high) if self.today(middle) <= today else (low, middle)
        return high


def live(driver, rnd, zones, until, start):
    reset = rnd.choice([0, 0, 0, 60, 120, 150, 180, 240, 300, 720, 1439])
    life = Life(driver, rnd, rnd.choice(zones), reset, start, rnd.random() < 0.5, rnd.randint(1, 7), rnd.random() < 0.3)
    chance = rnd.random()  # how often this person does the habit
    while life.now < until:
        event = rnd.random()
        if event < 0.02:
            life.board.tell(f"wifi {rnd.randint(0, 1)}")
        elif event < 0.03:
            life.fault()
        elif event < 0.035:
            life.move(rnd.choice(zones), rnd.choice([0, life.reset, rnd.randrange(0, 1440, 30)]))
        elif event < 0.05:
            if rnd.random() < 0.5:
                life.fault()
            life.power_cut(rnd.choice([5, 600, 86400, rnd.randrange(86400 * 7, 86400 * 300)]), rnd.random() < 0.2)
            life.check()
            life.passes(901)  # a long absence is stored after ten minutes
        elif rnd.random() < 0.3:
            change = life.next_change()
            when = change + rnd.choice([-30, -5, -3, -2, 2, 3, 5, 30])
            if when > life.now:
                life.passes(when - life.now)
            if rnd.random() < 0.8:
                life.press()
                life.check()
                if when < change:
                    life.passes(4 + change - when)
                    life.press()
        else:
            life.passes(rnd.randrange(600, 86400))
            if rnd.random() < chance:
                life.press()
                if rnd.random() < 0.1:
                    life.press()
        life.check()
    return life.presses, (life.now - start) // 86400


def days_of_every_zone(driver, zones, years, resets):
    """Two seconds around every change of day, in every zone."""
    count = 0
    first, last = utc(*FIRST_DAY), utc(FIRST_DAY[0] + years, 1, 1)
    for name in zones:
        zone = zoneinfo.ZoneInfo(name)
        for reset in resets:
            moments = []
            offset = None
            for midnight in range(first, last, 86400):
                offset = int(datetime.datetime.fromtimestamp(midnight, zone).utcoffset().total_seconds())
                change = midnight + reset * 60 - offset
                moments += [change - 3601, change - 1, change, change + 3599, change + 43200]
            answers = driver.ask(f"days {name} {reset} " + " ".join(map(str, moments)))
            for moment, answer in zip(moments, answers):
                if int(answer) != habit_day(zone, reset, moment):
                    sys.exit(f"FAIL {name} reset {reset} at {moment}: day {answer}, not {habit_day(zone, reset, moment)}")
            count += len(moments)
    return count


def main():
    years = int(sys.argv[2]) if len(sys.argv) > 2 else 2
    lives = int(sys.argv[3]) if len(sys.argv) > 3 else 12
    seed = int(sys.argv[4]) if len(sys.argv) > 4 else 1
    driver = Driver(sys.argv[1])
    zones = STEADY
    if len(sys.argv) > 2:
        zones = [z for z in driver.ask("zones") if z not in OWN_YEARS]
        print(f"days of {len(zones)} zones: {days_of_every_zone(driver, zones, 12, [0, 180])} moments agree")
    else:
        days_of_every_zone(driver, zones, 2, [0, 150])
    rnd = random.Random(seed)
    presses = days = 0
    for _ in range(lives):
        # The board knows no time after 2037 (TimeService::saneUtc_).
        start = utc(*FIRST_DAY) + rnd.randrange(0, (10 - years) * 365 * 86400 + 1)
        more = live(driver, rnd, zones, start + years * 365 * 86400, start)
        presses, days = presses + more[0], days + more[1]
        driver.pipe.stdin.close()
        driver.pipe.wait()
        driver = Driver(sys.argv[1])
    print(f"days life: {lives} boards, {days} days, {presses} presses, every day and light as it should be")


if __name__ == "__main__":
    main()
