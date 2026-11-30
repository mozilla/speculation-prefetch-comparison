export const siteKey = url => new URL(url).hostname.replace(/^www\./, '');

export const scopeNames = ['Same origin', 'Same-site cross-origin', 'Cross-site'];

export function reportScope(row) {
  return row.activationVerdict === 'Expected cross-site restriction' && row.firefox.redirect?.scope === 'Cross-site'
    ? 'Cross-site' : row.scope;
}

export function isInconclusiveWithChromeReuse(row) {
  return row.activationVerdict === 'Inconclusive' &&
    row.chrome.activation?.state === 'used' && row.firefox.activation?.state !== 'used';
}

export function targetVerdict(row, activation) {
  return activation ? row.activationVerdict : row.verdict;
}
