export const RELEASE_OWNER = 'lighters';
export const RELEASE_NAME = 'Dailybot-Releases';
export const RELEASE_REPOSITORY = `${RELEASE_OWNER}/${RELEASE_NAME}`;
export const RELEASE_URL = `https://github.com/${RELEASE_REPOSITORY}`;
export const RELEASE_LATEST_API = `https://api.github.com/repos/${RELEASE_REPOSITORY}/releases/latest`;
export const MAC_DMG_NAME = 'Dailybot-mac-arm64.dmg';
export const DOWNLOAD_URL = `${RELEASE_URL}/releases/latest/download/${MAC_DMG_NAME}`;
