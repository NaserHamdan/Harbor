// This fork publishes its own signed builds; the app updates from its releases.
export const GITHUB_REPOSITORY = "NaserHamdan/Harbor";
export const GITHUB_REPOSITORY_URL = `https://github.com/${GITHUB_REPOSITORY}`;
export const GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPOSITORY}/releases`;
export const RELEASES_URL = `${GITHUB_REPOSITORY_URL}/releases`;
export const LATEST_MANIFEST_URL = `${RELEASES_URL}/latest/download/latest.json`;
