// Offline only. No browser, network or media encoder in the app's build.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { COUNT, FPS, FRAMES } from "./motion.mjs";
import { music } from "./song.mjs";

const require=createRequire(import.meta.url);
const { chromium }=require("playwright");
const here=p=>fileURLToPath(new URL(p,import.meta.url));
const dir=here("../../public/sample/");
const temp=process.env.FRAME_DIR || mkdtempSync(join(tmpdir(),"stepwise-"));
mkdirSync(temp,{recursive:true});
mkdirSync(dir,{recursive:true});
const routes=new Map([["/",["text/html",'<script type="importmap">{"imports":{"three":"/three.module.js"}}</script><script type="module" src="/studio.mjs"></script>']],
  ["/skeleton",["application/json",JSON.stringify(require("../../../../packages/motion-contract/fixtures/good-lesson.json").joint_hierarchy.joints)]]]);
for(const path of ["studio.mjs","motion.mjs","dancer.mjs","three.module.js","three.core.js"]) {
  routes.set("/"+path, ["text/javascript",readFileSync(here(path.startsWith("three.") ? "../../node_modules/three/build/"+path : path))]);
}
const server=createServer((req,res)=>{
  const item=routes.get(req.url);
  if(!item) { res.writeHead(404);res.end();return; }
  res.setHeader("Content-Type",item[0]);res.end(item[1]);
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const browser=await chromium.launch({args:["--enable-unsafe-swiftshader"]});
try {
  const page=await browser.newPage();
  page.on("pageerror", e=>console.error(e));
  page.on("console", m=>{if(m.type()==="error")console.error(m.text())});
  await page.goto("http://127.0.0.1:"+server.address().port);
  await page.waitForFunction(()=>window.frame);
  const frames=process.argv.length>2 ? process.argv.slice(2).map(Number) : Array.from({length:FRAMES},(_,i)=>i);
  for(const i of frames) {
    const base64=await page.evaluate(t=>window.frame(t),i/(FPS*COUNT));
    writeFileSync(join(temp,i+".png"),Buffer.from(base64,"base64"));
    if(i%36===0 || frames.length<FRAMES) console.log("Frame",i);
  }
  if(frames.length===FRAMES) {
    const ffmpeg=(...args)=>execFileSync("ffmpeg",["-v","error","-y",...args]);
    writeFileSync(join(temp,"beat.f32"), music());
    ffmpeg("-framerate",String(FPS),"-i",join(temp,"%d.png"),"-f","f32le","-ar","48000","-ac","1","-i",join(temp,"beat.f32"),
      "-af","afade=t=in:d=0.007,lowpass=f=12500,aresample=192000,alimiter=limit=0.70:attack=5:release=75:level=false:latency=true,aresample=48000",
      "-c:a","aac","-b:a","192k","-c:v","libx264","-profile:v","high","-pix_fmt","yuv420p","-crf","21","-preset","slow",
      "-g",String(FPS*COUNT),"-movflags","+faststart",join(dir,"side-to-side.mp4"));
    const poster=await page.evaluate(()=>{
      window.frame(0);
      return document.querySelector("canvas").toDataURL("image/webp",.93).split(",")[1];
    });
    writeFileSync(join(dir,"side-to-side.webp"),Buffer.from(poster,"base64"));
    if(!process.env.FRAME_DIR) rmSync(temp,{recursive:true});
  }
} finally {
  await browser.close();server.close();
}
