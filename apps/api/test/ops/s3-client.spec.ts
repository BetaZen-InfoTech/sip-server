import { awsEncode, signV4 } from '../../src/ops/s3-client';

describe('SigV4', () => {
  it('matches the AWS documentation example (GET Object with Range)', () => {
    const r = signV4({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      query: [],
      headers: { range: 'bytes=0-9' },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      region: 'us-east-1',
      service: 's3',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      amzDate: '20130524T000000Z',
    });
    expect(r.signature).toBe('f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
    expect(r.headers.authorization).toContain('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date');
  });

  it('encodes like AWS (slash kept only in paths)', () => {
    expect(awsEncode('a b/c~d')).toBe('a%20b%2Fc~d');
    expect(awsEncode('a b/c', true)).toBe('a%20b/c');
  });
});
