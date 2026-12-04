// Tags HEAD as v<package.json version> and pushes branch + tag; CI does the rest.
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";
const v = "v" + JSON.parse(readFileSync("package.json", "utf8")).version;
for (const c of [`git tag ${v}`, `git push origin HEAD ${v}`]) execSync(c, { stdio: "inherit" });
