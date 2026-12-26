export type ZipEntry = {
  name: string;
  blob: Blob;
};

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);
  const time = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { time, dosDate };
}

function deduplicateName(rawName: string, used: Set<string>): string {
  const safeName = rawName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim() || "audio.mp3";
  const key = safeName.toLowerCase();
  if (!used.has(key)) {
    used.add(key);
    return safeName;
  }
  const dot = safeName.lastIndexOf(".");
  const base = dot > 0 ? safeName.slice(0, dot) : safeName;
  const ext = dot > 0 ? safeName.slice(dot) : "";
  let index = 2;
  while (index < 1000) {
    const candidate = `${base} (${index})${ext}`;
    const candidateKey = candidate.toLowerCase();
    if (!used.has(candidateKey)) {
      used.add(candidateKey);
      return candidate;
    }
    index += 1;
  }
  const fallback = `${base}_${Date.now()}${ext}`;
  used.add(fallback.toLowerCase());
  return fallback;
}

/**
 * Pack multiple Blobs into a single uncompressed (STORE) ZIP archive in memory.
 * Zero external dependencies and ideal for already-compressed audio (MP3/OGG) or fast WAV bundling.
 */
export async function buildZipBlob(entries: ZipEntry[]): Promise<Blob> {
  const encoder = new TextEncoder();
  const { time, dosDate } = dosDateTime(new Date());
  const usedNames = new Set<string>();

  const parts: BlobPart[] = [];
  const centralRecords: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const fileName = deduplicateName(entry.name, usedNames);
    const nameBytes = encoder.encode(fileName);
    const rawBuffer = await entry.blob.arrayBuffer();
    const data = new Uint8Array(rawBuffer);
    const checksum = crc32(data);
    const size = data.byteLength;

    // Local file header (30 bytes + filename)
    const local = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true); // Local file header signature
    localView.setUint16(4, 20, true); // Version needed to extract (2.0)
    localView.setUint16(6, 0x0800, true); // General purpose bit flag (UTF-8)
    localView.setUint16(8, 0, true); // Compression method: STORE
    localView.setUint16(10, time, true);
    localView.setUint16(12, dosDate, true);
    localView.setUint32(14, checksum, true);
    localView.setUint32(18, size, true); // Compressed size
    localView.setUint32(22, size, true); // Uncompressed size
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true); // Extra field length
    local.set(nameBytes, 30);

    parts.push(local, data);

    // Central directory header (46 bytes + filename)
    const central = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true); // Central directory signature
    centralView.setUint16(4, 20, true); // Version made by
    centralView.setUint16(6, 20, true); // Version needed to extract
    centralView.setUint16(8, 0x0800, true); // UTF-8 flag
    centralView.setUint16(10, 0, true); // Compression method: STORE
    centralView.setUint16(12, time, true);
    centralView.setUint16(14, dosDate, true);
    centralView.setUint32(16, checksum, true);
    centralView.setUint32(20, size, true);
    centralView.setUint32(24, size, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true); // Extra field length
    centralView.setUint16(32, 0, true); // File comment length
    centralView.setUint16(34, 0, true); // Disk number start
    centralView.setUint16(36, 0, true); // Internal file attributes
    centralView.setUint32(38, 0, true); // External file attributes
    centralView.setUint32(42, offset, true); // Relative offset of local header
    central.set(nameBytes, 46);
    centralRecords.push(central);

    offset += local.byteLength + size;
  }

  let centralSize = 0;
  for (const record of centralRecords) {
    parts.push(record);
    centralSize += record.byteLength;
  }

  // End of central directory record (22 bytes)
  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true); // EOCD signature
  eocdView.setUint16(4, 0, true); // Disk number
  eocdView.setUint16(6, 0, true); // Disk where central directory starts
  eocdView.setUint16(8, centralRecords.length, true);
  eocdView.setUint16(10, centralRecords.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);
  eocdView.setUint16(20, 0, true); // Comment length
  parts.push(eocd);

  return new Blob(parts, { type: "application/zip" });
}