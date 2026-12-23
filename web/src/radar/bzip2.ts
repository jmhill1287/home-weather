// Minimal bzip2 decompressor for Level 3 radar products, checked against each
// block's CRC. Follows the reference decoder (bzip2's decompress.c): Huffman/MTF
// stage, inverse Burrows–Wheeler transform, then the final run-length decode.
// Written here because the small npm packages either need Node's Buffer or
// mis-decode the first byte of these files.

const BLOCK_MAGIC_HI = 0x314159;
const BLOCK_MAGIC_LO = 0x265359;
const END_MAGIC_HI = 0x177245;
const END_MAGIC_LO = 0x385090;
const MAX_CODE_LEN = 20;
const GROUP_SIZE = 50;
/** codes this short, nearly all of them, are looked up in one step instead of read bit by bit */
const FAST_BITS = 10;

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    t[i] = c;
  }
  return t;
})();

// Kept between files: a scan has several blocks and a live sweep dozens, and setting aside
// fresh megabytes for each took longer than the decoding
let tt = new Uint32Array(0);
let out = new Uint8Array(0);
const fast = Array.from({ length: 6 }, () => new Uint16Array(1 << FAST_BITS));

/** A Huffman table: the last code of each length (-1 for none), and how to turn a code into a symbol */
interface Codes {
  limit: Int32Array;
  base: Int32Array;
  perm: Int32Array;
}

/** Canonical decode tables from each symbol's code length; also fills the quick lookup, as symbol << 5 | length. */
function buildCodes(lengths: Uint8Array, lookup: Uint16Array): Codes {
  const limit = new Int32Array(MAX_CODE_LEN + 2).fill(-1);
  const base = new Int32Array(MAX_CODE_LEN + 2);
  const perm = new Int32Array(lengths.length);
  lookup.fill(0);
  let code = 0;
  let index = 0;
  for (let len = 1; len <= MAX_CODE_LEN; len++) {
    base[len] = code - index;
    for (let s = 0; s < lengths.length; s++) {
      if (lengths[s] !== len) continue;
      perm[index++] = s;
      if (len <= FAST_BITS) lookup.fill((s << 5) | len, code << (FAST_BITS - len), (code + 1) << (FAST_BITS - len));
      limit[len] = code++;
    }
    code <<= 1;
  }
  return { limit, base, perm };
}

export function bunzip2(data: Uint8Array): Uint8Array {
  if (data[0] !== 0x42 || data[1] !== 0x5a || data[2] !== 0x68) throw new Error('Not bzip2 data');
  const level = data[3] - 0x30;
  if (level < 1 || level > 9) throw new Error('Bad bzip2 block size');
  const blockMax = level * 100_000;
  if (tt.length < blockMax) tt = new Uint32Array(blockMax);
  let outLen = 0;

  // bits not yet used, most significant first
  let buf = 0;
  let count = 0;
  let pos = 4;
  /** read up to 24 bits */
  const read = (n: number) => {
    while (count < n) {
      buf = (buf << 8) | (data[pos++] ?? 0);
      count += 8;
    }
    count -= n;
    return (buf >>> count) & ((1 << n) - 1);
  };

  for (;;) {
    const hi = read(24);
    const lo = read(24);
    if (hi === END_MAGIC_HI && lo === END_MAGIC_LO) break;
    if (hi !== BLOCK_MAGIC_HI || lo !== BLOCK_MAGIC_LO) throw new Error('Bad bzip2 block header');
    const expectedCrc = (read(16) << 16) | read(16);
    if (read(1)) throw new Error('Randomized bzip2 blocks are not supported');
    const origPtr = read(24);

    // symbols in use, which also start out as the move-to-front list
    const mtf = new Uint8Array(256);
    let nInUse = 0;
    const used16 = read(16);
    for (let i = 0; i < 16; i++) {
      if (used16 & (0x8000 >> i)) {
        const used = read(16);
        for (let j = 0; j < 16; j++) if (used & (0x8000 >> j)) mtf[nInUse++] = i * 16 + j;
      }
    }
    if (!nInUse) throw new Error('Empty bzip2 symbol map');
    const EOB = nInUse + 1;

    // Huffman tables and selectors
    const nGroups = read(3);
    if (nGroups < 2 || nGroups > 6) throw new Error('Bad bzip2 group count');
    const nSelectors = read(15);
    if (!nSelectors) throw new Error('No bzip2 selectors');
    const mtfGroups = [0, 1, 2, 3, 4, 5];
    const selectors = new Uint8Array(nSelectors);
    for (let i = 0; i < nSelectors; i++) {
      let j = 0;
      while (read(1)) if (++j >= nGroups) throw new Error('Bad bzip2 selector');
      const v = mtfGroups[j];
      for (; j > 0; j--) mtfGroups[j] = mtfGroups[j - 1];
      mtfGroups[0] = v;
      selectors[i] = v;
    }
    const codes: Codes[] = [];
    for (let t = 0; t < nGroups; t++) {
      const lengths = new Uint8Array(nInUse + 2);
      let curr = read(5);
      for (let s = 0; s < lengths.length; s++) {
        for (;;) {
          if (curr < 1 || curr > MAX_CODE_LEN) throw new Error('Bad bzip2 code length');
          if (!read(1)) break;
          curr += read(1) ? -1 : 1;
        }
        lengths[s] = curr;
      }
      codes.push(buildCodes(lengths, fast[t]));
    }

    // MTF / run-length symbols into tt (low byte = output symbol)
    const counts = new Int32Array(256);
    let n = 0;
    let runLength = 0;
    let runWeight = 1;
    let done = false;
    for (let group = 0; !done; group++) {
      if (group >= nSelectors) throw new Error('bzip2 selectors ran out');
      const lookup = fast[selectors[group]];
      const { limit, base, perm } = codes[selectors[group]];
      for (let k = 0; k < GROUP_SIZE; k++) {
        while (count < MAX_CODE_LEN) {
          buf = (buf << 8) | (data[pos++] ?? 0);
          count += 8;
        }
        let sym: number;
        const quick = lookup[(buf >>> (count - FAST_BITS)) & ((1 << FAST_BITS) - 1)];
        if (quick) {
          count -= quick & 31;
          sym = quick >> 5;
        } else {
          let len = FAST_BITS + 1;
          let code = (buf >>> (count - len)) & ((1 << len) - 1);
          while (code > limit[len]) {
            if (++len > MAX_CODE_LEN) throw new Error('Bad bzip2 Huffman code');
            code = (buf >>> (count - len)) & ((1 << len) - 1);
          }
          count -= len;
          sym = perm[code - base[len]];
        }

        if (sym <= 1) {
          // RUNA / RUNB: bijective base-2 run length of the front symbol
          runLength += (sym + 1) * runWeight;
          runWeight <<= 1;
          if (runLength > blockMax) throw new Error('bzip2 block overflow');
          continue;
        }
        if (runLength) {
          const front = mtf[0];
          const end = n + runLength;
          if (end > blockMax) throw new Error('bzip2 block overflow');
          counts[front] += runLength;
          while (n < end) tt[n++] = front;
          runLength = 0;
          runWeight = 1;
        }
        if (sym === EOB) {
          done = true;
          break;
        }
        // move-to-front
        let i = sym - 1;
        const v = mtf[i];
        if (i < 16) for (; i > 0; i--) mtf[i] = mtf[i - 1];
        else mtf.copyWithin(1, 0, i);
        mtf[0] = v;
        if (n >= blockMax) throw new Error('bzip2 block overflow');
        counts[v]++;
        tt[n++] = v;
      }
    }
    if (origPtr >= n) throw new Error('Bad bzip2 origin pointer');

    // inverse BWT: link each position to the next in the original order
    let sum = 0;
    for (let c = 0; c < 256; c++) {
      const k = counts[c];
      counts[c] = sum;
      sum += k;
    }
    for (let i = 0; i < n; i++) tt[counts[tt[i] & 0xff]++] |= i << 8;

    // follow the links, undoing the run lengths: four equal bytes are followed by a repeat count
    let p = tt[origPtr] >>> 8;
    let crc = -1;
    let last = -1;
    let run = 0;
    for (let i = 0; i < n; i++) {
      const v = tt[p];
      p = v >>> 8;
      const c = v & 0xff;
      if (outLen + 256 > out.length) {
        const grown = new Uint8Array(Math.max(out.length * 2, 1 << 20));
        grown.set(out.subarray(0, outLen));
        out = grown;
      }
      if (run === 4) {
        for (let r = 0; r < c; r++) {
          out[outLen++] = last;
          crc = (crc << 8) ^ CRC_TABLE[(crc >>> 24) ^ last];
        }
        last = -1;
        run = 0;
        continue;
      }
      out[outLen++] = c;
      crc = (crc << 8) ^ CRC_TABLE[(crc >>> 24) ^ c];
      if (c === last) run++;
      else {
        last = c;
        run = 1;
      }
    }
    if (~crc !== expectedCrc) throw new Error('bzip2 block CRC mismatch');
  }
  return out.slice(0, outLen);
}
