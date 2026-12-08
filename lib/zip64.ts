const endOfCentralDirectorySignature = 0x06054b50
const zip64LocatorSignature = 0x07064b50
const centralDirectoryHeaderSignature = 0x02014b50
const zip64ExtraFieldId = 0x0001
const uint32Max = 0xffffffff

function findEndOfCentralDirectory(data: Uint8Array, view: DataView) {
  const searchStart = Math.max(0, data.byteLength - 22 - 0xffff)
  for (let offset = data.byteLength - 22; offset >= searchStart; offset -= 1) {
    if (view.getUint32(offset, true) === endOfCentralDirectorySignature) return offset
  }
  throw new Error("El archivo ZIP está dañado: no se encontró el directorio central.")
}

function readZip64Uint32(
  view: DataView,
  offset: number,
  extraEnd: number,
  description: string,
) {
  if (offset + 8 > extraEnd) {
    throw new Error(`El archivo ZIP está dañado: falta el tamaño ZIP64 de ${description}.`)
  }
  const value = view.getBigUint64(offset, true)
  if (value > BigInt(uint32Max)) {
    throw new Error(`El archivo ZIP contiene ${description} de más de 4 GB, un tamaño no admitido.`)
  }
  return Number(value)
}

export function normalizeZip64EntryHeaders(data: Uint8Array) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const endOffset = findEndOfCentralDirectory(data, view)
  const entryCount = view.getUint16(endOffset + 10, true)
  const centralDirectoryOffset = view.getUint32(endOffset + 16, true)

  if (
    entryCount === 0xffff ||
    centralDirectoryOffset === uint32Max ||
    (endOffset >= 20 && view.getUint32(endOffset - 20, true) === zip64LocatorSignature)
  ) {
    return data
  }

  let offset = centralDirectoryOffset
  let normalized: Uint8Array | undefined
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > data.byteLength || view.getUint32(offset, true) !== centralDirectoryHeaderSignature) {
      throw new Error("El archivo ZIP está dañado: hay una entrada inválida en el directorio central.")
    }

    const compressedSize = view.getUint32(offset + 20, true)
    const uncompressedSize = view.getUint32(offset + 24, true)
    const localHeaderOffset = view.getUint32(offset + 42, true)
    const filenameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const extraStart = offset + 46 + filenameLength
    const extraEnd = extraStart + extraLength
    const nextEntryOffset = extraEnd + commentLength
    if (nextEntryOffset > data.byteLength) {
      throw new Error("El archivo ZIP está dañado: una entrada excede el directorio central.")
    }

    const needsZip64 =
      compressedSize === uint32Max ||
      uncompressedSize === uint32Max ||
      localHeaderOffset === uint32Max
    if (needsZip64) {
      let extraOffset = extraStart
      let zip64DataOffset: number | undefined
      let zip64DataEnd = 0
      while (extraOffset + 4 <= extraEnd) {
        const fieldId = view.getUint16(extraOffset, true)
        const fieldLength = view.getUint16(extraOffset + 2, true)
        const fieldDataOffset = extraOffset + 4
        const fieldEnd = fieldDataOffset + fieldLength
        if (fieldEnd > extraEnd) {
          throw new Error("El archivo ZIP está dañado: hay un campo adicional truncado.")
        }
        if (fieldId === zip64ExtraFieldId) {
          zip64DataOffset = fieldDataOffset
          zip64DataEnd = fieldEnd
          break
        }
        extraOffset = fieldEnd
      }
      if (zip64DataOffset === undefined) {
        throw new Error("El archivo ZIP está dañado: faltan los tamaños ZIP64 de una entrada.")
      }

      let valueOffset = zip64DataOffset
      const actualSizes: { compressed?: number; uncompressed?: number; localHeader?: number } = {}
      if (uncompressedSize === uint32Max) {
        actualSizes.uncompressed = readZip64Uint32(view, valueOffset, zip64DataEnd, "descomprimido")
        valueOffset += 8
      }
      if (compressedSize === uint32Max) {
        actualSizes.compressed = readZip64Uint32(view, valueOffset, zip64DataEnd, "comprimido")
        valueOffset += 8
      }
      if (localHeaderOffset === uint32Max) {
        actualSizes.localHeader = readZip64Uint32(view, valueOffset, zip64DataEnd, "la posición del archivo")
      }

      normalized ??= data.slice()
      const normalizedView = new DataView(normalized.buffer, normalized.byteOffset, normalized.byteLength)
      if (actualSizes.compressed !== undefined) normalizedView.setUint32(offset + 20, actualSizes.compressed, true)
      if (actualSizes.uncompressed !== undefined) normalizedView.setUint32(offset + 24, actualSizes.uncompressed, true)
      if (actualSizes.localHeader !== undefined) normalizedView.setUint32(offset + 42, actualSizes.localHeader, true)
    }
    offset = nextEntryOffset
  }

  return normalized ?? data
}
