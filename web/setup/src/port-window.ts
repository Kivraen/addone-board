// The browser's own window that asks for a serial port: what it lists, and what
// this page says about it before it opens. The page can't see or style it.
//
// Chrome names a port "<name the USB chip gives itself> (<port>)", so the line
// differs by chip and computer. Every chip on these boards says "USB" in it:
//   CH340 "USB Serial", CH9102 "USB Single Serial",
//   CP2102 "CP2102 USB to UART Bridge Controller", FT232 "FT232R USB UART"
// (Chromium: serial_chooser_controller.cc, serial_device_enumerator_*.cc).

// The makers of the USB chips on ESP32 boards. The window lists only these, so
// Bluetooth and other ports stay out. "Show every port" is the way around it:
// a driver can hide a chip's maker from the browser.
export const PORT_FILTERS = [
  { usbVendorId: 0x1a86 }, // WCH: CH340, CH9102
  { usbVendorId: 0x10c4 }, // Silicon Labs: CP2102, CP2104
  { usbVendorId: 0x0403 }, // FTDI: FT232
  { usbVendorId: 0x067b }, // Prolific: PL2303
  { usbVendorId: 0x303a }, // Espressif: USB built into the chip
];

export function portRequest(everyPort: boolean): { filters?: { usbVendorId: number }[] } {
  return everyPort ? {} : { filters: PORT_FILTERS };
}

// The line in the picture: the parts list's board (CH340) on this kind of computer.
export function examplePort(userAgent: string): string {
  if (/Windows/.test(userAgent)) return "USB Serial (COM3)";
  if (/Mac OS X/.test(userAgent)) return "USB Serial (cu.usbserial-10)";
  return "USB Serial (ttyUSB0)";
}

export const PORT_WINDOW = {
  alt: (line: string) => `Drawing of the browser's window. It lists one line, "${line}", and has the buttons Cancel and Connect.`,
  cancel: "Cancel",
  connect: "Connect",
  everyPort: "Show every port",
  harmless: "The name can differ on your computer. A wrong pick does no harm: this page looks first and writes nothing until you say so.",
  help: "Nothing listed, or more than one?",
  many: "More than one: unplug the board and watch the list. The line that goes away is your board. Plug it back in and pick that line.",
  none: "Nothing listed: try another USB cable, because some only charge.",
  title: "A small window opens at the top left",
  what: "Click the line that says USB, then Connect.",
} as const;

export function portWindowTitle(host: string): string {
  return `${host} wants to connect to a serial port`;
}
