/* ============================================================
 * bz · Anki 包内的最小 protobuf 读取（review/apkg-proto.ts，纯函数）
 *
 * 只读三处：包根 `meta` 的版本号、schema 18 里 note type 的 kind、
 * （暂不支持 v3 包时用于识别）媒体清单。字段号与线型由 wire format
 * 自己带，不需要 proto 生成器，也不需要运行时依赖。
 *
 * 不认识的字段按线型跳过——新版 Anki 加字段不该让旧读取器直接报错。
 * ============================================================ */

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LENGTH = 2;
const WIRE_FIXED32 = 5;
const VARINT_MAX = 10;

export interface ProtoField {
  number: number;
  /** varint 值；非 varint 字段为 0 */
  value: number;
  /** length-delimited 字段的字节；其它字段为空 */
  bytes: Uint8Array;
}

function readVarint(data: Uint8Array, at: number): { value: number; end: number } {
  let value = 0;
  let scale = 1;
  let index = at;
  for (let i = 0; i < VARINT_MAX && index < data.length; i++) {
    const byte = data[index];
    value += (byte & 0x7f) * scale;
    index += 1;
    if ((byte & 0x80) === 0) return { value, end: index };
    scale *= 128;
  }
  throw new Error('Malformed protobuf varint');
}

/** 逐字段读一条 protobuf 消息；固定宽度字段跳过，不保留。 */
export function readProtoFields(data: Uint8Array): ProtoField[] {
  const out: ProtoField[] = [];
  let at = 0;
  while (at < data.length) {
    const tag = readVarint(data, at);
    at = tag.end;
    const fieldNumber = Math.floor(tag.value / 8);
    const wire = tag.value % 8;
    if (wire === WIRE_VARINT) {
      const value = readVarint(data, at);
      out.push({ number: fieldNumber, value: value.value, bytes: new Uint8Array() });
      at = value.end;
      continue;
    }
    if (wire === WIRE_LENGTH) {
      const length = readVarint(data, at);
      at = length.end;
      const end = at + length.value;
      if (end > data.length) throw new Error('Malformed protobuf length');
      out.push({ number: fieldNumber, value: 0, bytes: data.subarray(at, end) });
      at = end;
      continue;
    }
    if (wire === WIRE_FIXED64) {
      at += 8;
    } else if (wire === WIRE_FIXED32) {
      at += 4;
    } else {
      throw new Error(`Unsupported protobuf wire type ${wire}`);
    }
    if (at > data.length) throw new Error('Malformed protobuf fixed field');
    out.push({ number: fieldNumber, value: 0, bytes: new Uint8Array() });
  }
  return out;
}

export function protoVarint(data: Uint8Array, field: number): number | null {
  for (const f of readProtoFields(data)) {
    if (f.number === field) return f.value;
  }
  return null;
}

export function protoBytes(data: Uint8Array, field: number): Uint8Array | null {
  for (const f of readProtoFields(data)) {
    if (f.number === field) return f.bytes;
  }
  return null;
}

export function protoString(data: Uint8Array, field: number): string {
  const bytes = protoBytes(data, field);
  return bytes ? new TextDecoder().decode(bytes) : '';
}

export function protoRepeatedBytes(data: Uint8Array, field: number): Uint8Array[] {
  return readProtoFields(data)
    .filter((f) => f.number === field)
    .map((f) => f.bytes);
}
