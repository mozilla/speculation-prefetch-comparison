import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {isIP} from 'node:net';
import {join} from 'node:path';
import {domainToASCII} from 'node:url';

export const hostnameFingerprint = host => createHash('sha256').update(host).digest('hex');

export function publicationPolicy(domains, fingerprints = []) {
  const excluded = new Set(fingerprints);
  function blockedHost(value) {
    let host = domainToASCII(value).replace(/\.$/, '');
    while (host.includes('.')) {
      if (domains.has(host) || (excluded.size && excluded.has(hostnameFingerprint(host)))) return true;
      host = host.slice(host.indexOf('.') + 1);
    }
    return false;
  }

  function publicUrl(value) {
    if (!value) return;
    try {
      const url = new URL(value);
      const host = url.hostname.replace(/\.$/, '');
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          !host.includes('.') || isIP(host) || /\.(?:localhost|local|internal|invalid|test)$/.test(host) ||
          blockedHost(host)) return;
      url.hostname = host;
      url.search = '';
      url.hash = '';
      return url.href;
    } catch {
      return;
    }
  }
  return {blockedHost, publicUrl};
}

export async function loadPublicationPolicy(fingerprints) {
  const domains = new Set();
  const categories = [];
  for (const category of ['nsfw', 'gambling']) {
    const input = await readFile(join('.work', 'publication-categories', category + '.txt'), 'utf8');
    const version = input.match(/^# Version: (\S+)/m)?.[1];
    const expected = Number(input.match(/^# Number of entries: (\d+)/m)?.[1]);
    const entries = input.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
    if (!version || entries.length !== expected || entries.length === 0) {
      throw Error('Incomplete publication category list: ' + category);
    }
    for (const entry of entries) domains.add(entry);
    categories.push({source:'HaGeZi', category, version});
  }
  return {...publicationPolicy(domains, fingerprints), categories};
}
