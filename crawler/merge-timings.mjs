import {readFile, mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {mergeTimingRuns} from './timing-run.mjs';
import {writeTimingJSON} from './timing-progress.mjs';

const [output,...inputs] = process.argv.slice(2);
if (!output || !inputs.length) throw Error('Usage: node crawler/merge-timings.mjs OUTPUT SHARD_JSON ...');
const runs = await Promise.all(inputs.map(async path => JSON.parse(await readFile(path,'utf8'))));
await mkdir(dirname(output),{recursive:true});
await writeTimingJSON(output,mergeTimingRuns(runs),{replace:true});
