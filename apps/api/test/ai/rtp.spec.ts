import { RtpReceiver, RtpSender, buildRtp, parseRtp } from '../../src/ai/media/rtp';

const pkt = (seq: number, ssrc = 0x11223344, pt = 118, payload = Buffer.alloc(640, seq & 0xff)) => buildRtp({ payloadType: pt, marker: false, seq, timestamp: seq * 320, ssrc, payload });

describe('RTP framing', () => {
  it('builds and parses a packet', () => {
    const p = parseRtp(buildRtp({ payloadType: 97, marker: true, seq: 65535, timestamp: 4294967295, ssrc: 7, payload: Buffer.from([1, 2, 3]) }))!;
    expect(p).toMatchObject({ payloadType: 97, marker: true, seq: 65535, timestamp: 4294967295, ssrc: 7 });
    expect(p.payload.equals(Buffer.from([1, 2, 3]))).toBe(true);
  });

  it('skips CSRC entries, an extension header and padding', () => {
    const b = Buffer.alloc(12 + 4 + 8 + 3 + 2);
    b[0] = 0x80 | 0x20 | 0x10 | 1; // V2, padding, extension, 1 CSRC
    b[1] = 118;
    b.writeUInt16BE(1, 2);
    b.writeUInt16BE(1, 12 + 4 + 2); // extension length 1 word
    b.set([9, 9, 9], 12 + 4 + 8);
    b[b.length - 1] = 2; // two padding bytes
    const p = parseRtp(b)!;
    expect(Array.from(p.payload)).toEqual([9, 9, 9]);
  });

  it('rejects short, wrong-version and bad-padding packets', () => {
    expect(parseRtp(Buffer.alloc(5))).toBeNull();
    const v1 = pkt(1);
    v1[0] = 0x40;
    expect(parseRtp(v1)).toBeNull();
    const bad = pkt(1);
    bad[0] = 0xa0;
    bad[bad.length - 1] = 0;
    expect(parseRtp(bad)).toBeNull();
  });
});

describe('RtpReceiver', () => {
  const mk = () => new RtpReceiver({ expectedAddress: '127.0.0.1', expectedPort: null, window: 4 });
  const feed = (r: RtpReceiver, b: Buffer, port = 4000, addr = '127.0.0.1') => r.push(b, addr, port);

  it('mirrors the payload type of the first packet and locks the source port and SSRC', () => {
    const r = mk();
    expect(feed(r, pkt(10, 1, 97))).toHaveLength(1);
    expect(r.payloadType).toBe(97);
    expect(feed(r, pkt(11, 2, 97))).toHaveLength(0); // foreign SSRC
    expect(feed(r, pkt(11, 1, 97), 4001)).toHaveLength(0); // foreign port
    expect(feed(r, pkt(11, 1, 97))).toHaveLength(1);
    expect(r.stats.dropped).toMatchObject({ ssrc: 1, source: 1 });
  });

  it('drops datagrams from non-loopback addresses', () => {
    const r = mk();
    expect(feed(r, pkt(1), 4000, '10.0.0.5')).toHaveLength(0);
    expect(r.stats.dropped.source).toBe(1);
  });

  it('delivers reordered packets in order', () => {
    const r = mk();
    const out = [feed(r, pkt(1)), feed(r, pkt(3)), feed(r, pkt(2)), feed(r, pkt(4))].flat();
    expect(out.map((b) => b[0])).toEqual([1, 2, 3, 4]);
  });

  it('drops duplicates and late packets', () => {
    const r = mk();
    feed(r, pkt(1));
    feed(r, pkt(2));
    expect(feed(r, pkt(2))).toHaveLength(0);
    expect(feed(r, pkt(1))).toHaveLength(0);
    expect(r.stats.dropped.late).toBe(2);
  });

  it('fills a lost packet with silence once the window is full', () => {
    const r = mk();
    const out = [feed(r, pkt(1)), feed(r, pkt(3)), feed(r, pkt(4)), feed(r, pkt(5)), feed(r, pkt(6))].flat();
    expect(out).toHaveLength(6);
    expect(out[1]!.every((x) => x === 0)).toBe(true);
    expect(r.stats.lost).toBe(1);
    expect(out[2]![0]).toBe(3);
  });

  it('handles sequence number wrap-around', () => {
    const r = mk();
    const out = [feed(r, pkt(65534)), feed(r, pkt(65535)), feed(r, pkt(0)), feed(r, pkt(1))].flat();
    expect(out).toHaveLength(4);
  });

  it('flush fills gaps for traffic that stopped', () => {
    const r = mk();
    feed(r, pkt(1));
    feed(r, pkt(3));
    const out = r.flush();
    expect(out).toHaveLength(2);
    expect(out[0]!.every((x) => x === 0)).toBe(true);
  });
});

describe('RtpSender', () => {
  it('uses its own SSRC and advances sequence and timestamp per frame', () => {
    const s = new RtpSender(320, () => 0.5);
    const a = parseRtp(s.frame(Buffer.alloc(640), 118))!;
    const b = parseRtp(s.frame(Buffer.alloc(640), 118))!;
    expect(b.seq).toBe((a.seq + 1) & 0xffff);
    expect(b.timestamp).toBe((a.timestamp + 320) >>> 0);
    expect(a.ssrc).toBe(b.ssrc);
    expect(a.marker).toBe(true);
    expect(b.marker).toBe(false);
  });
});
