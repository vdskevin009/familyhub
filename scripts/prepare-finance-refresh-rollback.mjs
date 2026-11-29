/** Assemble an offline rollback reader. Inputs are immutable, reviewed code trees and their manifests. */
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {copyFile, lstat, mkdir, readFile, readdir, realpath, writeFile} from "node:fs/promises";
import {basename, dirname, join, resolve, sep} from "node:path";

const args = process.argv.slice(2);
if (args.length !== 5) throw Error("Expected baseline dist and manifest, candidate dist and manifest, and a new output directory.");
const [baseline, oldManifest, candidate, newManifest, output] = args.map(p => resolve(p));
const sha = data => createHash("sha256").update(data).digest("hex");
const readerModules = ["contribution-source-coverage.js", "contributions-view.js", "finance-validation.js", "finance-transaction-gaps.js"];

async function verified(dir, manifestPath) {
    const manifest = JSON.parse(await readFile(manifestPath,"utf8"));
    const names = (await readdir(dir)).sort();
    assert.deepEqual(names,Object.keys(manifest).sort(),"Module inventory differs from supplied manifest");
    for (const name of names) {
        assert(/^[\w.-]+\.js$/.test(name));
        assert((await lstat(join(dir,name))).isFile(),"Expected an ordinary module");
        assert.equal(sha(await readFile(join(dir,name))),manifest[name],"Module differs from supplied manifest: "+name);
    }
    return manifest;
}

const [old, next] = await Promise.all([verified(baseline,oldManifest),verified(candidate,newManifest)]);
const parent = await realpath(dirname(output)), target = join(parent,basename(output));
for (const dir of [await realpath(baseline),await realpath(candidate)]) {
    assert(target !== dir && !target.startsWith(dir+sep),"Use a separate fresh output directory");
}
assert.match(await readFile(join(baseline,"index.js"),"utf8"), /const version = "2\.30\.4"/);
assert.match(await readFile(join(candidate,"index.js"),"utf8"), /const version = "2\.30\.5"/);
assert(!Object.hasOwn(old,"finance-transaction-owner.js"),"Baseline already includes the new owner");
const result = {...old};
for (const name of readerModules) {assert(Object.hasOwn(next,name));result[name]=next[name];}
for (const name of readerModules) {
    const source = await readFile(join(candidate,name),"utf8");
    for(const match of source.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)["'](\.[^"']+\.js)["']/g)) {
        assert.equal(match[1],"./"+basename(match[1]));
        assert(Object.hasOwn(result,basename(match[1])),"Missing reader dependency: "+match[1]);
    }
}
await mkdir(target); // Refuse an existing destination, including an installed or previously generated dist.
for (const name of Object.keys(result).sort()) {
    await copyFile(join(readerModules.includes(name)?candidate:baseline,name),join(target,name));
    assert.equal(sha(await readFile(join(target,name))),result[name]);
}
const manifest = Object.fromEntries(Object.entries(result).sort(([a],[b]) => a<b?-1:a>b?1:0));
await writeFile(target+"-manifest.json",JSON.stringify(manifest,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({files:Object.keys(result).length,readerModules,entrySha256:manifest["index.js"],
    importWriterSha256:manifest["finance-library.js"],manifestSha256:sha(await readFile(target+"-manifest.json"))}));
