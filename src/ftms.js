/* Nami · décodage FTMS (pur, sans DOM)
   Extrait tel quel de la console du 12/06 (index.html) pour être partagé
   par la console, le moteur et les tests de replay.

   UUID en forme 128 bits canonique : Chrome accepte aussi les formes
   courtes (0x1826), mais Bluefy (iPad) rejette ces dernières. */
export const UUID16 = n => `0000${n.toString(16).padStart(4, '0')}-0000-1000-8000-00805f9b34fb`;
export const SVC_FTMS = UUID16(0x1826), CHR_ROWER = UUID16(0x2ad1);
export const SVC_HR = UUID16(0x180d), CHR_HRM = UUID16(0x2a37);

/* Rower Data (0x2AD1) — spec FTMS v1.0 §4.8. Piège : bit 0 « More Data »
   en logique inversée (bit0 = 0 → Stroke Rate + Stroke Count PRÉSENTS). */
export function parseRowerData(dv) {
  if (dv.byteLength < 2) return { error: 'frame_too_short', byteLength: dv.byteLength };
  const flags = dv.getUint16(0, true); let o = 2; const d = {};
  try {
    if (!(flags & 0x0001)) { d.strokeRate = dv.getUint8(o) / 2; o += 1;
                             d.strokeCount = dv.getUint16(o, true); o += 2; }
    if (flags & 0x0002) { d.avgStrokeRate = dv.getUint8(o) / 2; o += 1; }
    if (flags & 0x0004) { d.totalDistance = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getUint8(o + 2) << 16); o += 3; }
    if (flags & 0x0008) { d.instPace = dv.getUint16(o, true); o += 2; }   // s / 500 m
    if (flags & 0x0010) { d.avgPace = dv.getUint16(o, true); o += 2; }
    if (flags & 0x0020) { d.instPower = dv.getInt16(o, true); o += 2; }
    if (flags & 0x0040) { d.avgPower = dv.getInt16(o, true); o += 2; }
    if (flags & 0x0080) { d.resistance = dv.getInt16(o, true); o += 2; }
    if (flags & 0x0100) { d.totalEnergy = dv.getUint16(o, true);
                          d.energyPerHour = dv.getUint16(o + 2, true);
                          d.energyPerMin = dv.getUint8(o + 4); o += 5; }
    if (flags & 0x0200) { d.heartRate = dv.getUint8(o); o += 1; }
    if (flags & 0x0400) { d.met = dv.getUint8(o) / 10; o += 1; }
    if (flags & 0x0800) { d.elapsedTime = dv.getUint16(o, true); o += 2; }
    if (flags & 0x1000) { d.remainingTime = dv.getUint16(o, true); o += 2; }
  } catch (e) {
    return { flags, fields: d, bytesRead: o, byteLength: dv.byteLength, truncated: true, lengthMismatch: true };
  }
  return { flags, fields: d, bytesRead: o, byteLength: dv.byteLength, lengthMismatch: o !== dv.byteLength };
}

/* Encodeur — utilisé par le simulateur et les sessions synthétiques
   (les trames simulées repassent par le décodeur réel). */
export function encodeRowerData(f) {
  const buf = new ArrayBuffer(30), dv = new DataView(buf); let flags = 0, o = 2;
  if (f.strokeRate !== undefined) { dv.setUint8(o, Math.round(f.strokeRate * 2)); o += 1;
                                    dv.setUint16(o, f.strokeCount & 0xFFFF, true); o += 2; }
  else flags |= 0x0001;
  if (f.totalDistance !== undefined) { flags |= 0x0004;
    dv.setUint8(o, f.totalDistance & 0xFF); dv.setUint8(o + 1, (f.totalDistance >> 8) & 0xFF);
    dv.setUint8(o + 2, (f.totalDistance >> 16) & 0xFF); o += 3; }
  if (f.instPace !== undefined) { flags |= 0x0008; dv.setUint16(o, f.instPace, true); o += 2; }
  if (f.instPower !== undefined) { flags |= 0x0020; dv.setInt16(o, f.instPower, true); o += 2; }
  if (f.elapsedTime !== undefined) { flags |= 0x0800; dv.setUint16(o, f.elapsedTime, true); o += 2; }
  dv.setUint16(0, flags, true);
  return new DataView(buf.slice(0, o));
}

/* Heart Rate Measurement (0x2A37) */
export function parseHeartRate(dv) {
  const flags = dv.getUint8(0); let o = 1; const d = {};
  d.bpm = (flags & 0x01) ? dv.getUint16(o, true) : dv.getUint8(o); o += (flags & 0x01) ? 2 : 1;
  if (flags & 0x08) { d.energy = dv.getUint16(o, true); o += 2; }
  if (flags & 0x10) { d.rr = []; while (o + 1 < dv.byteLength) { d.rr.push(Math.round(dv.getUint16(o, true) / 1.024)); o += 2; } } // ms
  return d;
}

export const hex = dv => { const a = []; for (let i = 0; i < dv.byteLength; i++) a.push(dv.getUint8(i).toString(16).padStart(2, '0')); return a.join(' '); };
export const hexVersDataView = h => new DataView(Uint8Array.from(h.split(' '), x => parseInt(x, 16)).buffer);
