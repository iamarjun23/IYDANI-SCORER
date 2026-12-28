// Tags HEAD as v<package.json version> and pushes branch + tag; CI does the rest.
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
// Without the address the app ships with no sign-in at all.
if (/ACCESS_URL = ''/.test(readFileSync("src/access.js", "utf8"))) {
  console.error("Not released: ACCESS_URL in src/access.js is empty, so nobody would be asked to sign in.");
  process.exit(1);
}
const v = "v" + JSON.parse(readFileSync("package.json", "utf8")).version;
for (const c of [`git tag ${v}`, `git push origin HEAD ${v}`]) execSync(c, { stdio: "inherit" });
