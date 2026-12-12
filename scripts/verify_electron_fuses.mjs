import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const FUSE_SENTINEL = 'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX';

export const EXPECTED_HARDENED_FUSES = [
  { index: 0, name: 'RunAsNode', expected: false },
  { index: 1, name: 'EnableCookieEncryption', expected: true },
  { index: 2, name: 'EnableNodeOptionsEnvironmentVariable', expected: false },
  { index: 3, name: 'EnableNodeCliInspectArguments', expected: false },
  { index: 4, name: 'EnableEmbeddedAsarIntegrityValidation', expected: true },
  { index: 5, name: 'OnlyLoadAppFromAsar', expected: true },
  { index: 7, name: 'GrantFileProtocolExtraPrivileges', expected: false }
];

function decodeFuseByte(byteValue) {
  if (byteValue === 49) {
    return true;
  }
  if (byteValue === 48) {
    return false;
  }
  return byteValue;
}

export function readElectronFuseWire(binaryBuffer) {
  const sentinelBytes = Buffer.from(FUSE_SENTINEL, 'ascii');
  const firstIdx = binaryBuffer.indexOf(sentinelBytes);
  if (firstIdx === -1) {
    throw new Error('Could not locate Electron fuse sentinel in binary.');
  }
  const wirePos = firstIdx + sentinelBytes.length;
  if (wirePos + 2 >= binaryBuffer.length) {
    throw new Error('Truncated Electron fuse wire header.');
  }
  const version = binaryBuffer[wirePos];
  const length = binaryBuffer[wirePos + 1];
  if (wirePos + 2 + length > binaryBuffer.length) {
    throw new Error('Truncated Electron fuse wire body.');
  }
  const values = {};
  for (let i = 0; i < length; i += 1) {
    values[i] = decodeFuseByte(binaryBuffer[wirePos + 2 + i]);
  }
  return { version, length, values };
}

export function verifyElectronBinaryFuses(exePath) {
  const resolvedExe = path.resolve(exePath);
  if (!fs.existsSync(resolvedExe)) {
    return {
      ok: false,
      exePath: resolvedExe,
      errors: [`Packaged Electron executable not found: ${resolvedExe}`]
    };
  }

  const errors = [];
  const binaryBuffer = fs.readFileSync(resolvedExe);
  const wire = readElectronFuseWire(binaryBuffer);
  if (wire.version !== 1) {
    errors.push(`Expected Electron fuse wire version 1, found ${wire.version}`);
  }

  for (const spec of EXPECTED_HARDENED_FUSES) {
    const actual = wire.values[spec.index];
    if (actual !== spec.expected) {
      errors.push(
        `Fuse ${spec.name} (index ${spec.index}) expected ${String(spec.expected)}, found ${String(actual)}`
      );
    }
  }

  const asarPath = path.join(path.dirname(resolvedExe), 'resources', 'app.asar');
  if (!fs.existsSync(asarPath) || !fs.statSync(asarPath).isFile()) {
    errors.push(`Expected ASAR archive missing alongside executable: ${asarPath}`);
  }

  return {
    ok: errors.length === 0,
    exePath: resolvedExe,
    version: wire.version,
    length: wire.length,
    values: wire.values,
    errors
  };
}

function runCli() {
  const targetArg = process.argv[2] || path.join('dist', 'win-unpacked', 'RJ Auto Metadata.exe');
  const report = verifyElectronBinaryFuses(targetArg);
  if (!report.ok) {
    for (const err of report.errors) {
      console.error(`[FUSES_ERROR] ${err}`);
    }
    process.exit(1);
  }
  const summary = EXPECTED_HARDENED_FUSES.map((s) => `${s.name}=${String(report.values[s.index])}`).join(' ');
  console.log(`[FUSES_OK] exe=${report.exePath} version=${report.version} ${summary}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCli();
}
