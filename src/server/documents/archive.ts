const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const END_RECORD_SIZE = 22;
const ENTRY_HEADER_SIZE = 46;
const MAX_COMMENT_SIZE = 0xffff;

export interface ZipSummary {
  entryCount: number;
  /** Uncompressed size claimed by the archive headers, not verified. */
  declaredUncompressedBytes: number;
}

/**
 * Reads entry count and declared sizes from a ZIP central directory
 * without decompressing anything.
 *
 * @returns Null when the archive structure is invalid or uses ZIP64.
 */
export function summarizeZip(
  bytes: Uint8Array,
  maxEntries: number,
): ZipSummary | null {
  if (bytes.length < END_RECORD_SIZE) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const searchStart = Math.max(
    0,
    bytes.length - END_RECORD_SIZE - MAX_COMMENT_SIZE,
  );

  let endRecord = -1;

  for (let index = bytes.length - END_RECORD_SIZE; index >= searchStart; index -= 1) {
    if (view.getUint32(index, true) === END_OF_CENTRAL_DIRECTORY) {
      endRecord = index;
      break;
    }
  }

  if (endRecord === -1) {
    return null;
  }

  const entryCount = view.getUint16(endRecord + 10, true);
  const directorySize = view.getUint32(endRecord + 12, true);
  const directoryOffset = view.getUint32(endRecord + 16, true);

  if (entryCount === 0xffff) {
    return null; // ZIP64 is not supported
  }

  if (entryCount > maxEntries) {
    return { entryCount, declaredUncompressedBytes: 0 }; // caller rejects
  }

  if (directoryOffset + directorySize > bytes.length) {
    return null;
  }

  let position = directoryOffset;
  let declaredUncompressedBytes = 0;

  for (let entry = 0; entry < entryCount; entry += 1) {
    if (
      position + ENTRY_HEADER_SIZE > bytes.length ||
      view.getUint32(position, true) !== CENTRAL_DIRECTORY_ENTRY
    ) {
      return null;
    }

    declaredUncompressedBytes += view.getUint32(position + 24, true);
    position +=
      ENTRY_HEADER_SIZE +
      view.getUint16(position + 28, true) +
      view.getUint16(position + 30, true) +
      view.getUint16(position + 32, true);
  }

  return { entryCount, declaredUncompressedBytes };
}
