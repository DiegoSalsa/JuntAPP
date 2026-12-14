const archiveLimit = 16_000_000;
const worksheetLimit = 8;
const entryLimit = 100;

/** XLSX processing stays on the importing device. Bound both declared and actual ZIP output. */
export async function checkSpreadsheetArchive(file: File) {
  const bytes = await file.arrayBuffer();
  const zip = new DataView(bytes);
  const invalid = () => new Error('El archivo Excel no se puede leer o supera los límites del importador.');
  if (zip.byteLength < 22 || zip.byteLength > 2_000_000) throw invalid();
  let end = zip.byteLength - 22;
  const minimum = Math.max(0, end - 65_535);
  while (end >= minimum && (zip.getUint32(end, true) !== 0x06054b50 ||
    end + 22 + zip.getUint16(end + 20, true) !== zip.byteLength)) end--;
  if (end < minimum || zip.getUint16(end + 4, true) || zip.getUint16(end + 6, true)) throw invalid();

  const count = zip.getUint16(end + 10, true);
  let position = zip.getUint32(end + 16, true);
  if (!count || count > entryLimit || zip.getUint16(end + 8, true) !== count ||
    position + zip.getUint32(end + 12, true) !== end) throw invalid();
  const centralStart = position;
  const names = new Set<string>();
  const decode = new TextDecoder();
  let declared = 0;
  let expanded = 0;
  for (let index = 0; index < count; index++) {
    if (position + 46 > end || zip.getUint32(position, true) !== 0x02014b50) throw invalid();
    const flags = zip.getUint16(position + 8, true);
    const method = zip.getUint16(position + 10, true);
    const compressed = zip.getUint32(position + 20, true);
    const size = zip.getUint32(position + 24, true);
    const nameLength = zip.getUint16(position + 28, true);
    const nameOffset = position + 46;
    const local = zip.getUint32(position + 42, true);
    position += 46 + nameLength + zip.getUint16(position + 30, true) + zip.getUint16(position + 32, true);
    if (position > end || flags & 1 || ![0, 8].includes(method) || local + 30 > centralStart ||
      zip.getUint32(local, true) !== 0x04034b50) throw invalid();
    const name = decode.decode(new Uint8Array(bytes, nameOffset, nameLength));
    if (names.has(name)) throw invalid();
    names.add(name);
    const data = local + 30 + zip.getUint16(local + 26, true) + zip.getUint16(local + 28, true);
    declared += size;
    if (declared > archiveLimit || data + compressed > centralStart) throw invalid();
    if (method === 0) {
      expanded += compressed;
      if (compressed !== size || expanded > archiveLimit) throw invalid();
      continue;
    }
    const raw = new Blob([bytes.slice(data, data + compressed)]);
    const reader = raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    let fileBytes = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        fileBytes += chunk.value.length;
        expanded += chunk.value.length;
        if (fileBytes > size || expanded > archiveLimit) throw invalid();
      }
      if (fileBytes !== size) throw invalid();
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  if (position !== end || !names.has('xl/workbook.xml') ||
    [...names].filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name)).length > worksheetLimit) throw invalid();
}
