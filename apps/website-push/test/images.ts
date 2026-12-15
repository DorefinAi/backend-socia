// Tiny made-up images for the tests: real structure, no picture worth looking at
const seg = (marker: number, data: Buffer) => Buffer.concat([Buffer.from([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 0xff]), data]);

/** EXIF with an orientation and a piece of text standing in for a GPS position */
const exif = (orientation: number) =>
  Buffer.concat([
    Buffer.from("Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0", "latin1"),
    Buffer.from([orientation, 0, 0, 0, 0, 0, 0]),
    Buffer.from("GPS-SECRET"),
  ]);

export function jpeg(width = 1200, height = 800, orientation = 0): Buffer {
  const frame = Buffer.from([8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...(orientation ? [seg(0xe1, exif(orientation))] : []),
    seg(0xfe, Buffer.from("COMMENT-SECRET")),
    seg(0xc0, frame),
    seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0])),
    Buffer.from([0x12, 0xff, 0x00, 0xff, 0xd0, 0x34]), // compressed data with a stuffed byte and a restart marker
    Buffer.from([0xff, 0xd9]),
    Buffer.from("TRAILING-SECRET"),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  return Buffer.concat([head, data, Buffer.alloc(4)]); // the checksum is not read by our code
}

export function png(width = 900, height = 1600): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from("Author\0TEXT-SECRET")),
    chunk("IDAT", Buffer.from([1, 2, 3])),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
