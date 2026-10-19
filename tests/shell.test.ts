import { describe, expect, it } from 'vitest';
import { isDesktopShell } from '../web/src/shell';

describe('desktop shell detection', () => {
  it('reserves the title bar band only when the Mac client opened the page', () => {
    expect(isDesktopShell('?shell=desktop')).toBe(true);
    expect(isDesktopShell('?pair=1&shell=desktop')).toBe(true);
    for (const search of ['', '?shell=web', '?shell=Desktop', '?desktop']) expect(isDesktopShell(search)).toBe(false);
  });
});
