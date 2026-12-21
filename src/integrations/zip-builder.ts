import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';

function addDirectoryToZip(zip: JSZip, dir: string, prefix: string): void {
  const dirStat = fs.statSync(dir);
  zip.file(`${prefix}/`, '', {
    dir: true,
    date: dirStat.mtime,
    unixPermissions: 0o040755,
  });

  const items = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const item of items) {
    if (
      item.name === '.DS_Store' ||
      item.name === '__MACOSX' ||
      item.name === '.git'
    ) {
      continue;
    }
    const fullPath = path.join(dir, item.name);
    const zipPath = `${prefix}/${item.name}`;
    if (item.isDirectory()) {
      addDirectoryToZip(zip, fullPath, zipPath);
    } else if (item.isFile()) {
      const fileStat = fs.statSync(fullPath);
      const data = fs.readFileSync(fullPath);
      zip.file(zipPath, data, {
        binary: true,
        createFolders: false,
        date: fileStat.mtime,
        unixPermissions: 0o100644,
      });
    }
  }
}

export async function buildDirectoryZipBuffer(
  sourceDir: string,
  rootFolderName: string
): Promise<Buffer> {
  const zip = new JSZip();
  addDirectoryToZip(zip, sourceDir, rootFolderName);

  const zipBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    platform: 'UNIX',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  if (
    zipBuffer.length < 22 ||
    zipBuffer[0] !== 0x50 ||
    zipBuffer[1] !== 0x4b ||
    zipBuffer[2] !== 0x03 ||
    zipBuffer[3] !== 0x04
  ) {
    throw new Error('Generated archive failed PKZIP header validation.');
  }

  return zipBuffer;
}

export async function writeDirectoryZipFile(
  sourceDir: string,
  rootFolderName: string,
  outputZipPath: string
): Promise<Buffer> {
  return writeDirectoryZipFiles(sourceDir, rootFolderName, [outputZipPath]);
}

export async function writeDirectoryZipFiles(
  sourceDir: string,
  rootFolderName: string,
  outputZipPaths: string[]
): Promise<Buffer> {
  const zipBuffer = await buildDirectoryZipBuffer(sourceDir, rootFolderName);
  for (const outputZipPath of outputZipPaths) {
    const outDir = path.dirname(outputZipPath);
    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }
    fs.writeFileSync(outputZipPath, zipBuffer);
  }
  return zipBuffer;
}

function addFilesOnlyToZip(zip: JSZip, dir: string, prefix: string): number {
  let count = 0;
  const items = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const item of items) {
    if (
      item.name === '.DS_Store' ||
      item.name === '__MACOSX' ||
      item.name === '.git' ||
      item.name === 'Thumbs.db'
    ) {
      continue;
    }
    const fullPath = path.join(dir, item.name);
    const zipPath = prefix ? `${prefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      count += addFilesOnlyToZip(zip, fullPath, zipPath);
    } else if (item.isFile()) {
      const fileStat = fs.statSync(fullPath);
      const data = fs.readFileSync(fullPath);
      zip.file(zipPath, data, {
        binary: true,
        createFolders: false,
        date: fileStat.mtime,
        dosPermissions: 0x20, // Standard DOS archive attribute expected by Windows Explorer
      });
      count++;
    }
  }
  return count;
}

/**
 * Normalizes PKZIP version-needed-to-extract fields to 2.0 (0x0014) for DEFLATE (method 8)
 * entries in both Local File Headers and Central Directory headers. JSZip emits 1.0 (0x000A)
 * by default, which strict Windows Explorer extractors can reject as empty/invalid.
 */
function normalizePkzipDeflateVersions(zipBuffer: Buffer): Buffer {
  const out = Buffer.from(zipBuffer);
  // Locate End of Central Directory (EOCD) record signature 0x06054b50
  const minEocd = Math.max(0, out.length - 65557);
  let eocdOffset = -1;
  for (let i = out.length - 22; i >= minEocd; i--) {
    if (
      out[i] === 0x50 &&
      out[i + 1] === 0x4b &&
      out[i + 2] === 0x05 &&
      out[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) return out;

  const cdEntries = out.readUInt16LE(eocdOffset + 10);
  const cdOffset = out.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;

  for (let e = 0; e < cdEntries && pos + 46 <= eocdOffset; e++) {
    if (
      out[pos] !== 0x50 ||
      out[pos + 1] !== 0x4b ||
      out[pos + 2] !== 0x01 ||
      out[pos + 3] !== 0x02
    ) {
      break;
    }
    const cdVersionNeeded = out.readUInt16LE(pos + 6);
    const cdMethod = out.readUInt16LE(pos + 10);
    const lfhOffset = out.readUInt32LE(pos + 42);
    const nameLen = out.readUInt16LE(pos + 28);
    const extraLen = out.readUInt16LE(pos + 30);
    const commentLen = out.readUInt16LE(pos + 32);

    if (cdMethod === 8 && cdVersionNeeded < 20) {
      out.writeUInt16LE(20, pos + 6);
    }
    if (
      lfhOffset + 30 <= cdOffset &&
      out[lfhOffset] === 0x50 &&
      out[lfhOffset + 1] === 0x4b &&
      out[lfhOffset + 2] === 0x03 &&
      out[lfhOffset + 3] === 0x04
    ) {
      const lfhVersionNeeded = out.readUInt16LE(lfhOffset + 4);
      const lfhMethod = out.readUInt16LE(lfhOffset + 8);
      if (lfhMethod === 8 && lfhVersionNeeded < 20) {
        out.writeUInt16LE(20, lfhOffset + 4);
      }
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return out;
}

/**
 * Generates a DOS-platform PKZIP 2.0 archive containing only file entries (no explicit
 * empty directory entries or UNIX permission bits) for maximum compatibility with
 * Windows Explorer's built-in extractor, macOS Archive Utility, and Linux unzip.
 */
export async function buildWindowsCompatibleZipBuffer(
  sourceDir: string,
  rootFolderName: string
): Promise<Buffer> {
  const zip = new JSZip();
  const fileCount = addFilesOnlyToZip(zip, sourceDir, rootFolderName);
  if (fileCount === 0) {
    throw new Error('Cannot create archive: source directory contains no files.');
  }

  const rawBuffer = await zip.generateAsync({
    type: 'nodebuffer',
    platform: 'DOS',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    streamFiles: false,
  });

  const zipBuffer = normalizePkzipDeflateVersions(rawBuffer);

  if (
    zipBuffer.length < 22 ||
    zipBuffer[0] !== 0x50 ||
    zipBuffer[1] !== 0x4b ||
    zipBuffer[2] !== 0x03 ||
    zipBuffer[3] !== 0x04
  ) {
    throw new Error('Generated archive failed PKZIP header validation.');
  }

  return zipBuffer;
}

export async function writeWindowsCompatibleZipFiles(
  sourceDir: string,
  rootFolderName: string,
  outputZipPaths: string[]
): Promise<Buffer> {
  const zipBuffer = await buildWindowsCompatibleZipBuffer(sourceDir, rootFolderName);
  for (const outputZipPath of outputZipPaths) {
    const outDir = path.dirname(outputZipPath);
    if (!fs.existsSync(outDir)) {
      fs.mkdirSync(outDir, { recursive: true });
    }
    fs.writeFileSync(outputZipPath, zipBuffer);
  }
  return zipBuffer;
}

