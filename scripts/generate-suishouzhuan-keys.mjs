import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, "..", "data");
const privatePath = path.join(dataDir, "suishouzhuan-license-private.pem");
const publicPath = path.join(dataDir, "suishouzhuan-license-public.pem");

const force = process.argv.includes("--force");

mkdirSync(dataDir, { recursive: true });

if (!force && existsSync(privatePath) && existsSync(publicPath)) {
  console.log("Keypair already exists. Pass --force to overwrite.");
  process.exit(0);
}

const { publicKey, privateKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

writeFileSync(privatePath, privateKey, { encoding: "utf8", mode: 0o600 });
writeFileSync(publicPath, publicKey, "utf8");

console.log(`Generated ECDSA P-256 keypair:\n  Private: ${privatePath}\n  Public:  ${publicPath}\n`);
console.log(publicKey);
