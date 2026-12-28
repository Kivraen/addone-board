"""A server for the simulated board that answers as badly as it is told to.

Names (DNS), the time (NTP), the cloud calls (HTTPS) and the live connection
(MQTT over TLS), all on 127.0.0.1, which the board reaches at 192.168.0.2.
`faults` says what goes wrong; tests change it while the board runs.
"""

import json
import socket
import ssl
import struct
import threading
import time

HTTPS_PORT = 9443
MQTT_PORT = 9883
TOPIC = "addone-sim"


class Server:
    def __init__(self, certs):
        self.certs = certs
        self.lock = threading.Lock()
        # dns: ok, silent, error      ntp: ok, silent, or seconds the answer is off
        # http: ok, 500, 503, 401, page, garbage, empty, refused, silent, half, slow, halfheader, chunkhalf
        # tls: server, stranger, silent      mqtt: ok, refused, badlogin, silent
        self.faults = {"dns": "ok", "ntp": "ok", "http": "ok", "tls": "server", "mqtt": "refused"}
        self.calls = []  # (time, name, body) of every cloud call
        self.snapshots = []  # (time, way, body)
        self.acks = []
        self.commands = []
        self.dns = self.ntp = self.connections = self.mqtt_logins = 0
        self.mqtt_client = None
        self.time_offset = 0  # the world's clock, against this computer's
        for run in (self._dns, self._ntp, self._https, self._mqtt):
            threading.Thread(target=run, daemon=True).start()

    def now(self):
        return time.time() + self.time_offset

    # --- Names and time -----------------------------------------------------

    def _udp(self, port, answer):
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.bind(("127.0.0.1", port))
        while True:
            data, sender = sock.recvfrom(2048)
            reply = answer(data)
            if reply:
                sock.sendto(reply, sender)

    def _dns(self):
        def answer(query):
            self.dns += 1
            fault = self.faults["dns"]
            if fault == "silent":
                return None
            end = 12
            while query[end]:
                end += query[end] + 1
            question = query[12 : end + 5]
            if fault == "error":
                return query[:2] + b"\x81\x82" + b"\0\1\0\0\0\0\0\0" + question
            record = b"\xc0\x0c\0\1\0\1" + struct.pack(">IH", 30, 4) + bytes([192, 168, 0, 2])
            return query[:2] + b"\x81\x80" + b"\0\1\0\1\0\0\0\0" + question + record

        self._udp(53, answer)

    def _ntp(self):
        def answer(query):
            self.ntp += 1
            fault = self.faults["ntp"]
            if fault == "silent":
                return None
            now = self.now() + (0 if fault == "ok" else fault)
            stamp = struct.pack(">II", int(now) + 2208988800 & 0xFFFFFFFF, int(now % 1 * 2**32))
            return struct.pack(">BBBb", 0x24, 2, 6, -20) + b"\0" * 12 + stamp + query[40:48] + stamp + stamp

        self._udp(123, answer)

    # --- Cloud calls --------------------------------------------------------

    def _listen(self, port, serve):
        listener = socket.socket()
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind(("127.0.0.1", port))
        listener.listen(16)
        while True:
            raw, _ = listener.accept()
            threading.Thread(target=self._serve, args=(raw, serve), daemon=True).start()

    def _serve(self, raw, serve):
        try:
            if serve == self._broker and self.faults["mqtt"] == "refused":
                return
            if self.faults["tls"] == "silent":
                time.sleep(3600)  # accepted, then not a byte
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            name = self.faults["tls"]
            context.load_cert_chain(f"{self.certs}/{name}.pem", f"{self.certs}/{name}.key")
            with context.wrap_socket(raw, server_side=True) as sock:
                serve(sock)
        except (OSError, ValueError, IndexError):
            pass
        finally:
            raw.close()

    def _https(self):
        self._listen(HTTPS_PORT, self._http)

    def _http(self, sock):
        self.connections += 1
        reader = sock.makefile("rb")
        while True:
            request = reader.readline()
            if not request:
                return
            headers = {}
            while (line := reader.readline().strip()):
                key, _, value = line.decode().partition(":")
                headers[key.lower()] = value.strip()
            body = reader.read(int(headers.get("content-length", 0)))
            name = request.split()[1].decode().rsplit("/", 1)[-1]
            fault = self.faults["http"]
            with self.lock:
                self.calls.append((time.time(), name, body))
            if not self._answer(sock, name, body, fault):
                return

    def _answer(self, sock, name, body, fault):
        def send(code, text, kind="application/json"):
            data = text.encode()
            sock.sendall(f"HTTP/1.1 {code} X\r\nContent-Type: {kind}\r\nContent-Length: {len(data)}\r\n\r\n".encode() + data)
            return True

        if fault == "silent":
            time.sleep(3600)
        if fault == "garbage":
            sock.sendall(b"\x00\x01\x02 no http at all \xff\r\n\r\n" * 20)
            return False
        if fault == "empty":
            return False
        if fault == "page":
            return send(200, "<html><body>Please sign in to the guest network</body></html>", "text/html")
        if isinstance(fault, int):
            return send(fault, '{"code":"X","message":"trouble"}')
        text = json.dumps(self._result(name, json.loads(body), stored=fault == "ok"))
        text += " " * 40
        if fault == "ok":
            return send(200, text)
        # The rest: a good beginning that never becomes a whole answer.
        head = f"HTTP/1.1 200 OK\r\nContent-Length: {len(text)}\r\n\r\n"
        if fault == "halfheader":
            sock.sendall(head[:25].encode())
        elif fault == "chunkhalf":
            sock.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\n[  \r\n400\r\n[]")
        else:
            sock.sendall(head.encode() + text[:10].encode())
        if fault == "slow":  # one letter every five seconds
            for letter in text[10:]:
                time.sleep(5)
                sock.sendall(letter.encode())
            return True
        time.sleep(3600)

    def _result(self, name, body, stored):
        if name.startswith("redeem_device"):
            return {"status": "claimed"}
        if name == "enroll_device_identity":
            return {"status": "enrolled"}
        if name == "pull_device_commands":
            return self.commands if stored else []
        if name == "ack_device_command" and stored:
            with self.lock:
                self.acks.append((time.time(), body))
                self.commands = [c for c in self.commands if c["id"] != body.get("p_command_id")]
        if name == "upload_device_runtime_snapshot" and stored:
            with self.lock:
                self.snapshots.append((time.time(), "https", body))
        if name == "issue_device_mqtt_credentials":
            return {"mqtt_username": "board", "mqtt_password": "login"}
        if name == "check_device_firmware_release":
            return {"decision": "none", "reason": "current"}
        return {"ok": True}

    # --- Live connection ----------------------------------------------------

    def _mqtt(self):
        self._listen(MQTT_PORT, self._broker)

    def _broker(self, sock):
        reader = sock.makefile("rb")
        while True:
            first = reader.read(1)
            if not first:
                return
            size = shift = 0
            while True:
                byte = reader.read(1)[0]
                size |= (byte & 127) << shift
                shift += 7
                if byte < 128:
                    break
            data = reader.read(size)
            if self.faults["mqtt"] == "silent":
                continue
            kind = first[0] >> 4
            if kind == 1:
                self.mqtt_logins += 1
                bad = self.faults["mqtt"] == "badlogin"
                sock.sendall(bytes([0x20, 2, 0, 5 if bad else 0]))
                if bad:
                    return
                self.mqtt_client = sock
            elif kind == 8:
                sock.sendall(bytes([0x90, 3]) + data[:2] + b"\1")
            elif kind == 12:
                sock.sendall(b"\xd0\0")
            elif kind == 3:
                length = struct.unpack(">H", data[:2])[0]
                topic, message = data[2 : 2 + length].decode(), json.loads(data[2 + length :])
                with self.lock:
                    if topic.endswith("/snapshot/runtime"):
                        self.snapshots.append((time.time(), "mqtt", message))
                    elif topic.endswith("/ack"):
                        self.acks.append((time.time(), message))
