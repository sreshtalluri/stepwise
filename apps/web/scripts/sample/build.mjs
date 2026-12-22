// Builds the motion contract and skinned model for the open lesson. The
// checked-in film is the render of this exact motion (see render.mjs).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import * as T from "three";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { REGIONS } from "../../lib/regions.ts";
import { rig, move, COUNT, COUNTS, FPS, FRAMES, WIDTH, HEIGHT, EYE, DISTANCE, SPAN, V } from "./motion.mjs";
import { dress } from "./dancer.mjs";

globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
};
const out = new URL("../../public/sample/",import.meta.url);
mkdirSync(out,{ recursive:true });
const ref = JSON.parse(readFileSync(new URL("../../../../packages/motion-contract/fixtures/good-lesson.json",import.meta.url)));
const hierarchy = ref.joint_hierarchy;
const {joints} = hierarchy;
const focal = DISTANCE*HEIGHT/SPAN, duration = FRAMES/FPS;
const camera = {
  model:"pinhole",
  intrinsics: {fx:focal,fy:focal,cx:WIDTH/2,cy:HEIGHT/2,reference_width_px:WIDTH,reference_height_px:HEIGHT},
  camera_to_world:[1,0,0,0,0,1,0,0,0,0,1,0,0,EYE,DISTANCE,1],
};
const pose = rig(joints);
const provenance = {observed:true,interpolated:false,suppressed:null};
const vector = v=>v.toArray().map(x=>+x.toFixed(7));
const doc = {
  schema_version:ref.schema_version,
  job_id:"side-to-side",
  source_video:{asset_id:"side-to-side.mp4",width_px:WIDTH,height_px:HEIGHT,
    rotation_deg:0,duration_s:duration,fps_nominal:FPS,audio_offset_s:0},
  // Include the closing pose just inside the half-open 24-count interval.
  sample_times_s: Array.from({length:FRAMES+1},(_,i)=>Math.min(+(i/FPS).toFixed(6),duration-.000001)),
  camera, grounding:ref.grounding, accent_color:{hex:"#249995",source:"sampled"},
  proposed_counts:{count_one_s:0,seconds_per_count:COUNT,count_total:COUNTS,confidence:1,bpm:60/COUNT,
    count_one_source:"owner",count_one_confidence:1,alternates:[],warnings:[]},
  joint_hierarchy:hierarchy,
  persons:[],
  model_report:{pipeline_git_sha:"original-animation",measured_performance:null,
    models:[{name:"Side to side", version:"1",license:"Stepwise original",license_flags:[]}]},
};
const person = {person_id:"teacher",track_id:1,shape_params:{source:"default_assumed"},
  animation:{clip_id:"lesson_full",glb_asset_id:"side-to-side.teacher.glb"},
  root_trajectory:[],samples:[],
  crop_rects:{hands:[],feet:[],left_hand:[],right_hand:[],left_foot:[],right_foot:[]}};
doc.persons.push(person);
const clamp = (v,size)=> Math.min(1-size,Math.max(v,0));
function crop(names) {
  const pts=names.map(s=>pose.names[s].getWorldPosition(V()));
  const xs=pts.map(p=>.5+focal*p.x/(DISTANCE-p.z)/WIDTH);
  const ys=pts.map(p=>.5-focal*(p.y-EYE)/(DISTANCE-p.z)/HEIGHT);
  const lx=Math.min(...xs),hx=Math.max(...xs),ly=Math.min(...ys),hy=Math.max(...ys);
  const width=Math.min(1,hx-lx+.273),height=Math.min(1,hy-ly+.219);
  return {x:clamp((hx+lx-width)/2,width),y:clamp((hy+ly-height)/2,height),width,height};
}
for(let i=0;i<=FRAMES;i++) {
  move(pose,i/(FPS*COUNT));
  const pelvis=pose.names.pelvis;
  person.root_trajectory.push({position:vector(pelvis.position),rotation:vector(pelvis.quaternion),provenance});
  person.samples.push({joints:pose.bones.map((b,k)=>({
    rotation:k===0?[0,0,0,1]:vector(b.quaternion),provenance,visibility:"observed",
  }))});
  for(const key of Object.keys(person.crop_rects)) {
    const both=key==="hands" ? ["left_hand","right_hand"] : ["left_foot","right_foot"];
    person.crop_rects[key].push(crop(key.includes("_")?[key]:both));
  }
}

function skinned() {
  const {group,bones,names} = rig(joints);
  dress({names});
  group.updateMatrixWorld(true);
  const skeleton = new T.Skeleton(bones);
  const groups = new Map(REGIONS.map(r=>[r.bone,[]]));
  const extra = {spine3:"spine2",spine1:"pelvis"};
  for(const j of joints) {
    const bone=bones[j.index];
    for(const m of [...bone.children]) {
      if(!m.isMesh) continue;
      const g=m.geometry.clone().applyMatrix4(m.matrixWorld);
      g.deleteAttribute("uv");
      const count=g.getAttribute("position").count;
      const index=new Uint16Array(count*4),weight=new Float32Array(count*4);
      for(let i=0;i<count;i++) {
        index[4*i]=j.index;
        weight[4*i]=1;
      }
      g.setAttribute("skinIndex",new T.Uint16BufferAttribute(index,4));
      g.setAttribute("skinWeight",new T.Float32BufferAttribute(weight,4));
      groups.get(extra[j.name]??j.name).push(g);
      bone.remove(m);
    }
  }
  for(const region of REGIONS) {
    const g=mergeGeometries(groups.get(region.bone));
    g.normalizeNormals();
    const mesh=new T.SkinnedMesh(g,new T.MeshStandardMaterial());
    mesh.name="region_"+region.id;
    group.add(mesh);
    mesh.bind(skeleton);
  }
  const scene=new T.Scene();
  scene.add(group);
  return scene;
}
const tracks=joints.map(j=>new T.QuaternionKeyframeTrack(j.glb_node_name+".quaternion",doc.sample_times_s,
  person.samples.flatMap((s,i)=>j.index===0?person.root_trajectory[i].rotation:s.joints[j.index].rotation)));
const clip=new T.AnimationClip(person.animation.clip_id,duration,tracks);
const binary=await new GLTFExporter().parseAsync(skinned(),{binary:true,animations:[clip]});
writeFileSync(new URL(person.animation.glb_asset_id,out),Buffer.from(binary));
writeFileSync(new URL("side-to-side.json",out), JSON.stringify(doc));
console.log("Built Side to side · "+COUNTS+" counts, "+(binary.byteLength/1e6).toFixed(2)+" MB model");
