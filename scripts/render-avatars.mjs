// Renders the bot mascots shown on the site to static SVGs, using the 3pace server's own avatar endpoint (the same
// self-hosted Grok Bot avatar engine the app uses). Run with a local 3pace server on :19300. The SVGs are committed,
// so the site itself loads nothing from anywhere else.
import fs from "node:fs";
import path from "node:path";

const LOOKS = {
  celine: ["blob", "magenta"],
  atlas: ["shield", "teal"],
  nova: ["gem", "red"],
  pixel: ["pebble", "indigo"],
  kiki: ["egg", "orange"],
  lumi: ["pebble", "cyan"],
  tia: ["sparkle", "orange"],
  rose: ["dome", "yellow"],
  clover: ["hex", "green"],
  ziggy: ["teardrop", "coral"],
  adioo: ["cloud", "blue"],
  jason: ["capsule", "violet"],
};
const base = process.env.THREE_PACE_URL || "http://127.0.0.1:19300";
const out = path.resolve(import.meta.dirname, "../public/avatars");
fs.mkdirSync(out, { recursive: true });
for (const [name, [shape, color]] of Object.entries(LOOKS)) {
  const url = `${base}/api/avatar.svg?seed=${name}&shape=${shape}&color=${color}&size=128&state=happy`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  const svg = (await res.text()).replace('width="100%" height="100%"', 'width="128" height="128"');
  fs.writeFileSync(path.join(out, `${name}.svg`), svg);
  console.log("wrote", name);
}
