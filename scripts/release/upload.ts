// Large assets (~75 MB) over a flaky proxy sometimes stall mid-upload; one retry per asset beats rebuilding the release.
export const UPLOAD_ATTEMPTS = 3;

/** Uploads assets one by one; `upload` must overwrite a partial asset of the same name (gh --clobber). */
export function uploadEach(assets: string[], upload: (asset: string) => boolean): void {
  for (const asset of assets) {
    let uploaded = false;
    for (let attempt = 1; attempt <= UPLOAD_ATTEMPTS && !uploaded; attempt += 1) {
      uploaded = upload(asset);
    }
    if (!uploaded) throw new Error(`上传 ${asset} 失败（已尝试 ${UPLOAD_ATTEMPTS} 次）`);
  }
}
