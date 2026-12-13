import * as T from "three";
import {rig, move, WIDTH, HEIGHT, DISTANCE, SPAN, EYE, V} from "./motion.mjs";
import {dress} from "./dancer.mjs";

const studio = new T.Scene();
const camera = new T.PerspectiveCamera(2*Math.atan(SPAN/2/DISTANCE)*180/Math.PI, WIDTH/HEIGHT,.01,15);
camera.position.set(0,EYE,DISTANCE);
const renderer = new T.WebGLRenderer({ antialias:true, preserveDrawingBuffer:true });
renderer.setSize(WIDTH, HEIGHT);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
document.body.append(renderer.domElement);

const rigged = rig(await (await fetch("/skeleton")).json());
dress(rigged);
studio.add(rigged.group);
function canvasTexture(w,h,draw) {
  const canvas=document.createElement("canvas");
  canvas.width=w;
  canvas.height=h;
  draw(canvas.getContext("2d"));
  const texture=new T.CanvasTexture(canvas);
  texture.colorSpace=T.SRGBColorSpace;
  return texture;
}
let seed=742;
const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
function backdrop(g) {
  const wash=g.createLinearGradient(0,0,0,1500);
  wash.addColorStop(0,"#fde0b1");
  wash.addColorStop(1,"#e9976b");
  g.fillStyle=wash;
  g.fillRect(0,0,2000,1500);
  g.fillStyle="#ee6523";
  g.beginPath(); g.arc(1000,935,524,0,Math.PI*2);g.fill();
  for (const [top,height,color] of [[1190,310,"#bb4b31"],[1212,21,"#ffa336"],[1251,46,"#ffb449"],[1410,9,"#e06a3b"],[1448,52,"#9d4329"]]) {
    g.fillStyle=color;g.fillRect(0,top,2000,height);
  }
  g.save();
  g.transform(1,0,-.46,1,450,0);
  g.fillStyle="rgba(120,56,56,.13)";
  for(const x of [-240,72,1710,2015])g.fillRect(x,0,255,1500);
  g.restore();
  const shade=g.createLinearGradient(0,1330,0,1500);
  shade.addColorStop(0,"rgba(50,10,0,0)");
  shade.addColorStop(1,"rgba(85,35,19,.2)");
  g.fillStyle=shade;g.fillRect(0,0,2000,1500);
}
function parquet(g) {
  g.fillStyle="#efae72";g.fillRect(0,0,2000,2000);
  for(let x=0;x<2000;x+=65){
    for(let y= -300*random();y<2000;y+=515) {
      g.fillStyle="rgba(109,50,20,"+(.036+random()*.095)+")";
      g.fillRect(x,y,64,514);
      for(let i=0;i<60;i++) {
        g.fillStyle="rgba(111,40,20,"+random()*.048+")";
        g.fillRect(x+random()*64,y+random()*500,2,random()*198);
      }
    }
  }
  g.strokeStyle="#ffeabf";
  g.lineWidth=12;
  g.beginPath();g.arc(1000,1000,330,0,2*Math.PI);g.stroke();
  g.fillStyle="#fff0c6";g.fillRect(0,578,2000,9);
  const shade=g.createLinearGradient(0,0,0,300);
  shade.addColorStop(0,"rgba(71,24,7,.36)");
  shade.addColorStop(1,"rgba(71,24,7,0)");
  g.fillStyle=shade;g.fillRect(0,0,2000,300);
}
function panel(size,map, y,z, floor=false) {
  const mesh = new T.Mesh(new T.PlaneGeometry(...size),new T.MeshStandardMaterial({map,roughness:.93}));
  mesh.receiveShadow=true;
  mesh.position.set(0,y,z);
  if(floor)mesh.rotation.x=-Math.PI/2;
  studio.add(mesh);
}
panel([4,3],canvasTexture(2000,1500,backdrop),1.5,-1.98);
panel([4,4],canvasTexture(2000,2000,parquet),0,0,true);

const occlusion=canvasTexture(96,96,g=>{
  const gradient=g.createRadialGradient(48,48,0,48,48,48);
  gradient.addColorStop(0,"rgba(45,8,0,1)");
  gradient.addColorStop(.28,"rgba(45,8,0,.55)");
  gradient.addColorStop(1,"rgba(80,15,0,0)");
  g.fillStyle=gradient;g.fillRect(0,0,96,96);
});
const shade=["pelvis","left_ankle","right_ankle"].map((joint,i)=>{
  const m=new T.Mesh(new T.PlaneGeometry(i?.53:1.62,i?.83:1.3),
    new T.MeshBasicMaterial({map:occlusion, transparent:true,depthWrite:false}));
  m.rotation.x=-Math.PI/2;studio.add(m);
  return ()=> {
    const p=rigged.names[joint].getWorldPosition(V());
    m.position.set(p.x,.002+i*.0002,p.z+.065);
    m.material.opacity=i?Math.max(.03,.79-2.4*(p.y-.09)):.28;
  };
});
studio.add(new T.HemisphereLight(0xfff6f0,0xfbc6af,1.49));
function light(x,y,z,color,intensity) {
  const l=new T.DirectionalLight(color,intensity);
  l.position.set(x,y,z);
  studio.add(l);return l;
}
const main=light(-3.25,4.4,3.95,0xfff5e8,2.45);
main.castShadow=true;
Object.assign(main.shadow.camera,{near:.1,far:12,left:-2.5,right:2.5,top:2.6,bottom:-2});
main.shadow.mapSize.set(1536,1536);
main.shadow.bias=-.00022;
main.shadow.normalBias=.008;
main.shadow.radius=3;
light(1.5,2,-2.5,0xffe0a5,3);
light(3,.5,2,0xe0ecff,.57);
const eyes=[];
rigged.names.head.traverse(m=>{if(m.name==="eye")eyes.push(m)});
window.frame = count => {
  move(rigged,count);
  for(const m of eyes) m.scale.y = 1-.91*Math.exp(-(((count%6-3.48)/.105)**2));
  shade.forEach(place=>place());
  renderer.render(studio,camera);
  return renderer.domElement.toDataURL("image/png").split(",")[1];
};
