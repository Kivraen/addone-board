# Docs

- [The core](CORE.md): the small part to keep if your board should work with the app. Everything else is free to change.
- [Self-hosting](SELF_HOSTING.md): run your own AddOne server.
- [How AddOne behaves](AddOne_V1_Canonical_Spec.md): the product rules. It wins for behaviour. It is older than this release and also describes a light sensor and a setup in the iPhone app that self-built boards don't use. For building and setup, the [README](../README.md) and the [build guide](../hardware/README.md) win.
- [Board and server](AddOne_Device_Cloud_Contract.md): what they send each other.
- [Setup over Wi-Fi hotspot and USB](AddOne_Device_AP_Provisioning_Contract.md): how a new board gets its Wi-Fi and owner.
- [Simple and Goal](plans/board-recipes-design.md): how the two modes work.

Looking for the build guide? It is in [`hardware/`](../hardware/README.md).

The setup page is at [app.justadd.one/setup/](https://app.justadd.one/setup/), also where an older document names another address. A copy without accounts is at [kivraen.github.io/addone-board/setup/](https://kivraen.github.io/addone-board/setup/).

Some code comments mention design notes that are not here, such as `Docs/plans/r5-browser-setup-design.md`. Those are private working notes. The documents above describe the result.
