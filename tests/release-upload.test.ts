import { expect, test } from 'vitest';
import { UPLOAD_ATTEMPTS, uploadEach } from '../scripts/release/upload.js';

test('each asset is uploaded on its own and a dropped upload is retried for that asset only', () => {
  const calls: string[] = [];
  const failuresLeft: Record<string, number> = { 'b.tar.gz': 2 };
  uploadEach(['a.dmg', 'b.tar.gz', 'b.tar.gz.sig'], asset => {
    calls.push(asset);
    if ((failuresLeft[asset] ?? 0) > 0) {
      failuresLeft[asset] -= 1;
      return false;
    }
    return true;
  });
  expect(calls).toEqual(['a.dmg', 'b.tar.gz', 'b.tar.gz', 'b.tar.gz', 'b.tar.gz.sig']);
});

test('an asset that keeps failing stops the upload with its name and the attempt count', () => {
  const calls: string[] = [];
  expect(() => uploadEach(['a.dmg', 'b.tar.gz'], asset => {
    calls.push(asset);
    return asset !== 'a.dmg';
  })).toThrow(`上传 a.dmg 失败（已尝试 ${UPLOAD_ATTEMPTS} 次）`);
  expect(calls).toEqual(Array.from({ length: UPLOAD_ATTEMPTS }, () => 'a.dmg'));
});
