# esptool-js (vendored)

- Package: `esptool-js`
- Version: 0.7.1
- Licence: Apache-2.0 (`LICENSE`, copied from the package)
- Source: https://registry.npmjs.org/esptool-js/-/esptool-js-0.7.1.tgz
- npm integrity: `sha512-vw1isT5ROHgpRmMG3y6B81dceeZ7O1WhF1x05qFbAlH8N0N/pOQqODzJLA+36lCbOXCw06iA4CWctyrQQ7VeSA==`
- bundle.js sha256: `d6a4b0b7c9b747a7370cfa976164a962f56332d5faa7c3b45cdb95a2a8b1d456`
- Vendored: 2026-12-13

`bundle.js` is the package's own self-contained ES module, copied byte for byte. Nothing else from the package is used. It has pako and atob-lite inside; `LICENSE-bundled` holds their notices, copied from pako 2.1.0 and atob-lite 2.0.0.

The build (`web/setup/build.mjs`) refuses to run, and `tests/setup-esptool-vendor.test.mjs` fails, if the file's sha256 differs from the line above.

## Updating

1. Download the new tarball from the npm registry and check its integrity against `npm view esptool-js@<version> dist.integrity`.
2. Copy `package/bundle.js` and `package/LICENSE` here. Change nothing else in them. Check which packages the bundle contains and update `LICENSE-bundled`.
3. Update the version, source, integrity, sha256 and date above.
4. Update `ESPTOOL_VERSION` in `web/setup/build.mjs`.
5. Run `node --test tests/*.test.mjs`. The vendor test checks that every export and method `web/setup/src/flasher-tool.ts` uses still exists.
6. Repeat bench checks B2 and B9-B11 on a real board before hosting.

## Flasher stubs inside the bundle

esptool-js 0.7.1 embeds Espressif's flasher stub binaries. Its `src/targets/stub_flasher/README.md` (tag v0.7.1) says they were copied from esp-flasher-stub v1.2.2 and are dual licensed Apache-2.0 or MIT (checked 2026-12-13 by reading the repository pages; the bytes were not compared with that release). They are not from the deprecated GPL-2.0 `esptool-legacy-flasher-stub`. The Apache-2.0 `LICENSE` shipped beside the bundle covers them.
