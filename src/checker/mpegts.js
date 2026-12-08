/**
 * Multi-packet MPEG-TS sync validator and container magic-byte detector.
 * Never accepts a single 0x47 byte as valid MPEG-TS.
 */

export function hasMpegTsSync(buffer, minPackets = 3) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 188 * (minPackets - 1) + 1) {
    return false;
  }

  // Standard 188-byte MPEG-TS packets: find alignment offset in first 188 bytes
  const maxOffset188 = Math.min(188, buffer.length - 188 * (minPackets - 1));
  for (let offset = 0; offset < maxOffset188; offset += 1) {
    if (buffer[offset] !== 0x47) continue;
    let matched = 1;
    for (let p = 1; p < minPackets; p += 1) {
      const idx = offset + p * 188;
      if (idx < buffer.length && buffer[idx] === 0x47) {
        matched += 1;
      } else {
        break;
      }
    }
    if (matched >= minPackets) return true;
  }

  // 192-byte M2TS packets (4-byte timestamp + 188-byte TS packet starting with 0x47)
  if (buffer.length >= 192 * (minPackets - 1) + 5) {
    const maxOffset192 = Math.min(192, buffer.length - 192 * (minPackets - 1) - 4);
    for (let offset = 0; offset < maxOffset192; offset += 1) {
      if (buffer[offset + 4] !== 0x47) continue;
      let matched = 1;
      for (let p = 1; p < minPackets; p += 1) {
        const idx = offset + p * 192 + 4;
        if (idx < buffer.length && buffer[idx] === 0x47) {
          matched += 1;
        } else {
          break;
        }
      }
      if (matched >= minPackets) return true;
    }
  }

  return false;
}

export function looksLikeTextOrHtml(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
  const sample = buffer.subarray(0, Math.min(512, buffer.length));
  const text = sample.toString('utf8').replace(/^\uFEFF/, '').trimStart();
  const lower = text.toLowerCase();

  if (
    lower.startsWith('<!doctype') ||
    lower.startsWith('<html') ||
    lower.startsWith('<head') ||
    lower.startsWith('<body') ||
    lower.startsWith('<?xml') ||
    lower.startsWith('<error')
  ) {
    return true;
  }

  // Detect JSON error payloads (e.g. {"error":"unauthorized"}), including valid UTF-8 text
  if ((text.startsWith('{') || text.startsWith('[')) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\uFFFD]/.test(text)) {
    return true;
  }

  return false;
}

function hasAdtsAacSync(buffer) {
  if (buffer.length < 14) return false;
  // ADTS sync word: 12 bits of 1s (0xFF, top 4 bits of next byte 0xF0)
  for (let i = 0; i < Math.min(64, buffer.length - 7); i += 1) {
    if (buffer[i] === 0xff && (buffer[i + 1] & 0xf6) === 0xf0) {
      // Frame length is 13 bits spanning bytes 3, 4, 5
      const frameLen =
        ((buffer[i + 3] & 0x03) << 11) |
        (buffer[i + 4] << 3) |
        ((buffer[i + 5] & 0xe0) >> 5);
      if (frameLen >= 7 && i + frameLen + 2 < buffer.length) {
        const next = i + frameLen;
        if (buffer[next] === 0xff && (buffer[next + 1] & 0xf6) === 0xf0) {
          return true;
        }
      }
    }
  }
  return false;
}

function hasIsoBmffMagic(buffer) {
  if (buffer.length < 12) return false;
  const box = buffer.subarray(4, 8).toString('ascii');
  return box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'moov';
}

function hasEbmlMagic(buffer) {
  return buffer.length >= 4 &&
    buffer[0] === 0x1a &&
    buffer[1] === 0x45 &&
    buffer[2] === 0xdf &&
    buffer[3] === 0xa3;
}

function hasFlvMagic(buffer) {
  return buffer.length >= 4 &&
    buffer[0] === 0x46 &&
    buffer[1] === 0x4c &&
    buffer[2] === 0x56 &&
    buffer[3] === 0x01;
}

function hasOggMagic(buffer) {
  return buffer.length >= 4 &&
    buffer[0] === 0x4f &&
    buffer[1] === 0x67 &&
    buffer[2] === 0x67 &&
    buffer[3] === 0x53;
}

function hasId3OrMp3Magic(buffer) {
  if (buffer.length < 4) return false;
  if (buffer[0] === 0x49 && buffer[1] === 0x44 && buffer[2] === 0x33) return true; // ID3
  return false;
}

/**
 * Validates that a bounded media chunk represents real media data
 * by combining container magic signatures, HTTP Content-Type, and text/HTML rejection.
 */
export function detectMediaContainer(buffer, contentType = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { valid: false, container: null, reason: 'Empty media payload' };
  }

  if (looksLikeTextOrHtml(buffer)) {
    return { valid: false, container: null, reason: 'Text/HTML/JSON payload returned instead of media' };
  }

  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html') || ct.includes('application/json') || ct.includes('text/plain')) {
    return { valid: false, container: null, reason: `Non-media Content-Type: ${contentType}` };
  }

  if (hasMpegTsSync(buffer, 3)) {
    return { valid: true, container: 'mpegts' };
  }
  if (hasIsoBmffMagic(buffer)) {
    return { valid: true, container: 'mp4' };
  }
  if (hasEbmlMagic(buffer)) {
    return { valid: true, container: 'matroska' };
  }
  if (hasFlvMagic(buffer)) {
    return { valid: true, container: 'flv' };
  }
  if (hasOggMagic(buffer)) {
    return { valid: true, container: 'ogg' };
  }
  if (hasAdtsAacSync(buffer)) {
    return { valid: true, container: 'adts_aac' };
  }
  if (hasId3OrMp3Magic(buffer)) {
    return { valid: true, container: 'mp3' };
  }

  return { valid: false, container: null, reason: 'Unrecognized media container signature' };
}
