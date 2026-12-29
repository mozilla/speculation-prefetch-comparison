import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {link, mkdir, readdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';

export async function readTimingJSON(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

export async function writeTimingJSON(path, value, {replace = false} = {}) {
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', {flag:'wx'});
    if (replace) await rename(tmp,path);
    else await link(tmp,path);
  } finally {
    await rm(tmp,{force:true});
  }
}

export async function openTimingProgress(output, plan, resume) {
  const directory = output + '.progress';
  const manifestPath = join(directory,'run.json');
  if (!resume) await mkdir(directory,{recursive:true});
  let manifest = await readTimingJSON(manifestPath);
  if (manifest) {
    if (!resume) throw Error('Timing checkpoint already exists. Use --resume or a new --output path.');
    assert.deepEqual(manifest.plan, plan, 'Resume requires the same cases, shard and timing settings');
  } else {
    const files = await readdir(directory).catch(error => {
      if (error.code === 'ENOENT') throw Error('No timing checkpoint found for ' + output);
      throw error;
    });
    if (files.some(file => file.endsWith('.json'))) {
      throw Error('Timing checkpoint records exist without a readable run manifest');
    }
    manifest = {startedAt:new Date().toISOString(), plan};
    await writeTimingJSON(manifestPath,manifest);
  }
  return {
    startedAt:manifest.startedAt,
    path: name => join(directory,name + '.json'),
  };
}
