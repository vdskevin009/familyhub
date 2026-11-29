import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,mkdir,readFile,writeFile,readdir,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

test("the offline rollback keeps the prior writer and capability, copies only coverage readers, and rejects changed inputs", async () => {
    const dir=await mkdtemp(join(tmpdir(),"familyhub-rollback-fixture-"));
    try {
        const prior={"index.js":'const version = "2.30.4";',"finance-library.js":"// prior writer",
            "contribution-source-coverage.js":"// prior coverage","contributions-view.js":"// prior projection",
            "finance-validation.js":"// prior validator","unchanged.js":"// common"};
        const candidate={...prior,"index.js":'const version = "2.30.5";',"finance-library.js":"// candidate writer",
            "contribution-source-coverage.js":"// candidate coverage","contributions-view.js":"// candidate projection",
            "finance-validation.js":'import "./finance-transaction-gaps.js";',"finance-transaction-gaps.js":"// receipt validator",
            "finance-transaction-owner.js":"// new writer entry"};
        async function prepare(name,files) {
            const path=join(dir,name);await mkdir(path);
            const manifest={};
            for (const [module,code] of Object.entries(files)) {
                await writeFile(join(path,module),code);
                manifest[module]=createHash("sha256").update(code).digest("hex");
            }
            await writeFile(path+".json",JSON.stringify(manifest));return path;
        }
        const old=await prepare("original",prior), next=await prepare("candidate",candidate), output=join(dir,"rollback");
        const script=fileURLToPath(new URL("../scripts/prepare-finance-refresh-rollback.mjs",import.meta.url));
        const run=dest=>spawnSync(process.execPath,[script,old,old+".json",next,next+".json",dest],{encoding:"utf8",windowsHide:true});
        const result=run(output);assert.equal(result.status,0,result.stderr);
        for (const name of ["index.js","finance-library.js","unchanged.js"])
            assert.equal(await readFile(join(output,name),"utf8"),prior[name]);
        for (const name of JSON.parse(result.stdout).readerModules)
            assert.equal(await readFile(join(output,name),"utf8"),candidate[name]);
        assert.ok(!(await readdir(output)).includes("finance-transaction-owner.js"));
        assert.notEqual(run(output).status,0);
        await writeFile(join(next,"finance-validation.js"),"// changed");
        const refused=join(dir,"refused");assert.notEqual(run(refused).status,0);
        assert.ok(!(await readdir(dir)).includes("refused"));
    } finally {await rm(dir,{recursive:true,force:true});}
});
