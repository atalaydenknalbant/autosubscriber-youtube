import { createHash, createPublicKey, verify } from "node:crypto";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const definitions = {
  viewtrader: { id: "iggdbnnianeainhgjgabdjnlmbcdgajf", names: ["Viewtrader"] },
  "ublock-origin-lite": { id: "ddkjiahejlhfcafbddmgiahcphecmpfh", names: ["uBlock Origin Lite", "uBO Lite"] },
};
const slug = process.argv[2], source = process.argv[3];
const definition = definitions[slug];
if (!definition || !source) throw new Error("Usage: node scripts/package-chrome-extension.mjs <viewtrader|ublock-origin-lite> <official.crx>");
const expectedId = definition.id;
const crx = await readFile(resolve(source));
if (crx.subarray(0, 4).toString() !== "Cr24" || crx.readUInt32LE(4) !== 3) throw new Error("Expected a CRX3 extension");
const headerLength = crx.readUInt32LE(8);
if (headerLength > 1024 * 1024 || 12 + headerLength >= crx.length) throw new Error("Invalid CRX header");

function fields(bytes) {
  let offset = 0;
  function integer() {
    let result = 0, shift = 0;
    while (offset < bytes.length && shift < 35) {
      const byte = bytes[offset++];
      result += (byte & 127) * 2 ** shift;
      if (!(byte & 128)) return result;
      shift += 7;
    }
    throw new Error("Invalid protobuf integer");
  }
  const result = new Map();
  while (offset < bytes.length) {
    const tag = integer();
    if ((tag & 7) !== 2) throw new Error("Unexpected CRX field type");
    const size = integer();
    if (offset + size > bytes.length) throw new Error("Truncated CRX field");
    const key = Math.floor(tag / 8);
    result.set(key, [...result.get(key) ?? [], bytes.subarray(offset, offset + size)]);
    offset += size;
  }
  return result;
}
const idFor = bytes => [...bytes].flatMap(byte => [byte >> 4, byte & 15]).map(n => String.fromCharCode(97 + n)).join("");
const header = fields(crx.subarray(12, 12 + headerLength));
const signedHeader = header.get(10000)?.[0];
if (!signedHeader) throw new Error("Missing CRX signed header");
const id = fields(signedHeader).get(1)?.[0];
if (!id || idFor(id) !== expectedId) throw new Error("This CRX does not match the expected official extension ID");
const zip = crx.subarray(12 + headerLength);
const signedSize = Buffer.alloc(4);
signedSize.writeUInt32LE(signedHeader.length);
const signedPayload = Buffer.concat([Buffer.from("CRX3 SignedData\0"), signedSize, signedHeader, zip]);
let publicKey;
for (const proofBytes of [...header.get(2) ?? [], ...header.get(3) ?? []]) {
  const proof = fields(proofBytes), key = proof.get(1)?.[0], signature = proof.get(2)?.[0];
  if (!key || !signature || idFor(createHash("sha256").update(key).digest().subarray(0, 16)) !== expectedId) continue;
  if (verify("sha256", signedPayload, createPublicKey({ key, format: "der", type: "spki" }), signature)) publicKey = key;
}
if (!publicKey) throw new Error("CRX signature verification failed");

const temporary = await mkdtemp(join(tmpdir(), "viewtrader-package-"));
const root = resolve("extensions");
const destination = join(root, slug);
try {
  const archivePath = join(temporary, "extension.zip");
  const extracted = join(temporary, "unpacked");
  await writeFile(archivePath, zip);
  const command = String.raw`
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $root=[IO.Path]::GetFullPath($env:VT_UNPACK_PATH)
    [IO.Directory]::CreateDirectory($root) | Out-Null
    $zip=[IO.Compression.ZipFile]::OpenRead($env:VT_ZIP_PATH)
    try {
      $total=0
      foreach($entry in $zip.Entries) {
        $target=[IO.Path]::GetFullPath([IO.Path]::Combine($root,$entry.FullName))
        if(!$target.StartsWith($root+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)){throw 'Unsafe archive path'}
        $total+=$entry.Length
        if($entry.Length -gt 16777216 -or $total -gt 83886080){throw 'Unexpected extension size'}
      }
    } finally {$zip.Dispose()}
    [IO.Compression.ZipFile]::ExtractToDirectory($env:VT_ZIP_PATH,$root)
  `;
  await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
    windowsHide: true, timeout: 30_000, env: { ...process.env, VT_ZIP_PATH: archivePath, VT_UNPACK_PATH: extracted },
  });
  const manifest = JSON.parse(await readFile(join(extracted, "manifest.json"), "utf8"));
  let name = manifest.name;
  const localized = name.match(/^__MSG_(.+)__$/);
  if (localized) {
    const messages = JSON.parse(await readFile(join(extracted, "_locales", "en", "messages.json"), "utf8"));
    name = messages[localized[1]]?.message;
  }
  if (!definition.names.includes(name) || manifest.manifest_version !== 3 || !/^\d+(?:\.\d+){2,3}$/.test(manifest.version)) throw new Error("Unexpected extension manifest");
  manifest.key = publicKey.toString("base64");
  await writeFile(join(extracted, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  await mkdir(destination, { recursive: true });
  const hashes = {};
  async function copyEntries(directory, prefix = "") {
    const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      if (!prefix && entry.name === "_metadata") continue;
      const relative = prefix + entry.name;
      if (entry.isDirectory()) await copyEntries(join(directory, entry.name), `${relative}/`);
      else if (entry.isFile()) {
        const target = join(destination, relative);
        await mkdir(dirname(target), { recursive: true });
        await cp(join(directory, entry.name), target);
        hashes[relative] = createHash("sha256").update(await readFile(target)).digest("hex");
      } else throw new Error("Unexpected extension archive entry");
    }
  }
  await copyEntries(extracted);
  await cp(resolve(source), join(root, `${slug}.crx`));
  const integrity = { id: expectedId, version: manifest.version,
    source: `https://chromewebstore.google.com/detail/${slug}/${expectedId}`,
    crxSha256: createHash("sha256").update(crx).digest("hex"),
    manifestChange: "Only the public key was added to preserve the official extension ID when loading unpacked.",
    excluded: ["_metadata"], files: hashes };
  if (slug === "ublock-origin-lite") {
    const licenseUrl = `https://raw.githubusercontent.com/uBlockOrigin/uBOL-home/${manifest.version}/LICENSE`;
    const response = await fetch(licenseUrl);
    if (!response.ok) throw new Error(`Could not fetch the upstream license: ${response.status}`);
    const license = Buffer.from(await response.arrayBuffer());
    if (!license.toString("utf8").includes("GNU GENERAL PUBLIC LICENSE")) throw new Error("Unexpected upstream license");
    const file = `${slug}-LICENSE.txt`;
    await writeFile(join(root, file), license);
    integrity.license = { file, url: licenseUrl, sha256: createHash("sha256").update(license).digest("hex") };
    integrity.sourceCode = `https://github.com/uBlockOrigin/uBOL-home/tree/${manifest.version}`;
  }
  const integrityText = JSON.stringify(integrity, null, 2) + "\n";
  await writeFile(join(root, `${slug}-integrity.json`), integrityText);
  if (slug === "viewtrader") await cp(join(destination, "assets/images/icon128.png"), resolve("static/sites/viewtrader.png"));
  console.log(JSON.stringify({ id: expectedId, version: manifest.version, signatureVerified: true,
    crxSha256: integrity.crxSha256, integritySha256: createHash("sha256").update(integrityText).digest("hex"),
    files: Object.keys(hashes).length, destination }));
} finally {
  if (dirname(temporary) !== resolve(tmpdir()) || !basename(temporary).startsWith("viewtrader-package-")) throw new Error("Unsafe temporary path");
  await rm(temporary, { recursive: true, force: true });
}
