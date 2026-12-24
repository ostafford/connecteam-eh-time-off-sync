// Runs after npm install. src/leave-type-mapping.ts imports clients/self/leave-types.json, which
// git ignores, so a fresh clone gets the example to build, test and type check
// with. It never replaces a file that's there, and a deploy refuses the example.
import { constants, copyFileSync, existsSync, mkdirSync } from "node:fs";

const file = "clients/self/leave-types.json";
if (!existsSync(file)) {
  mkdirSync("clients/self", { recursive: true });
  copyFileSync("clients/_example/leave-types.json", file, constants.COPYFILE_EXCL);
  console.log(`${file} wasn't there, so the example was copied in. Fill it in before a deploy.`);
}
