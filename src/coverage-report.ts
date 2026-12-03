import { lstatSync, readdirSync, openSync, readSync, closeSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { digest } from "./files.ts";

function entries(path: string, name = ""): [string, string][] {
  const stat = lstatSync(path);

  if (stat.isSymbolicLink())
    throw Error("Coverage report cannot contain symlinks");

  if (stat.isFile()) return [[name, path]];

  if (!stat.isDirectory())
    throw Error("Expected a regular coverage file or bundle");

  return readdirSync(path)
    .sort()
    .flatMap((child) => entries(join(path, child), name + "/" + child));
}

function fileHash(path: string) {
  const file = openSync(path, "r");
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(64 * 1024);

  try {
    let length = 0;

    while ((length = readSync(file, buffer, 0, buffer.length, null)) > 0)
      hash.update(buffer.subarray(0, length));

    return hash.digest("hex");
  } finally {
    closeSync(file);
  }
}

export function reportHash(path: string) {
  return digest(
    JSON.stringify(entries(path).map(([name, file]) => [name, fileHash(file)])),
  );
}

export function reportStamp(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) return "";
  const files = [[".", path], ...entries(path)];

  return digest(
    JSON.stringify(
      files.map(([name, file]) => {
        const stat = lstatSync(file, { bigint: true });

        return [
          name,
          String(stat.ino),
          String(stat.mtimeNs),
          String(stat.ctimeNs),
        ];
      }),
    ),
  );
}
