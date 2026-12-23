# Contributing

Thank you for wanting to help. You do not have to write code: photos of your build, a clearer sentence in the guide, or a report of where you got stuck all make the next build easier.

- **Stuck on a build, or have an idea?** Start a [discussion](../../discussions). Say what you tried, what you expected, and add a photo.
- **Found a bug?** Open an issue with the steps to see it. For a board, include the firmware version from the setup page.
- **Made a different case, size or colour?** Share it in [Discussions](../../discussions). If it could help many people, open a pull request that adds it under `hardware/`.
- **Using Claude or Codex?** Good, so did I. [AGENTS.md](AGENTS.md) is written for it. Read what it changed before you send it.
- **Changing code?** For anything big, open an issue first so we agree on the idea before you spend a weekend on it.

## What stays fixed

In your own copy: nothing. Change whatever you like.

If you want your board to keep working with the app, leave **the core** as it is: the 8 by 21 grid, what counts as on and off, and the code that talks to the app and server. [Docs/CORE.md](Docs/CORE.md) lists it, and `node tools/firmware-core/check.mjs` tells you if you changed it. We keep updating that part, and everything around it is yours.

A pull request that touches the core needs an issue first, because it affects every board.

## Keep secrets and private data out

This repository is public. What you push can be copied within seconds, and deleting it does not take it back.

- Never commit keys, passwords, tokens, `.env` files, backups, logs with user data, email addresses, board IDs, Wi-Fi names or other people's names. Remove the location from photos, and look for all of this in screenshots.
- Your own keys belong in the ignored `.env` files. The `*.example` files show the names.
- Every push and pull request is scanned for secrets. You can run the same scan before you commit: `gitleaks git --staged`.
- **Pushed a secret by accident?** Replace it at the service that issued it first, then remove it from the files. If it is one of the project's, tell us [privately](SECURITY.md).

## Before you open a pull request

Keep it small and about one thing, and explain why.

- Run `node --test tests/*.test.mjs` and `npm run typecheck`.
- **Firmware:** run `firmware/test/host/run.sh` and `firmware/test/host/run_pairing.sh`, build with PlatformIO, and say which board you tried it on, or that you did not.
- **Database:** add a new file under `supabase/migrations/` and never edit an existing one, because it has already run on real servers. When a change affects who can see or change something, add a test under `supabase/tests/security/`.
- **Hardware:** include the STEP file next to the print file, so others can change it.

By contributing you agree that your code is shared under MIT, and that anything in `hardware/` is shared under CC BY-NC-SA 4.0, which does not allow selling. For anything in `hardware/` you also allow Kivraen to use your contribution in AddOne boards or kits that are sold. Without that, one contributed part could stop the project from ever offering a kit.

Security problems are the one thing not to post in public. See [SECURITY.md](SECURITY.md).
