#!/usr/bin/env node
// The web app with its sample board: no account, no server, no board needed. For trying screens.
//
//   node web/app/sample.mjs            builds it and serves it at http://localhost:8091
//   node web/app/sample.mjs --build    only builds web/app/dist-sample/
//
// The folder also works under any address, because its files are found from the page it starts on.

import { spawnSync } from "node:child_process";
import { createReadStream, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveFile, TYPES } from "./serve.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "dist-sample");
const PORT = 8091;

rmSync(OUT, { force: true, recursive: true });
const env = { ...process.env, ADDONE_WEB_BASE_PATH: "", EXPO_NO_DOTENV: "1", EXPO_NO_TELEMETRY: "1", EXPO_PUBLIC_SENTRY_DSN: "", EXPO_PUBLIC_SUPABASE_ANON_KEY: "", EXPO_PUBLIC_SUPABASE_URL: "", EXPO_PUBLIC_WEB_MEASURE: "" };
const built = spawnSync("npx", ["expo", "export", "--platform", "web", "--clear", "--output-dir", OUT], { cwd: path.resolve(HERE, "../.."), env, stdio: ["ignore", "ignore", "inherit"] });
if (built.status !== 0) process.exit(1);

// Some hosts keep names that start with "_" for themselves.
renameSync(path.join(OUT, "_expo"), path.join(OUT, "app"));
const files = readdirSync(OUT, { recursive: true }).map(String);
// Of the icon fonts the app uses one.
for (const file of files) {
  if (/(vector-icons|material-symbols).*\.ttf$/.test(file) && !file.includes("Ionicons")) rmSync(path.join(OUT, file));
}
for (const file of files.filter((name) => name.endsWith(".js"))) {
  const code = readFileSync(path.join(OUT, file), "utf8");
  // Parts that load later, such as the licenses, moved to "app" as well.
  const moved = code.replaceAll('"/_expo/', 'globalThis.addOneFrom+"app/').replaceAll('"/assets/', 'globalThis.addOneFrom+"assets/');
  writeFileSync(path.join(OUT, file), moved);
}
const index = path.join(OUT, "index.html");
const from = '<script>globalThis.addOneFrom=new URL("./",document.baseURI).href</script>';
// The app reads its screen from the address, and ?demoBoards=3 for three boards. After the app's own script tag, which is still found from the first one.
const home = '<script>history.replaceState(null,"","/"+location.search)</script>';
writeFileSync(
  index,
  readFileSync(index, "utf8")
    .replaceAll('="/_expo/', '="./app/')
    .replaceAll('="/', '="./')
    .replace("</title>", "</title>\n    <style>html,body{background:#090A0B}</style>")
    .replace("</title>", `</title>\n    ${from}`)
    .replace("</body>", `${home}\n</body>`),
);

if (!process.argv.includes("--build")) {
  createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const file = resolveFile(decodeURIComponent(pathname), OUT);
    // A reload on a screen starts the sample from Home.
    if (file?.endsWith("index.html") && pathname !== "/") response.writeHead(302, { Location: "/" }).end();
    else if (!file) response.writeHead(404).end();
    else {
      response.writeHead(200, { "Cache-Control": "no-cache", "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
      createReadStream(file).pipe(response);
    }
  }).listen(PORT, () => console.log(`The sample app: http://localhost:${PORT}/`));
}
