// A Web Serial port for node tests: real streams while open, a log of opens,
// closes and signals, close() refused while a stream is locked (as in the
// browser), and unplug(). Not a test file itself.

function domError(name, message) {
  return new DOMException(message, name);
}

export function createFakeSerialPort({ openError = null } = {}) {
  const log = [];
  const written = [];
  const listeners = new Set();
  let controller = null;
  let readable = null;
  let writable = null;
  let isOpen = false;

  return {
    log,
    written,
    get isOpen() {
      return isOpen;
    },
    get readable() {
      return readable;
    },
    get writable() {
      return writable;
    },
    getInfo() {
      return { usbProductId: 0xea60, usbVendorId: 0x10c4 };
    },
    async open({ baudRate }) {
      if (openError) throw openError;
      if (isOpen) throw domError("InvalidStateError", "The port is already open.");
      isOpen = true;
      log.push(`open ${baudRate}`);
      readable = new ReadableStream({
        start(c) {
          controller = c;
        },
      });
      writable = new WritableStream({
        write(chunk) {
          written.push(chunk);
        },
      });
    },
    async close() {
      if (!isOpen) throw domError("InvalidStateError", "The port is already closed.");
      if (readable?.locked || writable?.locked) throw domError("InvalidStateError", "A stream is locked.");
      isOpen = false;
      readable = null;
      writable = null;
      controller = null;
      log.push("close");
    },
    async setSignals(signals) {
      if (!isOpen) throw domError("InvalidStateError", "The port is closed.");
      log.push(`signals ${JSON.stringify(signals)}`);
    },
    addEventListener(type, listener) {
      if (type === "disconnect") listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "disconnect") listeners.delete(listener);
    },
    listenerCount() {
      return listeners.size;
    },
    // Bytes from the board.
    push(bytes) {
      controller?.enqueue(bytes);
    },
    unplug() {
      isOpen = false;
      try {
        controller?.error(domError("NetworkError", "The device has been lost."));
      } catch {
        // already closed
      }
      readable = null;
      writable = null;
      controller = null;
      log.push("unplug");
      for (const listener of [...listeners]) listener();
    },
  };
}
